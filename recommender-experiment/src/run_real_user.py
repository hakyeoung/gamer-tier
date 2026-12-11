"""Run the positive-only temporal User-KNN experiment for one Steam library."""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import sparse

import run_experiment as v1
import run_experiment_v2 as v2


ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
OUTPUT_COLUMNS = ["rank", "appid", "game_name", "recommendation_score",
                  "neighbor_support_count", "training_popularity"]


def environment(name: str) -> str | None:
    if os.environ.get(name):
        return os.environ[name]
    path = WORKSPACE / ".env"
    if path.is_file():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            key, separator, value = line.strip().partition("=")
            if separator and key.strip() == name:
                return value.strip().strip("\"'") or None
    return None


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--steam-id", default=environment("STEAM_ID"),
                        help="SteamID64; defaults to STEAM_ID in the environment or workspace .env")
    parser.add_argument("--owned-csv", type=Path,
                        help="CSV with appid,playtime_forever; skips Steam API")
    parser.add_argument("--wishlist-csv", type=Path, help="Optional CSV with appid")
    parser.add_argument("--reviews", type=Path, default=WORKSPACE / "experiment/data/reviews.csv")
    parser.add_argument("--applications", type=Path,
                        default=WORKSPACE / "experiment/data/applications.csv")
    parser.add_argument("--output", type=Path, default=ROOT / "results_real_user")
    return parser.parse_args()


def validate_owned(frame: pd.DataFrame) -> pd.DataFrame:
    required = {"appid", "playtime_forever"}
    if not required.issubset(frame.columns):
        raise ValueError("Owned games input needs appid,playtime_forever columns.")
    owned = frame.copy()
    for column in required:
        numeric = pd.to_numeric(owned[column], errors="coerce")
        if numeric.isna().any() or (numeric < 0).any() or (numeric % 1 != 0).any():
            raise ValueError(f"Owned games column {column} must contain nonnegative integers.")
        owned[column] = numeric.astype("int64")
    if owned.appid.duplicated().any():
        raise ValueError("Owned games input contains duplicate App IDs.")
    return owned


def load_owned_csv(path: Path) -> pd.DataFrame:
    if not path.is_file():
        raise FileNotFoundError(f"Owned games CSV not found: {path}")
    return validate_owned(pd.read_csv(path, dtype={"appid": "string", "playtime_forever": "string"}))


def load_owned_steam(steam_id: str, api_key: str) -> pd.DataFrame:
    if not steam_id.isdecimal() or len(steam_id) != 17:
        raise ValueError("STEAM_ID must be a 17-digit SteamID64.")
    params = urllib.parse.urlencode({
        "key": api_key, "steamid": steam_id, "format": "json",
        "include_appinfo": "true", "include_played_free_games": "true",
    })
    url = "https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?" + params
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"Steam GetOwnedGames failed (HTTP {exc.code}); check the API key and SteamID64.") from None
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"Steam GetOwnedGames could not be read ({type(exc).__name__}).") from None
    result = payload.get("response", {})
    if "game_count" not in result or "games" not in result:
        raise RuntimeError("Steam returned no owned-game list. Check that 'Game details' are visible in Steam privacy settings and the SteamID64 is correct.")
    return validate_owned(pd.DataFrame(result["games"], columns=["appid", "playtime_forever", "name"]))


def load_wishlist(path: Path | None) -> set[int] | None:
    if path is None:
        return None
    if not path.is_file():
        raise FileNotFoundError(f"Wishlist CSV not found: {path}")
    frame = pd.read_csv(path, dtype={"appid": "string"})
    if "appid" not in frame:
        raise ValueError("Wishlist CSV needs an appid column.")
    values = pd.to_numeric(frame.appid, errors="coerce")
    if values.isna().any() or (values < 0).any() or (values % 1 != 0).any():
        raise ValueError("Wishlist App IDs must be nonnegative integers.")
    return set(values.astype("int64"))


def nearest_users(train: sparse.csr_matrix, profile_indices: np.ndarray,
                  user_ids: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    if not len(profile_indices):
        return np.array([], dtype=np.int32), np.array([], dtype=np.float32)
    overlap = np.asarray(train[:, profile_indices].sum(axis=1)).ravel()
    lengths = np.sqrt(np.diff(train.indptr) * len(profile_indices))
    similarity = np.divide(overlap, lengths, out=np.zeros_like(overlap, dtype=np.float64),
                           where=lengths > 0)
    candidates = np.flatnonzero(similarity > 0)
    # Dataset user ID resolves ties, so repeated runs produce identical neighbors.
    order = np.lexsort((user_ids[candidates].astype(str), -similarity[candidates]))
    selected = candidates[order]
    return selected.astype(np.int32), similarity[selected].astype(np.float32)


def recommend(train: sparse.csr_matrix, neighbor_ids: np.ndarray,
              similarities: np.ndarray, owned_ids: set[int], app_ids: np.ndarray,
              names: dict[int, str], popularity: np.ndarray, k: int) -> pd.DataFrame:
    ids, weights = neighbor_ids[:k], similarities[:k]
    if not len(ids):
        return pd.DataFrame(columns=OUTPUT_COLUMNS)
    scores = np.asarray(weights @ train[ids]).ravel()
    support = np.asarray(train[ids].sum(axis=0)).ravel().astype(int)
    eligible = np.flatnonzero((scores > 0) & (popularity > 0))
    eligible = np.asarray([idx for idx in eligible if int(app_ids[idx]) not in owned_ids],
                          dtype=np.int32)
    order = np.lexsort((app_ids[eligible], -scores[eligible]))
    selected = eligible[order][:20]
    return pd.DataFrame([{
        "rank": rank, "appid": int(app_ids[idx]),
        "game_name": names.get(int(app_ids[idx]), "<unnamed>"),
        "recommendation_score": float(scores[idx]),
        "neighbor_support_count": int(support[idx]),
        "training_popularity": int(popularity[idx]),
    } for rank, idx in enumerate(selected, 1)], columns=OUTPUT_COLUMNS)


def recommendation_stats(frame: pd.DataFrame, bottom20: float,
                         bottom50: float) -> dict:
    if frame.empty:
        return {"count": 0, "average_popularity": None, "median_popularity": None,
                "bottom50_share": None, "bottom20_share": None}
    values = frame.training_popularity.to_numpy()
    return {"count": len(frame), "average_popularity": float(np.mean(values)),
            "median_popularity": float(np.median(values)),
            "bottom50_share": float(np.mean(values <= bottom50)),
            "bottom20_share": float(np.mean(values <= bottom20))}


def write_neighbors(path: Path, train: sparse.csr_matrix, ids: np.ndarray,
                    similarities: np.ndarray, profile_indices: np.ndarray,
                    user_ids: np.ndarray, app_ids: np.ndarray,
                    names: dict[int, str]) -> None:
    profile = set(map(int, profile_indices))
    lines = []
    for rank, (idx, score) in enumerate(zip(ids[:10], similarities[:10]), 1):
        shared = sorted(profile.intersection(map(int, train[int(idx)].indices)),
                        key=lambda item: int(app_ids[item]))
        lines.extend([f"Neighbor {rank}", f"User ID: {user_ids[int(idx)]}",
                      f"Cosine similarity: {float(score):.6f}",
                      f"Overlapping games: {len(shared)}", "Representative shared games:"])
        lines.extend(f"- {names.get(int(app_ids[item]), '<unnamed>')} (appid={int(app_ids[item])})"
                     for item in shared[:10])
        lines.append("")
    if not lines:
        lines = ["No training user has a positive overlap with the played catalog games."]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def wishlist_hits(frame: pd.DataFrame, wishlist: set[int]) -> list[dict]:
    return [{"rank": int(row["rank"]), "appid": int(row.appid),
             "game_name": row.game_name}
            for _, row in frame.iterrows() if int(row.appid) in wishlist]


def main() -> None:
    args = arguments()
    forbidden = [ROOT / "results", ROOT / "results_v2"]
    if args.output.resolve() in [path.resolve() for path in forbidden]:
        raise ValueError("Choose a separate output directory; prior experiment results are preserved.")
    if args.owned_csv:
        source = f"CSV: {args.owned_csv}"
        owned = load_owned_csv(args.owned_csv)
    else:
        api_key = environment("STEAM_API_KEY")
        if not args.steam_id:
            raise ValueError("Provide --steam-id or STEAM_ID (or use --owned-csv).")
        if not api_key:
            raise ValueError("Set STEAM_API_KEY in the environment or workspace .env (or use --owned-csv).")
        source = "Steam GetOwnedGames API"
        owned = load_owned_steam(args.steam_id, api_key)
    wishlist = load_wishlist(args.wishlist_csv)
    if owned.empty:
        raise ValueError("The owned-game list is empty; there is no user profile to evaluate.")

    print(f"Loaded {len(owned):,} owned games; {int((owned.playtime_forever > 0).sum()):,} played.", flush=True)
    print("Loading positive game reviews and reconstructing the temporal training matrix...", flush=True)
    interactions, applications, _ = v2.load_positive(args.reviews, args.applications)
    cfg = v1.Config()
    temporal_source = interactions.dropna(subset=["review_timestamp"])
    filtered, rounds = v1.iterative_filter(
        temporal_source, cfg.min_user_interactions, cfg.min_game_interactions)
    train, _, user_ids, app_ids, _ = v2.split_interactions(filtered, cfg, "temporal")
    popularity = np.diff(train.tocsc().indptr)
    catalog = set(map(int, app_ids[popularity > 0]))
    print(f"Temporal training catalog: {len(catalog):,} games", flush=True)

    names = (applications.drop_duplicates("appid").set_index("appid")["name"]
             .fillna("<unnamed>").astype(str).to_dict())
    if "name" in owned:
        names.update({int(row.appid): str(row["name"]) for _, row in owned.iterrows()
                      if pd.notna(row["name"]) and str(row["name"]).strip()})
    owned_ids = set(map(int, owned.appid))
    played_ids = set(map(int, owned.loc[owned.playtime_forever > 0, "appid"]))
    known_owned = owned_ids & catalog
    known_played = played_ids & catalog
    metadata_catalog = set(map(int, applications.appid))
    positive_catalog = set(map(int, interactions.appid))
    filtered_catalog = set(map(int, filtered.appid))
    positive_game_counts = interactions.groupby("appid").size()
    positive_user_counts = interactions.groupby("author_steamid").size()
    first_user_pass = interactions[
        interactions.author_steamid.map(positive_user_counts) >= cfg.min_user_interactions
    ]
    first_game_counts = first_user_pass.groupby("appid").size()
    first_pass_catalog = set(map(int, first_game_counts[
        first_game_counts >= cfg.min_game_interactions].index))
    initial_game5_catalog = set(map(int, positive_game_counts[
        positive_game_counts >= cfg.min_game_interactions].index))
    overlap = {
        "source": source, "catalog_definition": "positive-only temporal hold-out train, iterative user/game 5-core",
        "training_users": len(user_ids), "training_catalog_games": len(catalog),
        "filter_rounds": rounds, "total_owned_games": len(owned_ids),
        "games_with_playtime_gt_0": len(played_ids),
        "owned_games_known": len(known_owned), "owned_games_unknown": len(owned_ids - catalog),
        "played_games_known": len(known_played), "played_games_unknown": len(played_ids - catalog),
        "owned_catalog_overlap_pct": 100 * len(known_owned) / len(owned_ids),
        "played_catalog_overlap_pct": 100 * len(known_played) / len(played_ids) if played_ids else 0.0,
        "owned_in_applications_metadata": len(owned_ids & metadata_catalog),
        "played_in_applications_metadata": len(played_ids & metadata_catalog),
        "owned_in_positive_game_reviews": len(owned_ids & positive_catalog),
        "played_in_positive_game_reviews": len(played_ids & positive_catalog),
        "played_with_5_positive_reviewers_before_core": len(played_ids & initial_game5_catalog),
        "played_after_first_5core_pass": len(played_ids & first_pass_catalog),
        "owned_in_filtered_5core": len(owned_ids & filtered_catalog),
        "played_in_filtered_5core": len(played_ids & filtered_catalog),
    }
    print(f"Played catalog overlap: {overlap['played_catalog_overlap_pct']:.1f}% "
          f"({len(known_played)}/{len(played_ids)})", flush=True)

    # Build a binary real-user vector over the temporal train catalog.
    item_map = {int(appid): idx for idx, appid in enumerate(app_ids)}
    profile_indices = np.asarray(sorted(item_map[appid] for appid in known_played), dtype=np.int32)
    neighbors, similarity = nearest_users(train, profile_indices, user_ids)
    threshold20, threshold50 = np.quantile(popularity[popularity > 0], [0.2, 0.5])
    recs = {k: recommend(train, neighbors, similarity, owned_ids, app_ids, names,
                         popularity, k) for k in (20, 50)}
    stats = {k: recommendation_stats(recs[k], threshold20, threshold50) for k in (20, 50)}
    list_overlap = len(set(recs[20].appid) & set(recs[50].appid))

    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "catalog_overlap.json").write_text(
        json.dumps(overlap, ensure_ascii=False, indent=2), encoding="utf-8")
    owned = owned.copy()
    owned["game_name"] = owned.appid.map(names)
    owned["in_model_catalog"] = owned.appid.isin(catalog)
    columns = ["appid", "game_name", "playtime_forever", "in_model_catalog"]
    owned.loc[owned.in_model_catalog, columns].sort_values("appid").to_csv(
        args.output / "known_games.csv", index=False, encoding="utf-8-sig")
    owned.loc[~owned.in_model_catalog, columns].sort_values("appid").to_csv(
        args.output / "unknown_games.csv", index=False, encoding="utf-8-sig")
    for k in (20, 50):
        recs[k].to_csv(args.output / f"recommendations_knn{k}.csv",
                       index=False, encoding="utf-8-sig")
    write_neighbors(args.output / "similar_users_knn20.txt", train, neighbors, similarity,
                    profile_indices, user_ids, app_ids, names)

    comparison = {"top20_list_overlap": list_overlap,
                  "bottom20_popularity_threshold": float(threshold20),
                  "bottom50_popularity_threshold": float(threshold50),
                  "knn20": stats[20], "knn50": stats[50],
                  "positive_similarity_neighbors": len(neighbors)}
    (args.output / "comparison.json").write_text(
        json.dumps(comparison, ensure_ascii=False, indent=2), encoding="utf-8")
    wish_data = None
    if wishlist is not None:
        wish_data = {"wishlist_games": len(wishlist),
                     "wishlist_games_in_catalog": len(wishlist & catalog),
                     "knn20": wishlist_hits(recs[20], wishlist),
                     "knn50": wishlist_hits(recs[50], wishlist)}
        rows = [{"model": f"knn{k}", **hit} for k in (20, 50) for hit in wish_data[f"knn{k}"]]
        pd.DataFrame(rows, columns=["model", "rank", "appid", "game_name"]).to_csv(
            args.output / "wishlist_comparison.csv", index=False, encoding="utf-8-sig")

    lines = ["[Catalog]", f"Source: {source}",
             f"Owned games: {len(owned_ids)}", f"Played games: {len(played_ids)}",
             f"Known owned games: {len(known_owned)}", f"Unknown owned games: {len(owned_ids-catalog)}",
             f"Known played games: {len(known_played)}", f"Unknown played games: {len(played_ids-catalog)}",
             f"Owned catalog overlap: {overlap['owned_catalog_overlap_pct']:.1f}%",
             f"Played catalog overlap: {overlap['played_catalog_overlap_pct']:.1f}%",
             f"Played games in applications metadata: {overlap['played_in_applications_metadata']}",
             f"Played games with positive game reviews: {overlap['played_in_positive_game_reviews']}",
             f"Played games with >=5 positive reviewers before core: {overlap['played_with_5_positive_reviewers_before_core']}",
             f"Played games after first 5-core pass: {overlap['played_after_first_5core_pass']}",
             f"Played games after iterative 5-core: {overlap['played_in_filtered_5core']}",
             f"Positive-similarity neighbors found: {len(neighbors)}", ""]
    for k in (20, 50):
        data = stats[k]
        lines.extend([f"[KNN{k}]", f"Top {len(recs[k])}:"])
        lines.extend(f"{int(row['rank'])}. {row.game_name} (appid={int(row.appid)}, "
                     f"score={row.recommendation_score:.5f}, support={int(row.neighbor_support_count)}, "
                     f"popularity={int(row.training_popularity)})"
                     for _, row in recs[k].iterrows())
        lines.extend([f"Average popularity: {data['average_popularity']}",
                      f"Median popularity: {data['median_popularity']}",
                      f"Bottom 50% share: {data['bottom50_share']}",
                      f"Bottom 20% share: {data['bottom20_share']}", ""])
    lines.extend(["[Comparison]", f"Top20 list overlap: {list_overlap}",
                  f"Bottom 50% threshold: {threshold50:g}",
                  f"Bottom 20% threshold: {threshold20:g}"])
    if wish_data is None:
        lines.append("Wishlist: not provided")
    else:
        lines.extend(["Wishlist hits are an interest signal, not recommendation accuracy.",
                      f"Wishlist games in model catalog: {wish_data['wishlist_games_in_catalog']}"])
        for k in (20, 50):
            hits = wish_data[f"knn{k}"]
            lines.append(f"KNN{k}: Top10={sum(hit['rank'] <= 10 for hit in hits)}, Top20={len(hits)}")
            lines.extend(f"  Rank {hit['rank']} - {hit['game_name']} (appid={hit['appid']})"
                         for hit in hits)
    lines.extend(["", "[Interpretation]"])
    if not known_played:
        lines.extend([
            "No played game is in the temporal training catalog, so the binary user profile is empty.",
            "Positive-cosine neighbors and recommendations cannot be computed for this account.",
            "The empty KNN20/KNN50 lists cannot be used to compare recommendation quality or long-tail behavior.",
            "The primary issue is catalog coverage after 5-core filtering, not a measured ranking failure.",
        ])
    else:
        lines.append("This is a new-to-service user with existing Steam history; inspect the named recommendations for relevance.")
    (args.output / "summary.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"KNN20: {len(recs[20])} recommendations; KNN50: {len(recs[50])}; "
          f"Top20 overlap: {list_overlap}", flush=True)
    print(f"Results: {args.output}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, FileNotFoundError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
