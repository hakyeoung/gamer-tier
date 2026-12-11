"""Reproducible offline comparison of Steam Top-N recommenders.

The experiment intentionally uses Steam App IDs as item identifiers.  It reads
only the four review columns needed for recommendation, which keeps the full
dataset manageable on a workstation.
"""

from __future__ import annotations

import argparse
import json
import platform
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Iterable

import numpy as np
import pandas as pd
from scipy import sparse

try:
    from implicit.als import AlternatingLeastSquares
    from implicit.bpr import BayesianPersonalizedRanking
except ImportError as exc:  # pragma: no cover - gives a useful CLI error
    raise SystemExit(
        "The 'implicit' package is required. Install requirements.txt in a "
        "Python 3.12 virtual environment before running this script."
    ) from exc


REVIEW_COLUMNS = [
    "author_steamid",
    "appid",
    "author_playtime_forever",
    "voted_up",
]
APPLICATION_COLUMNS = ["appid", "name", "type", "release_date"]


@dataclass(frozen=True)
class Config:
    seed: int = 20250923
    top_n: int = 10
    min_user_interactions: int = 5
    min_game_interactions: int = 5
    max_eval_users: int = 5000
    knn_values: tuple[int, ...] = (20, 50, 100)
    als_factors: int = 64
    als_regularization: float = 0.01
    als_iterations: int = 20
    bpr_factors: int = 64
    bpr_regularization: float = 0.01
    bpr_learning_rate: float = 0.01
    bpr_iterations: int = 50
    playtime_alphas: tuple[float, ...] = (1.0, 5.0)


def parse_args() -> argparse.Namespace:
    here = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--reviews",
        type=Path,
        default=here.parent / "experiment" / "data" / "reviews.csv",
    )
    parser.add_argument(
        "--applications",
        type=Path,
        default=here.parent / "experiment" / "data" / "applications.csv",
    )
    parser.add_argument("--output", type=Path, default=here / "results")
    parser.add_argument("--max-eval-users", type=int, default=5000)
    parser.add_argument("--seed", type=int, default=20250923)
    parser.add_argument("--threads", type=int, default=0)
    return parser.parse_args()


def require_columns(path: Path, expected: list[str]) -> dict[str, str]:
    header = pd.read_csv(path, nrows=0)
    missing = sorted(set(expected) - set(header.columns))
    if missing:
        raise ValueError(f"{path} is missing required columns: {missing}")
    return {name: str(dtype) for name, dtype in header.dtypes.items() if name in expected}


def describe_counts(counts: pd.Series) -> dict[str, float | int]:
    return {
        "mean": float(counts.mean()),
        "median": float(counts.median()),
        "p25": float(counts.quantile(0.25)),
        "p75": float(counts.quantile(0.75)),
        "max": int(counts.max()),
    }


def profile_raw(reviews: pd.DataFrame, applications: pd.DataFrame) -> dict:
    user_counts = reviews.groupby("author_steamid", sort=False).size()
    game_counts = reviews.groupby("appid", sort=False).size()
    duplicate_mask = reviews.duplicated(["author_steamid", "appid"], keep=False)
    duplicate_extra = reviews.duplicated(["author_steamid", "appid"]).sum()
    return {
        "reviews": int(len(reviews)),
        "unique_users": int(reviews["author_steamid"].nunique()),
        "unique_apps_in_reviews": int(reviews["appid"].nunique()),
        "applications": int(len(applications)),
        "interaction_count_per_user": describe_counts(user_counts),
        "interaction_count_per_game": describe_counts(game_counts),
        "voted_up_ratio": float(reviews["voted_up"].mean()),
        "zero_playtime_ratio": float(reviews["playtime"].fillna(0).eq(0).mean()),
        "duplicate_user_app_rows": int(duplicate_extra),
        "rows_in_duplicate_user_app_groups": int(duplicate_mask.sum()),
        "has_duplicate_user_app_interactions": bool(duplicate_extra > 0),
        "application_type_counts": {
            str(k): int(v)
            for k, v in applications["type"].fillna("<missing>").value_counts().items()
        },
    }


def load_data(reviews_path: Path, applications_path: Path) -> tuple[pd.DataFrame, pd.DataFrame, dict]:
    for path in (reviews_path, applications_path):
        if not path.is_file():
            raise FileNotFoundError(f"Required dataset file not found: {path}")

    review_header_types = require_columns(reviews_path, REVIEW_COLUMNS)
    app_header_types = require_columns(applications_path, APPLICATION_COLUMNS)

    reviews = pd.read_csv(
        reviews_path,
        usecols=REVIEW_COLUMNS,
        dtype={"author_steamid": "string", "appid": "Int64", "voted_up": "boolean"},
    ).rename(columns={"author_playtime_forever": "playtime"})
    reviews["playtime"] = pd.to_numeric(reviews["playtime"], errors="coerce")
    reviews = reviews.dropna(subset=["author_steamid", "appid"])
    reviews["appid"] = reviews["appid"].astype("int64")

    applications = pd.read_csv(
        applications_path,
        usecols=APPLICATION_COLUMNS,
        dtype={"appid": "Int64", "name": "string", "type": "string", "release_date": "string"},
    ).dropna(subset=["appid"])
    applications["appid"] = applications["appid"].astype("int64")

    schema = {
        "reviews_required_columns": {
            "author_steamid": str(reviews["author_steamid"].dtype),
            "appid": str(reviews["appid"].dtype),
            "author_playtime_forever": str(reviews["playtime"].dtype),
            "voted_up": str(reviews["voted_up"].dtype),
        },
        "applications_required_columns": {
            col: str(applications[col].dtype) for col in APPLICATION_COLUMNS
        },
        "csv_header_inferred_types": {
            "reviews": review_header_types,
            "applications": app_header_types,
        },
        "playtime_unit": "minutes (Steam author_playtime_forever convention)",
    }
    return reviews, applications, schema


def iterative_filter(
    interactions: pd.DataFrame, min_users: int, min_games: int
) -> tuple[pd.DataFrame, int]:
    current = interactions
    rounds = 0
    while True:
        rounds += 1
        before = len(current)
        user_counts = current.groupby("author_steamid", sort=False)["appid"].transform("size")
        current = current[user_counts >= min_users]
        game_counts = current.groupby("appid", sort=False)["author_steamid"].transform("size")
        current = current[game_counts >= min_games]
        if len(current) == before:
            return current.reset_index(drop=True), rounds


def prepare_interactions(
    reviews: pd.DataFrame, applications: pd.DataFrame, cfg: Config
) -> tuple[pd.DataFrame, dict]:
    game_ids = set(applications.loc[applications["type"].str.lower().eq("game"), "appid"])
    game_reviews = reviews[reviews["appid"].isin(game_ids)].copy()
    before_dedup = len(game_reviews)
    # A user/app pair is one implicit event. Preserve strongest observed playtime
    # and whether any duplicate review was positive.
    game_reviews["voted_up"] = game_reviews["voted_up"].fillna(False).astype(bool)
    deduped = (
        game_reviews.groupby(["author_steamid", "appid"], as_index=False, sort=False)
        .agg(playtime=("playtime", "max"), voted_up=("voted_up", "max"))
    )
    filtered, rounds = iterative_filter(
        deduped, cfg.min_user_interactions, cfg.min_game_interactions
    )
    details = {
        "type_filter": "applications.type == game (case-insensitive)",
        "rows_after_game_type_filter": int(before_dedup),
        "unique_pairs_after_deduplication": int(len(deduped)),
        "deduplicated_rows_removed": int(before_dedup - len(deduped)),
        "min_user_interactions": cfg.min_user_interactions,
        "min_game_interactions": cfg.min_game_interactions,
        "iterative_filter_rounds": rounds,
        "final_interactions": int(len(filtered)),
        "final_users": int(filtered["author_steamid"].nunique()),
        "final_games": int(filtered["appid"].nunique()),
    }
    return filtered, details


def encode_and_split(
    interactions: pd.DataFrame, cfg: Config
) -> tuple[sparse.csr_matrix, sparse.csr_matrix, np.ndarray, np.ndarray, pd.DataFrame]:
    user_ids = np.sort(interactions["author_steamid"].unique())
    app_ids = np.sort(interactions["appid"].unique())
    user_map = pd.Series(np.arange(len(user_ids), dtype=np.int32), index=user_ids)
    app_map = pd.Series(np.arange(len(app_ids), dtype=np.int32), index=app_ids)

    encoded = interactions.copy()
    encoded["user_idx"] = encoded["author_steamid"].map(user_map).astype("int32")
    encoded["item_idx"] = encoded["appid"].map(app_map).astype("int32")
    encoded = encoded.sort_values(["user_idx", "item_idx"]).reset_index(drop=True)

    # One deterministic random holdout per user. With min_user >= 5 every
    # evaluated user remains represented by at least four training events.
    rng = np.random.default_rng(cfg.seed)
    holdout_rows: list[int] = []
    for _, indices in encoded.groupby("user_idx", sort=False).indices.items():
        holdout_rows.append(int(rng.choice(indices)))
    test_mask = np.zeros(len(encoded), dtype=bool)
    test_mask[holdout_rows] = True
    train_df = encoded.loc[~test_mask]
    test_df = encoded.loc[test_mask]

    shape = (len(user_ids), len(app_ids))
    train = sparse.csr_matrix(
        (np.ones(len(train_df), dtype=np.float32), (train_df["user_idx"], train_df["item_idx"])),
        shape=shape,
    )
    train.sum_duplicates()
    playtime_values = np.nan_to_num(train_df["playtime"].to_numpy(np.float32), nan=0.0)
    train_playtime = sparse.csr_matrix(
        (playtime_values, (train_df["user_idx"], train_df["item_idx"])), shape=shape
    )
    return train, train_playtime, user_ids, app_ids, test_df


def select_eval_users(test_df: pd.DataFrame, cfg: Config) -> np.ndarray:
    users = np.sort(test_df["user_idx"].unique()).astype(np.int32)
    if cfg.max_eval_users <= 0 or len(users) <= cfg.max_eval_users:
        return users
    rng = np.random.default_rng(cfg.seed + 1)
    return np.sort(rng.choice(users, cfg.max_eval_users, replace=False)).astype(np.int32)


def truth_by_user(test_df: pd.DataFrame, eval_users: np.ndarray) -> dict[int, set[int]]:
    allowed = set(map(int, eval_users))
    return {
        int(user): set(map(int, group["item_idx"]))
        for user, group in test_df.groupby("user_idx", sort=False)
        if int(user) in allowed
    }


def top_indices(scores: np.ndarray, n: int) -> np.ndarray:
    finite = np.flatnonzero(np.isfinite(scores))
    if not len(finite):
        return np.empty(0, dtype=np.int32)
    n = min(n, len(finite))
    local = np.argpartition(scores[finite], -n)[-n:]
    chosen = finite[local]
    return chosen[np.argsort(scores[chosen])[::-1]].astype(np.int32)


def evaluate(
    recommendations: dict[int, np.ndarray], truth: dict[int, set[int]], top_n: int, catalog_size: int
) -> dict[str, float]:
    precisions: list[float] = []
    recalls: list[float] = []
    ndcgs: list[float] = []
    covered: set[int] = set()
    for user, relevant in truth.items():
        recs = list(map(int, recommendations.get(user, np.empty(0, dtype=np.int32))))[:top_n]
        covered.update(recs)
        hits = [1 if item in relevant else 0 for item in recs]
        precisions.append(sum(hits) / top_n)
        recalls.append(sum(hits) / len(relevant))
        dcg = sum(hit / np.log2(rank + 2) for rank, hit in enumerate(hits))
        ideal = sum(1.0 / np.log2(rank + 2) for rank in range(min(len(relevant), top_n)))
        ndcgs.append(dcg / ideal if ideal else 0.0)
    return {
        "Precision@10": float(np.mean(precisions)),
        "Recall@10": float(np.mean(recalls)),
        "NDCG@10": float(np.mean(ndcgs)),
        "Coverage": float(len(covered) / catalog_size),
        "EvaluatedUsers": len(truth),
    }


def popularity_recommend(
    train: sparse.csr_matrix, eval_users: Iterable[int], top_n: int
) -> dict[int, np.ndarray]:
    popularity = np.asarray(train.sum(axis=0)).ravel()
    order = np.argsort(popularity)[::-1]
    recs: dict[int, np.ndarray] = {}
    for user in eval_users:
        seen = set(map(int, train[int(user)].indices))
        recs[int(user)] = np.fromiter(
            (int(item) for item in order if int(item) not in seen),
            dtype=np.int32,
            count=top_n,
        )
    return recs


def knn_recommend_all_k(
    train: sparse.csr_matrix,
    eval_users: Iterable[int],
    top_n: int,
    k_values: tuple[int, ...],
) -> dict[int, dict[int, np.ndarray]]:
    lengths = np.sqrt(np.asarray(train.multiply(train).sum(axis=1)).ravel())
    normalized = sparse.diags(1.0 / np.maximum(lengths, 1e-12)) @ train
    outputs = {k: {} for k in k_values}
    max_k = max(k_values)
    for user in eval_users:
        user = int(user)
        similarity = (normalized[user] @ normalized.T).tocsr()
        neighbor_ids = similarity.indices
        neighbor_scores = similarity.data
        keep = neighbor_ids != user
        neighbor_ids, neighbor_scores = neighbor_ids[keep], neighbor_scores[keep]
        if len(neighbor_ids) > max_k:
            selected = np.argpartition(neighbor_scores, -max_k)[-max_k:]
            selected = selected[np.argsort(neighbor_scores[selected])[::-1]]
            neighbor_ids, neighbor_scores = neighbor_ids[selected], neighbor_scores[selected]
        else:
            order = np.argsort(neighbor_scores)[::-1]
            neighbor_ids, neighbor_scores = neighbor_ids[order], neighbor_scores[order]
        seen = train[user].indices
        for k in k_values:
            ids, weights = neighbor_ids[:k], neighbor_scores[:k]
            if len(ids):
                scores = np.asarray(weights @ train[ids]).ravel()
            else:
                scores = np.zeros(train.shape[1], dtype=np.float32)
            scores[seen] = -np.inf
            outputs[k][user] = top_indices(scores, top_n)
    return outputs


def implicit_recommend(
    model, train: sparse.csr_matrix, eval_users: np.ndarray, top_n: int
) -> dict[int, np.ndarray]:
    outputs: dict[int, np.ndarray] = {}
    # Batch recommendation is substantially faster and remains deterministic.
    batch_size = 1024
    for start in range(0, len(eval_users), batch_size):
        users = eval_users[start : start + batch_size]
        ids, _ = model.recommend(
            users,
            train[users],
            N=top_n,
            filter_already_liked_items=True,
        )
        if ids.ndim == 1:
            ids = ids.reshape(1, -1)
        for user, items in zip(users, ids):
            outputs[int(user)] = np.asarray(items, dtype=np.int32)
    return outputs


def timed_recommend(fn) -> tuple[dict[int, np.ndarray], float]:
    started = time.perf_counter()
    recs = fn()
    return recs, time.perf_counter() - started


def add_result(
    results: list[dict], model: str, parameters: dict, metrics: dict, train_s: float, recommend_s: float
) -> None:
    results.append(
        {
            "Model": model,
            **metrics,
            "TrainSeconds": train_s,
            "RecommendSeconds": recommend_s,
            "Parameters": json.dumps(parameters, sort_keys=True),
        }
    )


def write_profile(path: Path, schema: dict, raw: dict, filtering: dict, split: dict) -> None:
    lines = [
        "Steam Dataset 2025 recommendation experiment data profile",
        "=" * 58,
        "",
        "Required-column schema:",
        json.dumps(schema, ensure_ascii=False, indent=2),
        "",
        "Raw dataset profile:",
        json.dumps(raw, ensure_ascii=False, indent=2),
        "",
        "Filtering:",
        json.dumps(filtering, ensure_ascii=False, indent=2),
        "",
        "Train/test split:",
        json.dumps(split, ensure_ascii=False, indent=2),
    ]
    path.write_text("\n".join(lines), encoding="utf-8")


def write_samples(
    path: Path,
    sample_users: np.ndarray,
    train: sparse.csr_matrix,
    truth: dict[int, set[int]],
    recommendations: dict[int, np.ndarray],
    user_ids: np.ndarray,
    app_ids: np.ndarray,
    app_names: dict[int, str],
    model_name: str,
) -> None:
    def item_name(item_idx: int) -> str:
        appid = int(app_ids[item_idx])
        return f"{app_names.get(appid, '<unknown>')} (appid={appid})"

    lines: list[str] = []
    for user in sample_users:
        user = int(user)
        known = train[user].indices
        # Show the five most popular-looking known entries only to keep output readable.
        lines.extend([f"User: {user_ids[user]}", "", "Known games (up to 5):"])
        lines.extend(f"- {item_name(int(item))}" for item in known[:5])
        lines.extend(["", "Hidden test games:"])
        lines.extend(f"- {item_name(item)}" for item in sorted(truth[user]))
        lines.extend(["", f"{model_name} recommendations:"])
        for rank, item in enumerate(recommendations[user], 1):
            marker = " <- hit" if int(item) in truth[user] else ""
            lines.append(f"{rank}. {item_name(int(item))}{marker}")
        lines.extend(["", "-" * 72, ""])
    path.write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    args = parse_args()
    cfg = Config(seed=args.seed, max_eval_users=args.max_eval_users)
    args.output.mkdir(parents=True, exist_ok=True)
    total_started = time.perf_counter()

    print("Loading and profiling source CSV files...", flush=True)
    reviews, applications, schema = load_data(args.reviews, args.applications)
    raw_profile = profile_raw(reviews, applications)
    interactions, filtering = prepare_interactions(reviews, applications, cfg)
    # Release the largest raw frame before model fitting.
    del reviews

    train, train_playtime, user_ids, app_ids, test_df = encode_and_split(interactions, cfg)
    eval_users = select_eval_users(test_df, cfg)
    truth = truth_by_user(test_df, eval_users)
    split_info = {
        "method": "one random held-out interaction per user",
        "seed": cfg.seed,
        "train_interactions": int(train.nnz),
        "test_interactions": int(len(test_df)),
        "evaluation_users": int(len(eval_users)),
        "evaluation_user_sampling": (
            "all eligible users"
            if len(eval_users) == test_df["user_idx"].nunique()
            else f"fixed-seed sample capped at {cfg.max_eval_users} users"
        ),
    }
    write_profile(args.output / "data_profile.txt", schema, raw_profile, filtering, split_info)
    (args.output / "experiment_metadata.json").write_text(
        json.dumps(
            {
                "config": asdict(cfg),
                "schema": schema,
                "raw_profile": raw_profile,
                "filtering": filtering,
                "split": split_info,
                "environment": {
                    "python": sys.version,
                    "platform": platform.platform(),
                },
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    results: list[dict] = []
    all_recommendations: dict[str, dict[int, np.ndarray]] = {}

    print(f"Evaluating popularity for {len(eval_users):,} users...", flush=True)
    recs, rec_s = timed_recommend(lambda: popularity_recommend(train, eval_users, cfg.top_n))
    all_recommendations["Popularity"] = recs
    add_result(results, "Popularity", {}, evaluate(recs, truth, cfg.top_n, train.shape[1]), 0.0, rec_s)

    print(f"Evaluating User-KNN at K={cfg.knn_values}...", flush=True)
    started = time.perf_counter()
    knn_outputs = knn_recommend_all_k(train, eval_users, cfg.top_n, cfg.knn_values)
    knn_s = time.perf_counter() - started
    for k, output in knn_outputs.items():
        name = f"User-KNN-k{k}"
        all_recommendations[name] = output
        add_result(
            results,
            name,
            {"similarity": "cosine", "neighbors": k},
            evaluate(output, truth, cfg.top_n, train.shape[1]),
            0.0,
            knn_s,
        )

    print("Training ALS-Binary...", flush=True)
    als = AlternatingLeastSquares(
        factors=cfg.als_factors,
        regularization=cfg.als_regularization,
        iterations=cfg.als_iterations,
        random_state=cfg.seed,
        num_threads=args.threads,
    )
    started = time.perf_counter()
    als.fit(train, show_progress=False)
    train_s = time.perf_counter() - started
    recs, rec_s = timed_recommend(lambda: implicit_recommend(als, train, eval_users, cfg.top_n))
    all_recommendations["ALS-Binary"] = recs
    add_result(
        results,
        "ALS-Binary",
        {"factors": cfg.als_factors, "regularization": cfg.als_regularization, "iterations": cfg.als_iterations},
        evaluate(recs, truth, cfg.top_n, train.shape[1]),
        train_s,
        rec_s,
    )

    print("Training BPR...", flush=True)
    bpr = BayesianPersonalizedRanking(
        factors=cfg.bpr_factors,
        regularization=cfg.bpr_regularization,
        learning_rate=cfg.bpr_learning_rate,
        iterations=cfg.bpr_iterations,
        random_state=cfg.seed,
        num_threads=args.threads,
        verify_negative_samples=True,
    )
    started = time.perf_counter()
    bpr.fit(train, show_progress=False)
    train_s = time.perf_counter() - started
    recs, rec_s = timed_recommend(lambda: implicit_recommend(bpr, train, eval_users, cfg.top_n))
    all_recommendations["BPR"] = recs
    add_result(
        results,
        "BPR",
        {
            "factors": cfg.bpr_factors,
            "regularization": cfg.bpr_regularization,
            "learning_rate": cfg.bpr_learning_rate,
            "iterations": cfg.bpr_iterations,
        },
        evaluate(recs, truth, cfg.top_n, train.shape[1]),
        train_s,
        rec_s,
    )

    # Steam playtime is minutes. Confidence retains a base event weight and
    # log1p caps the influence of extreme playtime values.
    for alpha in cfg.playtime_alphas:
        print(f"Training ALS-Playtime (alpha={alpha:g})...", flush=True)
        confidence = train.copy().astype(np.float32)
        aligned_playtime = train_playtime.copy().astype(np.float32)
        aligned_playtime.data = 1.0 + alpha * np.log1p(np.maximum(aligned_playtime.data, 0.0))
        # Entries with missing/zero playtime still receive confidence 1.
        confidence.data = aligned_playtime.data
        model = AlternatingLeastSquares(
            factors=cfg.als_factors,
            regularization=cfg.als_regularization,
            iterations=cfg.als_iterations,
            random_state=cfg.seed,
            num_threads=args.threads,
        )
        started = time.perf_counter()
        model.fit(confidence, show_progress=False)
        train_s = time.perf_counter() - started
        recs, rec_s = timed_recommend(lambda: implicit_recommend(model, train, eval_users, cfg.top_n))
        name = f"ALS-Playtime-alpha{alpha:g}"
        all_recommendations[name] = recs
        add_result(
            results,
            name,
            {
                "factors": cfg.als_factors,
                "regularization": cfg.als_regularization,
                "iterations": cfg.als_iterations,
                "confidence": f"1 + {alpha:g} * log1p(playtime_minutes)",
            },
            evaluate(recs, truth, cfg.top_n, train.shape[1]),
            train_s,
            rec_s,
        )

    result_df = pd.DataFrame(results).sort_values(
        ["NDCG@10", "Recall@10", "Precision@10"], ascending=False
    )
    result_df.to_csv(args.output / "model_comparison.csv", index=False)
    best_name = str(result_df.iloc[0]["Model"])
    app_names = (
        applications.drop_duplicates("appid").set_index("appid")["name"].fillna("<unnamed>").astype(str).to_dict()
    )
    sample_users = eval_users[: min(5, len(eval_users))]
    write_samples(
        args.output / "sample_recommendations.txt",
        sample_users,
        train,
        truth,
        all_recommendations[best_name],
        user_ids,
        app_ids,
        app_names,
        best_name,
    )
    summary = {
        "best_model_by_ndcg": best_name,
        "best_metrics": result_df.iloc[0].to_dict(),
        "total_runtime_seconds": time.perf_counter() - total_started,
    }
    (args.output / "run_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(result_df.to_string(index=False), flush=True)
    print(f"Completed in {summary['total_runtime_seconds']:.1f}s; results: {args.output}")


if __name__ == "__main__":
    main()
