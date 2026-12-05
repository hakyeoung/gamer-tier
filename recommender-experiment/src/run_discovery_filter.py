"""Exclude Steam owned and wishlisted games from existing User-KNN discovery results."""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import sparse

import run_experiment_v2 as v2
import run_filter_experiment as filters
import run_real_user as real


ROOT = Path(__file__).resolve().parents[1]
WISHLIST_ENDPOINT = "https://api.steampowered.com/IWishlistService/GetWishlist/v1/"
RAW_COLUMNS = ["original_rank", "appid", "game_name", "recommendation_score",
               "neighbor_support_count", "training_popularity"]
FINAL_COLUMNS = ["rank", "appid", "game_name", "recommendation_score",
                 "neighbor_support_count", "training_popularity"]
FILTER_COLUMNS = [*RAW_COLUMNS, "filter_reason"]


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--steam-id", default=real.environment("STEAM_ID"),
                        help="SteamID64; defaults to STEAM_ID in environment or workspace .env")
    parser.add_argument("--owned-dir", type=Path, default=ROOT / "results_real_user",
                        help="Fallback owned-game snapshot if Steam GetOwnedGames fails")
    parser.add_argument("--previous-dir", type=Path, default=ROOT / "results_filter_experiment",
                        help="Earlier per-policy Top 20 results for comparison")
    parser.add_argument("--reviews", type=Path, default=ROOT.parent / "experiment/data/reviews.csv")
    parser.add_argument("--applications", type=Path,
                        default=ROOT.parent / "experiment/data/applications.csv")
    parser.add_argument("--output", type=Path, default=ROOT / "results_discovery_filter")
    return parser.parse_args()


def fetch_wishlist(steam_id: str | None, api_key: str | None) -> dict:
    result = {"endpoint": WISHLIST_ENDPOINT, "status": "unavailable",
              "available": False, "count": None, "items": [], "message": ""}
    if not steam_id or not api_key:
        result["message"] = "STEAM_ID or STEAM_API_KEY is missing; wishlist filtering unavailable."
        return result
    if not steam_id.isdecimal() or len(steam_id) != 17:
        result["message"] = "STEAM_ID is not a valid 17-digit SteamID64."
        return result
    query = urllib.parse.urlencode({"steamid": steam_id, "key": api_key})
    try:
        with urllib.request.urlopen(WISHLIST_ENDPOINT + "?" + query, timeout=30) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        result.update(status="error", message=f"Steam wishlist API returned HTTP {exc.code}.")
        return result
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        result.update(status="error", message=f"Steam wishlist API request failed ({type(exc).__name__}).")
        return result
    data = payload.get("response") if isinstance(payload, dict) else None
    if not isinstance(data, dict) or "items" not in data:
        result["message"] = "Steam returned no wishlist items field; wishlist filtering unavailable."
        return result
    if not isinstance(data["items"], list):
        result["message"] = "Steam wishlist items field has an unexpected format."
        return result
    items_by_id: dict[int, dict] = {}
    for item in data["items"]:
        if not isinstance(item, dict):
            result["message"] = "Steam wishlist item has an unexpected format."
            return result
        try:
            appid = int(item["appid"])
            if appid <= 0:
                raise ValueError
        except (KeyError, TypeError, ValueError):
            result["message"] = "Steam wishlist contains an invalid App ID."
            return result
        items_by_id[appid] = {"appid": appid, "priority": item.get("priority"),
                              "date_added": item.get("date_added")}
    items = list(items_by_id.values())
    result.update(status="available" if items else "empty", available=True,
                  count=len(items), items=items,
                  message="Wishlist loaded." if items else "Wishlist is empty.")
    return result


def load_owned(steam_id: str | None, api_key: str | None,
               fallback_dir: Path) -> tuple[pd.DataFrame, str]:
    if steam_id and api_key:
        try:
            return real.load_owned_steam(steam_id, api_key), "Steam GetOwnedGames API"
        except (ValueError, RuntimeError) as exc:
            print(f"Owned-game API unavailable: {exc}; using saved snapshot.", flush=True)
    return filters.load_owned(fallback_dir), f"saved snapshot: {fallback_dir}"


def rank_raw_candidates(train: sparse.csr_matrix, app_ids: np.ndarray,
                        user_ids: np.ndarray, profile_indices: np.ndarray,
                        names: dict[int, str]) -> tuple[pd.DataFrame, int]:
    neighbors, similarities = real.nearest_users(train, profile_indices, user_ids)
    ids, weights = neighbors[:20], similarities[:20]
    if not len(ids):
        return pd.DataFrame(columns=RAW_COLUMNS), len(neighbors)
    scores = np.asarray(weights @ train[ids]).ravel()
    support = np.asarray(train[ids].sum(axis=0)).ravel().astype(int)
    popularity = np.diff(train.tocsc().indptr)
    candidate_indices = np.flatnonzero((scores > 0) & (popularity > 0))
    order = np.lexsort((app_ids[candidate_indices], -scores[candidate_indices]))
    candidate_indices = candidate_indices[order]
    rows = [{
        "original_rank": rank, "appid": int(app_ids[idx]),
        "game_name": names.get(int(app_ids[idx]), "<unnamed>"),
        "recommendation_score": float(scores[idx]),
        "neighbor_support_count": int(support[idx]),
        "training_popularity": int(popularity[idx]),
    } for rank, idx in enumerate(candidate_indices, 1)]
    return pd.DataFrame(rows, columns=RAW_COLUMNS), len(neighbors)


def filter_candidates(raw: pd.DataFrame, owned_ids: set[int],
                      wishlist_ids: set[int]) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Apply discovery exclusions after scoring; future service feedback joins here."""
    owned_mask = raw.appid.isin(owned_ids)
    wishlist_mask = ~owned_mask & raw.appid.isin(wishlist_ids)
    removed_owned = raw.loc[owned_mask].copy()
    removed_wishlist = raw.loc[wishlist_mask].copy()
    removed_owned["filter_reason"] = "owned"
    removed_wishlist["filter_reason"] = "wishlist"
    kept = raw.loc[~owned_mask & ~wishlist_mask].head(20).copy()
    kept = kept.drop(columns=["original_rank"])
    kept.insert(0, "rank", range(1, len(kept) + 1))
    return (kept.reindex(columns=FINAL_COLUMNS),
            removed_owned.reindex(columns=FILTER_COLUMNS),
            removed_wishlist.reindex(columns=FILTER_COLUMNS))


def previous_comparison(previous_dir: Path, policy: str, current: pd.DataFrame,
                        wishlist_ids: set[int], wishlist_available: bool,
                        owned_ids: set[int], raw: pd.DataFrame) -> dict:
    path = previous_dir / "knn20_real_user_recommendations" / f"{policy}.csv"
    if not path.is_file():
        return {"previous_available": False}
    previous = pd.read_csv(path)
    prior_ids = list(map(int, previous.appid))
    current_ids = list(map(int, current.appid))
    owned_only, _, _ = filter_candidates(raw, owned_ids, set())
    return {
        "previous_available": True,
        "previous_top20_count": len(prior_ids),
        "previous_top20_owned_count": len(set(prior_ids) & owned_ids),
        "previous_top20_wishlist_count": len(set(prior_ids) & wishlist_ids)
        if wishlist_available else None,
        "previous_matches_current_owned_only_ranking": list(map(int, owned_only.appid)) == prior_ids,
        "top20_overlap": len(set(prior_ids) & set(current_ids)),
        "newly_entered_appids": [appid for appid in current_ids if appid not in prior_ids],
    }


def main() -> None:
    args = arguments()
    protected = [ROOT / name for name in ("results", "results_v2", "results_real_user",
                                          "results_filter_experiment")]
    resolved = args.output.resolve()
    if any(resolved == path.resolve() or path.resolve() in resolved.parents for path in protected):
        raise ValueError("Choose a new output directory; existing experiment results are preserved.")
    api_key = real.environment("STEAM_API_KEY")
    owned, owned_source = load_owned(args.steam_id, api_key, args.owned_dir)
    wishlist = fetch_wishlist(args.steam_id, api_key)
    wishlist_ids = {int(item["appid"]) for item in wishlist["items"]} if wishlist["available"] else set()
    owned_ids = set(map(int, owned.appid))
    played_ids = set(map(int, owned.loc[owned.playtime_forever > 0, "appid"]))
    print(f"Owned={len(owned_ids)}, played={len(played_ids)}, wishlist status={wishlist['status']}, "
          f"wishlist count={wishlist['count']}", flush=True)
    output = args.output
    for folder in (output, output / "recommendations", output / "filtered_owned_games",
                   output / "filtered_wishlist_games", output / "raw_candidates"):
        folder.mkdir(parents=True, exist_ok=True)
    (output / "wishlist.json").write_text(json.dumps(wishlist, ensure_ascii=False, indent=2),
                                          encoding="utf-8")
    owned.to_csv(output / "owned_snapshot.csv", index=False, encoding="utf-8-sig")

    positive, applications, _ = v2.load_positive(args.reviews, args.applications)
    positive = positive.dropna(subset=["review_timestamp"])
    names = (applications.drop_duplicates("appid").set_index("appid")["name"]
             .fillna("<unnamed>").astype(str).to_dict())
    if "name" in owned:
        names.update({int(row.appid): str(row["name"]) for _, row in owned.iterrows()
                      if pd.notna(row["name"]) and str(row["name"]).strip()})
    if "game_name" in owned:
        names.update({int(row.appid): str(row.game_name) for _, row in owned.iterrows()
                      if pd.notna(row.game_name) and str(row.game_name).strip()})
    rows: list[dict] = []
    summary = ["Steam discovery recommendation filtering", "",
               "[User Data]", f"Owned games: {len(owned_ids)}",
               f"Played games: {len(played_ids)}", f"Owned source: {owned_source}",
               f"Wishlist games: {wishlist['count'] if wishlist['available'] else 'unavailable'}",
               f"Wishlist filtering available: {str(wishlist['available']).lower()}",
               f"Wishlist status: {wishlist['status']}", f"Wishlist detail: {wishlist['message']}",
               "Wishlist is an already-discovered exclusion, not an accuracy label.", ""]
    for policy, method, user_min, game_min in filters.POLICIES:
        filtered, _ = filters.apply_policy(positive, method, user_min, game_min)
        user_ids = np.sort(filtered.author_steamid.unique())
        app_ids = np.sort(filtered.appid.unique())
        user_map = pd.Series(np.arange(len(user_ids), dtype=np.int32), index=user_ids)
        app_map = pd.Series(np.arange(len(app_ids), dtype=np.int32), index=app_ids)
        user_rows = filtered.author_steamid.map(user_map).to_numpy(np.int32)
        game_columns = filtered.appid.map(app_map).to_numpy(np.int32)
        train = sparse.csr_matrix((np.ones(len(filtered), dtype=np.float32),
                                   (user_rows, game_columns)), shape=(len(user_ids), len(app_ids)))
        profile_indices = np.asarray(sorted(int(app_map[appid]) for appid in played_ids & set(map(int, app_ids))),
                                     dtype=np.int32)
        raw, neighbor_count = rank_raw_candidates(train, app_ids, user_ids, profile_indices, names)
        final, removed_owned, removed_wishlist = filter_candidates(raw, owned_ids, wishlist_ids)
        assert not (set(map(int, final.appid)) & (owned_ids | wishlist_ids))
        raw.to_csv(output / "raw_candidates" / f"{policy}.csv", index=False, encoding="utf-8-sig")
        final.to_csv(output / "recommendations" / f"{policy}.csv", index=False,
                     encoding="utf-8-sig")
        removed_owned.to_csv(output / "filtered_owned_games" / f"{policy}.csv", index=False,
                             encoding="utf-8-sig")
        removed_wishlist.to_csv(output / "filtered_wishlist_games" / f"{policy}.csv",
                                index=False, encoding="utf-8-sig")
        previous = previous_comparison(args.previous_dir, policy, final, wishlist_ids,
                                       wishlist["available"], owned_ids, raw)
        new_names = [names.get(appid, "<unnamed>") for appid in previous.get("newly_entered_appids", [])]
        row = {"policy": policy, "raw_recommendation_candidates": len(raw),
               "removed_because_owned": len(removed_owned),
               "removed_because_wishlist": len(removed_wishlist),
               "final_recommendations": len(final), "positive_neighbors": neighbor_count,
               "wishlist_filtering_available": wishlist["available"],
               "wishlist_status": wishlist["status"], "wishlist_games": wishlist["count"],
               **previous, "newly_entered_game_names": " | ".join(new_names)}
        rows.append(row)
        summary.extend([f"[{policy}]", f"Raw recommendation candidates: {len(raw)}",
                        f"Removed because owned: {len(removed_owned)}",
                        f"Removed because wishlist: {len(removed_wishlist)}",
                        f"Final recommendations: {len(final)}",
                        f"Positive neighbors: {neighbor_count}"])
        if previous["previous_available"]:
            summary.extend([
                f"Previous Top20 wishlist games: {previous['previous_top20_wishlist_count'] if wishlist['available'] else 'unavailable'}",
                f"Previous Top20 owned games: {previous['previous_top20_owned_count']}",
                f"Previous/current Top20 overlap: {previous['top20_overlap']}",
                f"Newly entered games: {', '.join(new_names) if new_names else '(none)'}",
                f"Previous result matches fresh owned-only ranking: {previous['previous_matches_current_owned_only_ranking']}",
            ])
        summary.append("Final Top 20:")
        summary.extend(f"{int(item['rank'])}. {item.game_name} (appid={int(item.appid)}, "
                       f"score={item.recommendation_score:.6f}, support={int(item.neighbor_support_count)}, "
                       f"popularity={int(item.training_popularity)})"
                       for _, item in final.iterrows())
        summary.append("")
        print(f"[{policy}] raw={len(raw)}, owned removed={len(removed_owned)}, "
              f"wishlist removed={len(removed_wishlist)}, final={len(final)}", flush=True)
    pd.DataFrame(rows).to_csv(output / "comparison.csv", index=False, encoding="utf-8-sig")
    (output / "summary.txt").write_text("\n".join(summary) + "\n", encoding="utf-8")
    print(f"Completed: {output}", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, FileNotFoundError, RuntimeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
