"""Positive-review random and per-user temporal Steam recommendation experiments."""

from __future__ import annotations

import argparse
import json
import platform
import sys
import time
from dataclasses import asdict
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import sparse
from threadpoolctl import threadpool_limits

import run_experiment as v1


def arguments() -> argparse.Namespace:
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reviews", type=Path, default=root.parent / "experiment/data/reviews.csv")
    parser.add_argument("--applications", type=Path, default=root.parent / "experiment/data/applications.csv")
    parser.add_argument("--output", type=Path, default=root / "results_v2")
    parser.add_argument("--seed", type=int, default=20250923)
    parser.add_argument("--max-eval-users", type=int, default=5000,
                        help="0 evaluates every eligible user; default 5000")
    parser.add_argument("--threads", type=int, default=1)
    return parser.parse_args()


def load_positive(reviews_path: Path, apps_path: Path) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    for path in (reviews_path, apps_path):
        if not path.is_file():
            raise FileNotFoundError(f"Missing input CSV: {path}")
    review_columns = [*v1.REVIEW_COLUMNS, "timestamp_created"]
    v1.require_columns(reviews_path, review_columns)
    v1.require_columns(apps_path, v1.APPLICATION_COLUMNS)
    reviews = pd.read_csv(
        reviews_path, usecols=review_columns,
        dtype={"author_steamid": "string", "appid": "Int64", "voted_up": "boolean"},
    ).rename(columns={"author_playtime_forever": "playtime"})
    raw_count = len(reviews)
    reviews["playtime"] = pd.to_numeric(reviews["playtime"], errors="coerce")
    positive = reviews[reviews["voted_up"].eq(True).fillna(False)].copy()
    del reviews
    positive_missing_id = int(positive[["author_steamid", "appid"]].isna().any(axis=1).sum())
    positive = positive.dropna(subset=["author_steamid", "appid"])
    positive["appid"] = positive["appid"].astype("int64")
    # Steam timestamp_created is Unix seconds, unlike created_at (dataset import time).
    stamp = pd.to_numeric(positive["timestamp_created"], errors="coerce")
    parsed = pd.to_datetime(stamp, unit="s", utc=True, errors="coerce")
    positive["review_timestamp"] = stamp.where((stamp > 0) & parsed.notna())
    positive = positive.drop(columns=["timestamp_created"])

    apps = pd.read_csv(
        apps_path, usecols=v1.APPLICATION_COLUMNS,
        dtype={"appid": "Int64", "name": "string", "type": "string", "release_date": "string"},
    ).dropna(subset=["appid"])
    apps["appid"] = apps["appid"].astype("int64")
    game_ids = set(apps.loc[apps["type"].str.lower().eq("game").fillna(False), "appid"])
    game_rows = positive[positive["appid"].isin(game_ids)].copy()
    before_dedup = len(game_rows)
    # A user/app pair is one event; first positive review time determines its place
    # in the user's history. The strongest observed playtime is retained.
    unique_games = game_rows.groupby(["author_steamid", "appid"], sort=False, as_index=False).agg(
        playtime=("playtime", "max"), review_timestamp=("review_timestamp", "min")
    )
    profile = {
        "raw_reviews": raw_count,
        "positive_review_rows_before_game_filter": int(len(positive)),
        "positive_rows_missing_user_or_appid": positive_missing_id,
        "positive_review_rows_for_games": before_dedup,
        "duplicate_positive_user_game_rows_removed": before_dedup - len(unique_games),
        "positive_interactions_before_core_filter": int(len(unique_games)),
        "positive_unique_users_before_core_filter": int(unique_games.author_steamid.nunique()),
        "positive_unique_games_before_core_filter": int(unique_games.appid.nunique()),
        "positive_user_interactions_distribution": v1.describe_counts(
            unique_games.groupby("author_steamid").size()
        ),
        "positive_game_interactions_distribution": v1.describe_counts(
            unique_games.groupby("appid").size()
        ),
        "positive_rows_with_invalid_timestamp_before_game_filter": int(
            positive["review_timestamp"].isna().sum()
        ),
        "positive_interactions_with_invalid_timestamp_for_games": int(
            unique_games["review_timestamp"].isna().sum()
        ),
        "timestamp_column": "timestamp_created",
        "timestamp_unit": "Unix seconds, UTC",
        "timestamp_policy": "non-numeric, non-positive, or out-of-range timestamps are excluded from temporal data only",
        "duplicate_timestamp_policy": "earliest valid positive review timestamp for a user/App ID pair",
    }
    return unique_games, apps, profile


def split_interactions(
    interactions: pd.DataFrame, cfg: v1.Config, mode: str
) -> tuple[sparse.csr_matrix, sparse.csr_matrix, np.ndarray, np.ndarray, pd.DataFrame]:
    if mode == "random":
        return v1.encode_and_split(interactions, cfg)
    if mode != "temporal":
        raise ValueError(mode)
    user_ids = np.sort(interactions.author_steamid.unique())
    app_ids = np.sort(interactions.appid.unique())
    user_map = pd.Series(np.arange(len(user_ids), dtype=np.int32), index=user_ids)
    app_map = pd.Series(np.arange(len(app_ids), dtype=np.int32), index=app_ids)
    encoded = interactions.copy()
    encoded["user_idx"] = encoded.author_steamid.map(user_map).astype("int32")
    encoded["item_idx"] = encoded.appid.map(app_map).astype("int32")
    # App ID breaks timestamp ties deterministically. One most recent game per user.
    encoded = encoded.sort_values(["user_idx", "review_timestamp", "appid"])
    test_df = encoded.groupby("user_idx", sort=False).tail(1)
    train_df = encoded.drop(index=test_df.index)
    shape = (len(user_ids), len(app_ids))
    train = sparse.csr_matrix(
        (np.ones(len(train_df), dtype=np.float32), (train_df.user_idx, train_df.item_idx)),
        shape=shape,
    )
    playtime = np.nan_to_num(train_df.playtime.to_numpy(np.float32), nan=0.0)
    train_playtime = sparse.csr_matrix(
        (playtime, (train_df.user_idx, train_df.item_idx)), shape=shape
    )
    return train, train_playtime, user_ids, app_ids, test_df


def recommend_and_score(
    name: str, train: sparse.csr_matrix, users: np.ndarray, truth: dict[int, set[int]],
    recs: dict[int, np.ndarray], train_seconds: float, recommend_seconds: float,
    parameters: dict, rows: list[dict], long_tail_rows: list[dict], mode: str,
) -> None:
    # Popularity is the number of distinct training users because interaction
    # pairs were deduplicated before matrix construction.
    popularity = np.diff(train.tocsc().indptr)
    catalog = popularity[popularity > 0]
    p20, p50 = np.quantile(catalog, [0.2, 0.5])
    recommended = np.fromiter(
        (int(item) for user in users for item in recs[int(user)] if int(item) >= 0),
        dtype=np.int32,
    )
    recommended_popularity = popularity[recommended]
    metrics = v1.evaluate(recs, truth, 10, int(len(catalog)))
    # Coverage is defined against items actually visible in train.
    covered = set(map(int, recommended))
    metrics["Coverage"] = len(covered.intersection(np.flatnonzero(popularity))) / len(catalog)
    v1.add_result(rows, name, parameters, metrics, train_seconds, recommend_seconds)
    long_tail_rows.append({
        "Split": mode,
        "Model": name,
        "AvgPopularity": float(np.mean(recommended_popularity)),
        "MedianPopularity": float(np.median(recommended_popularity)),
        "Bottom50Share": float(np.mean(recommended_popularity <= p50)),
        "Bottom20Share": float(np.mean(recommended_popularity <= p20)),
        "Bottom50Threshold": float(p50),
        "Bottom20Threshold": float(p20),
        "RecommendationsCount": int(len(recommended)),
        "DistinctRecommendedGames": int(len(covered)),
        "ZeroTrainPopularityRecommendations": int(np.count_nonzero(recommended_popularity == 0)),
    })


def model_comparison(
    mode: str, train: sparse.csr_matrix, train_playtime: sparse.csr_matrix,
    users: np.ndarray, truth: dict[int, set[int]], cfg: v1.Config, threads: int,
) -> tuple[pd.DataFrame, pd.DataFrame, dict[str, dict[int, np.ndarray]]]:
    rows: list[dict] = []
    long_tail_rows: list[dict] = []
    all_recs: dict[str, dict[int, np.ndarray]] = {}
    train_popularity = np.diff(train.tocsc().indptr)
    popular_order = np.argsort(train_popularity)[::-1]

    def valid_train_catalog_recommendations(proposed: dict[int, np.ndarray]) -> dict[int, np.ndarray]:
        valid: dict[int, np.ndarray] = {}
        for user in users:
            user = int(user)
            excluded = set(map(int, train[user].indices))
            selected: list[int] = []
            for item in proposed[user]:
                item = int(item)
                if 0 <= item < train.shape[1] and train_popularity[item] > 0 and item not in excluded:
                    selected.append(item)
                    excluded.add(item)
            for item in popular_order:
                if len(selected) >= 10:
                    break
                item = int(item)
                if train_popularity[item] > 0 and item not in excluded:
                    selected.append(item)
                    excluded.add(item)
            valid[user] = np.asarray(selected[:10], dtype=np.int32)
        return valid

    def record(name: str, recs: dict[int, np.ndarray], train_s: float,
               rec_s: float, params: dict) -> None:
        recs = valid_train_catalog_recommendations(recs)
        all_recs[name] = recs
        recommend_and_score(name, train, users, truth, recs, train_s, rec_s,
                            params, rows, long_tail_rows, mode)

    print(f"[{mode}] Popularity and User-KNN for {len(users):,} users", flush=True)
    recs, seconds = v1.timed_recommend(lambda: v1.popularity_recommend(train, users, 10))
    record("Popularity", recs, 0.0, seconds, {})
    started = time.perf_counter()
    knn = v1.knn_recommend_all_k(train, users, 10, cfg.knn_values)
    seconds = time.perf_counter() - started
    for k, recs in knn.items():
        record(f"User-KNN-k{k}", recs, 0.0, seconds,
               {"similarity": "cosine", "neighbors": k})

    def fit_als(input_matrix: sparse.csr_matrix, name: str, params: dict) -> None:
        model = v1.AlternatingLeastSquares(
            factors=cfg.als_factors, regularization=cfg.als_regularization,
            iterations=cfg.als_iterations, random_state=cfg.seed, num_threads=threads,
        )
        started = time.perf_counter()
        model.fit(input_matrix, show_progress=False)
        train_s = time.perf_counter() - started
        recs, rec_s = v1.timed_recommend(
            lambda: v1.implicit_recommend(model, train, users, 10)
        )
        record(name, recs, train_s, rec_s, params)

    print(f"[{mode}] ALS Binary and BPR", flush=True)
    als_params = {"factors": cfg.als_factors, "regularization": cfg.als_regularization,
                  "iterations": cfg.als_iterations}
    fit_als(train, "ALS-Binary", als_params)
    bpr = v1.BayesianPersonalizedRanking(
        factors=cfg.bpr_factors, regularization=cfg.bpr_regularization,
        learning_rate=cfg.bpr_learning_rate, iterations=cfg.bpr_iterations,
        random_state=cfg.seed, num_threads=threads, verify_negative_samples=True,
    )
    started = time.perf_counter()
    bpr.fit(train, show_progress=False)
    train_s = time.perf_counter() - started
    recs, rec_s = v1.timed_recommend(lambda: v1.implicit_recommend(bpr, train, users, 10))
    record("BPR", recs, train_s, rec_s,
           {"factors": cfg.bpr_factors, "regularization": cfg.bpr_regularization,
            "learning_rate": cfg.bpr_learning_rate, "iterations": cfg.bpr_iterations})

    if not (np.array_equal(train.indptr, train_playtime.indptr)
            and np.array_equal(train.indices, train_playtime.indices)):
        raise RuntimeError("Binary and playtime interaction matrices are misaligned")
    for alpha in cfg.playtime_alphas:
        print(f"[{mode}] ALS Playtime alpha={alpha:g}", flush=True)
        confidence = train.copy().astype(np.float32)
        confidence.data = 1.0 + alpha * np.log1p(
            np.maximum(np.nan_to_num(train_playtime.data, nan=0.0), 0.0)
        )
        fit_als(confidence, f"ALS-Playtime-alpha{alpha:g}",
                {**als_params, "confidence": f"1 + {alpha:g} * log1p(playtime_minutes)"})

    scores = pd.DataFrame(rows).sort_values(
        ["NDCG@10", "Recall@10", "Precision@10"], ascending=False
    ).reset_index(drop=True)
    tail = pd.DataFrame(long_tail_rows)
    return scores, tail, all_recs


def sample_recommendations(
    path: Path, mode: str, train: sparse.csr_matrix, test: pd.DataFrame,
    users: np.ndarray, truth: dict[int, set[int]], recs: dict[int, np.ndarray],
    user_ids: np.ndarray, app_ids: np.ndarray, names: dict[int, str], model: str,
) -> None:
    hits = [int(u) for u in users if truth[int(u)].intersection(map(int, recs[int(u)]))]
    hit_set = set(hits)
    misses = [int(u) for u in users if int(u) not in hit_set]
    chosen = hits[:3] + misses[:2]
    test_stamps = test.set_index("user_idx")["review_timestamp"]

    def item(item_idx: int) -> str:
        appid = int(app_ids[item_idx])
        return f"{names.get(appid, '<unknown>')} (appid={appid})"

    lines = [f"Positive-only {mode} hold-out; example model: {model}", ""]
    for user in chosen:
        lines.extend([f"User: {user_ids[user]}", "Known positive games (up to 5):"])
        lines.extend(f"- {item(int(idx))}" for idx in train[user].indices[:5])
        title = "Hidden most recent positive review" if mode == "temporal" else "Hidden positive review"
        lines.append(f"{title}:")
        for idx in sorted(truth[user]):
            stamp = test_stamps.loc[user]
            when = "" if pd.isna(stamp) else " | review created " + str(
                pd.to_datetime(stamp, unit="s", utc=True)
            )
            lines.append(f"- {item(idx)}{when}")
        lines.append("Recommendations:")
        for rank, idx in enumerate(recs[user], 1):
            marker = " <- hit" if int(idx) in truth[user] else ""
            lines.append(f"{rank}. {item(int(idx))}{marker}")
        lines.extend(["", "-" * 72, ""])
    path.write_text("\n".join(lines), encoding="utf-8")


def run_split(
    mode: str, filtered: pd.DataFrame, applications: pd.DataFrame, cfg: v1.Config,
    output: Path, threads: int,
) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    train, train_playtime, user_ids, app_ids, test = split_interactions(filtered, cfg, mode)
    users = v1.select_eval_users(test, cfg)
    truth = v1.truth_by_user(test, users)
    train_popularity = np.diff(train.tocsc().indptr)
    catalog = pd.DataFrame({"appid": app_ids, "train_interactions": train_popularity})
    catalog = catalog[catalog.train_interactions > 0]
    catalog.to_csv(output / f"catalog_positive_{mode}.csv", index=False)
    cold_test = int(np.count_nonzero(train_popularity[test.item_idx.to_numpy()] == 0))
    scores, tail, all_recs = model_comparison(
        mode, train, train_playtime, users, truth, cfg, threads
    )
    scores.to_csv(output / f"model_comparison_positive_{mode}.csv", index=False)
    best = str(scores.iloc[0].Model)
    names = (applications.drop_duplicates("appid").set_index("appid")["name"]
             .fillna("<unnamed>").astype(str).to_dict())
    sample_recommendations(
        output / f"sample_recommendations_positive_{mode}.txt", mode, train,
        test, users, truth, all_recs[best], user_ids, app_ids, names, best,
    )
    info = {
        "users": int(len(user_ids)), "games_before_holdout": int(len(app_ids)),
        "interactions": int(len(filtered)), "train_interactions": int(train.nnz),
        "test_interactions": int(len(test)), "evaluation_users": int(len(users)),
        "train_catalog_games": int(len(catalog)),
        "held_out_games_unseen_by_any_training_user": cold_test,
        "best_by_ndcg": best,
        "holdout": "one seeded random interaction per user" if mode == "random"
                   else "most recent positive review per user; App ID breaks timestamp ties",
    }
    return scores, tail, info


def comparison_to_v1(root: Path, scores: dict[str, pd.DataFrame]) -> dict:
    old_path = root / "results/model_comparison.csv"
    if not old_path.is_file():
        return {"v1_available": False}
    old = pd.read_csv(old_path).set_index("Model")
    output: dict = {"v1_available": True, "v1_best_by_ndcg": old["NDCG@10"].idxmax(),
                    "models": {}}
    random = scores["random"].set_index("Model")
    temporal = scores["temporal"].set_index("Model")
    for name in random.index:
        output["models"][name] = {
            "v1_recall": float(old.loc[name, "Recall@10"]),
            "v1_ndcg": float(old.loc[name, "NDCG@10"]),
            "positive_random_recall": float(random.loc[name, "Recall@10"]),
            "positive_random_ndcg": float(random.loc[name, "NDCG@10"]),
            "positive_temporal_recall": float(temporal.loc[name, "Recall@10"]),
            "positive_temporal_ndcg": float(temporal.loc[name, "NDCG@10"]),
        }
    return output


def main() -> None:
    args = arguments()
    cfg = v1.Config(seed=args.seed, max_eval_users=args.max_eval_users)
    if args.output.resolve() == (Path(__file__).resolve().parents[1] / "results").resolve():
        raise ValueError("V2 output cannot be the first experiment's results directory")
    args.output.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()
    print("Reading positive reviews and validating timestamps...", flush=True)
    interactions, apps, profile = load_positive(args.reviews, args.applications)
    random_data, random_rounds = v1.iterative_filter(
        interactions, cfg.min_user_interactions, cfg.min_game_interactions
    )
    temporal_source = interactions.dropna(subset=["review_timestamp"])
    temporal_data, temporal_rounds = v1.iterative_filter(
        temporal_source, cfg.min_user_interactions, cfg.min_game_interactions
    )
    profile["filtering"] = {
        "method": "iterative user/game 5-core on deduplicated positive game reviews",
        "min_user_interactions": cfg.min_user_interactions,
        "min_game_interactions": cfg.min_game_interactions,
        "random": {"users": int(random_data.author_steamid.nunique()),
                   "games": int(random_data.appid.nunique()),
                   "interactions": int(len(random_data)), "rounds": random_rounds},
        "temporal": {"users": int(temporal_data.author_steamid.nunique()),
                     "games": int(temporal_data.appid.nunique()),
                     "interactions": int(len(temporal_data)), "rounds": temporal_rounds},
    }
    (args.output / "data_profile_positive.txt").write_text(
        json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    all_scores: dict[str, pd.DataFrame] = {}
    tails: list[pd.DataFrame] = []
    split_infos: dict[str, dict] = {}
    with threadpool_limits(limits=1, user_api="blas"):
        for mode, data in (("random", random_data), ("temporal", temporal_data)):
            scores, tail, info = run_split(mode, data, apps, cfg, args.output, args.threads)
            all_scores[mode] = scores
            tails.append(tail)
            split_infos[mode] = info
    pd.concat(tails, ignore_index=True).to_csv(args.output / "long_tail_analysis.csv", index=False)
    summary = {
        "config": asdict(cfg),
        "execution_threads": args.threads,
        "environment": {"python": sys.version, "platform": platform.platform(),
                        "pandas": pd.__version__, "numpy": np.__version__},
        "profile": profile,
        "splits": split_infos,
        "comparison_to_v1": comparison_to_v1(Path(__file__).resolve().parents[1], all_scores),
        "runtime_seconds": time.perf_counter() - started,
    }
    (args.output / "run_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    for mode, scores in all_scores.items():
        print(f"\n{mode.upper()}\n{scores.to_string(index=False)}", flush=True)
    print(f"V2 complete in {summary['runtime_seconds']:.1f}s: {args.output}", flush=True)


if __name__ == "__main__":
    main()
