"""Compare a few positive-review filters for temporal User-KNN and one Steam user."""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import sparse
from threadpoolctl import threadpool_limits

import run_experiment as v1
import run_experiment_v2 as v2
import run_real_user as real


ROOT = Path(__file__).resolve().parents[1]
POLICIES = (
    ("iterative_5core", "iterative", 5, 5),
    ("user_ge5", "user_only", 5, None),
    ("user_ge3", "user_only", 3, None),
    ("user_ge2", "user_only", 2, None),
    ("user_ge5_game_ge2_onepass", "one_pass", 5, 2),
)


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reviews", type=Path, default=ROOT.parent / "experiment/data/reviews.csv")
    parser.add_argument("--applications", type=Path,
                        default=ROOT.parent / "experiment/data/applications.csv")
    parser.add_argument("--owned-dir", type=Path, default=ROOT / "results_real_user",
                        help="Existing known_games.csv and unknown_games.csv")
    parser.add_argument("--output", type=Path, default=ROOT / "results_filter_experiment")
    parser.add_argument("--seed", type=int, default=20250923)
    parser.add_argument("--max-eval-users", type=int, default=0,
                        help="0 evaluates every eligible user; positive N is a fixed-seed sample")
    parser.add_argument("--batch-size", type=int, default=256)
    return parser.parse_args()


def load_owned(path: Path) -> pd.DataFrame:
    paths = [path / "known_games.csv", path / "unknown_games.csv"]
    for item in paths:
        if not item.is_file():
            raise FileNotFoundError(f"Previous real-user file missing: {item}")
    owned = pd.concat((pd.read_csv(item) for item in paths), ignore_index=True)
    return real.validate_owned(owned)


def apply_policy(source: pd.DataFrame, method: str, user_min: int,
                 game_min: int | None) -> tuple[pd.DataFrame, int]:
    if method == "iterative":
        return v1.iterative_filter(source, user_min, int(game_min))
    user_counts = source.groupby("author_steamid").size()
    selected = source[source.author_steamid.map(user_counts) >= user_min]
    if method == "one_pass":
        game_counts = selected.groupby("appid").size()
        selected = selected[selected.appid.map(game_counts) >= int(game_min)]
    return selected.reset_index(drop=True), 1


def split_temporal(filtered: pd.DataFrame) -> tuple[sparse.csr_matrix, np.ndarray,
                                                     np.ndarray, np.ndarray, np.ndarray]:
    """Hold out one latest item for every user with at least two post-filter items."""
    user_ids = np.sort(filtered.author_steamid.unique())
    app_ids = np.sort(filtered.appid.unique())
    user_map = pd.Series(np.arange(len(user_ids), dtype=np.int32), index=user_ids)
    app_map = pd.Series(np.arange(len(app_ids), dtype=np.int32), index=app_ids)
    encoded = filtered[["author_steamid", "appid", "review_timestamp"]].copy()
    encoded["user_idx"] = encoded.author_steamid.map(user_map).astype("int32")
    encoded["item_idx"] = encoded.appid.map(app_map).astype("int32")
    counts = encoded.groupby("user_idx").size()
    eligible = set(map(int, counts[counts >= 2].index))
    encoded = encoded.sort_values(["user_idx", "review_timestamp", "appid"])
    test = encoded[encoded.user_idx.isin(eligible)].groupby("user_idx", sort=False).tail(1)
    train_rows = encoded.drop(index=test.index)
    train = sparse.csr_matrix(
        (np.ones(len(train_rows), dtype=np.float32),
         (train_rows.user_idx, train_rows.item_idx)),
        shape=(len(user_ids), len(app_ids)),
    )
    test = test.sort_values("user_idx")
    return (train, user_ids, app_ids, test.user_idx.to_numpy(np.int32),
            test.item_idx.to_numpy(np.int32))


def offline_evaluate(train: sparse.csr_matrix, user_ids: np.ndarray,
                     app_ids: np.ndarray, test_users: np.ndarray,
                     test_items: np.ndarray, names: dict[int, str],
                     seed: int, max_eval_users: int, batch_size: int,
                     sample_path: Path) -> dict:
    eligible_count = len(test_users)
    if max_eval_users > 0 and eligible_count > max_eval_users:
        chosen = np.sort(np.random.default_rng(seed + 1).choice(
            eligible_count, max_eval_users, replace=False))
        test_users, test_items = test_users[chosen], test_items[chosen]
    evaluated = len(test_users)
    popularity = np.diff(train.tocsc().indptr)
    catalog_indices = np.flatnonzero(popularity > 0)
    catalog_size = len(catalog_indices)
    p20, p50 = np.quantile(popularity[catalog_indices], [0.2, 0.5])
    fallback = np.argsort(popularity)[::-1]
    lengths = np.sqrt(np.diff(train.indptr)).astype(np.float32)
    normalized = sparse.diags(1 / np.maximum(lengths, 1e-12)) @ train
    normalized = normalized.tocsr()
    normalized_transpose = normalized.T.tocsc()
    hit_count = 0
    ndcg_sum = 0.0
    conditional_hit = 0
    conditional_ndcg = 0.0
    known_test = 0
    covered: set[int] = set()
    recommended_popularity: list[int] = []
    fallback_slots = 0
    sample_lines: list[str] = []
    started = time.perf_counter()

    for start in range(0, evaluated, batch_size):
        batch_users = test_users[start:start + batch_size]
        similarities = (normalized[batch_users] @ normalized_transpose).tocsr()
        for offset, user in enumerate(batch_users):
            user = int(user)
            truth = int(test_items[start + offset])
            known = popularity[truth] > 0
            known_test += int(known)
            a, b = similarities.indptr[offset:offset + 2]
            neighbor_ids = similarities.indices[a:b]
            neighbor_scores = similarities.data[a:b]
            valid = neighbor_ids != user
            neighbor_ids, neighbor_scores = neighbor_ids[valid], neighbor_scores[valid]
            if len(neighbor_ids) > 20:
                top = np.argpartition(neighbor_scores, -20)[-20:]
                top = top[np.argsort(neighbor_scores[top])[::-1]]
            else:
                top = np.argsort(neighbor_scores)[::-1]
            neighbor_ids, neighbor_scores = neighbor_ids[top], neighbor_scores[top]
            if len(neighbor_ids):
                scores = np.asarray(neighbor_scores @ train[neighbor_ids]).ravel()
            else:
                scores = np.zeros(train.shape[1], dtype=np.float32)
            seen = train[user].indices
            scores[seen] = -np.inf
            proposed = v1.top_indices(scores, 10)
            # Match run_experiment_v2.valid_train_catalog_recommendations.
            used = set(map(int, seen))
            selected: list[int] = []
            for item in proposed:
                item = int(item)
                if popularity[item] > 0 and item not in used:
                    selected.append(item)
                    used.add(item)
            if len(selected) < 10:
                for item in fallback:
                    item = int(item)
                    if popularity[item] > 0 and item not in used:
                        selected.append(item)
                        used.add(item)
                        fallback_slots += 1
                        if len(selected) == 10:
                            break
            covered.update(selected)
            recommended_popularity.extend(map(int, popularity[selected]))
            if truth in selected:
                hit_count += 1
                gain = 1 / np.log2(selected.index(truth) + 2)
                ndcg_sum += gain
                if known:
                    conditional_hit += 1
                    conditional_ndcg += gain
            if start + offset < 5:
                test_appid = int(app_ids[truth])
                sample_lines.extend([
                    f"User: {user_ids[user]}",
                    f"Held-out: {names.get(test_appid, '<unnamed>')} (appid={test_appid}; in train={known})",
                    "Top 10:",
                ])
                sample_lines.extend(
                    f"{rank}. {names.get(int(app_ids[item]), '<unnamed>')} (appid={int(app_ids[item])})"
                    + (" <- hit" if item == truth else "")
                    for rank, item in enumerate(selected, 1)
                )
                sample_lines.append("")
        if start and start % 5000 < batch_size:
            print(f"  evaluated {min(start + batch_size, evaluated):,}/{evaluated:,} users", flush=True)

    sample_path.write_text("\n".join(sample_lines) + "\n", encoding="utf-8")
    values = np.asarray(recommended_popularity, dtype=np.int32)
    return {
        "evaluation_eligible_users": eligible_count,
        "evaluation_users": evaluated,
        "held_out_known_in_train": known_test,
        "test_item_catalog_coverage_pct": 100 * known_test / evaluated,
        "precision_at10": hit_count / (10 * evaluated),
        "recall_at10": hit_count / evaluated,
        "ndcg_at10": ndcg_sum / evaluated,
        "conditional_recall_at10": conditional_hit / known_test if known_test else None,
        "conditional_ndcg_at10": conditional_ndcg / known_test if known_test else None,
        "coverage": len(covered) / catalog_size,
        "train_catalog_games": catalog_size,
        "average_recommended_popularity": float(np.mean(values)),
        "median_recommended_popularity": float(np.median(values)),
        "bottom50_share": float(np.mean(values <= p50)),
        "bottom20_share": float(np.mean(values <= p20)),
        "bottom50_threshold": float(p50),
        "bottom20_threshold": float(p20),
        "unique_recommended_games": len(covered),
        "popularity_fallback_slots": fallback_slots,
        "runtime_seconds": time.perf_counter() - started,
    }


def real_user_evaluate(filtered: pd.DataFrame, owned: pd.DataFrame,
                       names: dict[int, str], output: Path, policy: str) -> tuple[dict, pd.DataFrame]:
    user_ids = np.sort(filtered.author_steamid.unique())
    app_ids = np.sort(filtered.appid.unique())
    user_map = pd.Series(np.arange(len(user_ids), dtype=np.int32), index=user_ids)
    app_map = pd.Series(np.arange(len(app_ids), dtype=np.int32), index=app_ids)
    rows = filtered.author_steamid.map(user_map).to_numpy(np.int32)
    columns = filtered.appid.map(app_map).to_numpy(np.int32)
    train = sparse.csr_matrix((np.ones(len(filtered), dtype=np.float32), (rows, columns)),
                              shape=(len(user_ids), len(app_ids)))
    popularity = np.diff(train.tocsc().indptr)
    catalog = set(map(int, app_ids))
    owned_ids = set(map(int, owned.appid))
    played_ids = set(map(int, owned.loc[owned.playtime_forever > 0, "appid"]))
    profile_ids = played_ids & catalog
    profile_indices = np.asarray(sorted(int(app_map[appid]) for appid in profile_ids),
                                 dtype=np.int32)
    neighbors, similarity = real.nearest_users(train, profile_indices, user_ids)
    recs = real.recommend(train, neighbors, similarity, owned_ids, app_ids,
                          names, popularity, 20)
    recs.to_csv(output / "knn20_real_user_recommendations" / f"{policy}.csv",
                index=False, encoding="utf-8-sig")
    neighbor_rows = []
    shared_counts = []
    profile_set = set(map(int, profile_indices))
    for rank, (user, score) in enumerate(zip(neighbors[:20], similarity[:20]), 1):
        shared = sorted(profile_set & set(map(int, train[int(user)].indices)))
        shared_counts.append(len(shared))
        neighbor_rows.append({
            "rank": rank, "user_id": str(user_ids[int(user)]),
            "cosine_similarity": float(score), "shared_game_count": len(shared),
            "shared_games": " | ".join(
                f"{names.get(int(app_ids[item]), '<unnamed>')} ({int(app_ids[item])})"
                for item in shared),
        })
    pd.DataFrame(neighbor_rows, columns=["rank", "user_id", "cosine_similarity",
                                         "shared_game_count", "shared_games"]).to_csv(
        output / "neighbors" / f"{policy}.csv", index=False, encoding="utf-8-sig")
    p20, p50 = np.quantile(popularity[popularity > 0], [0.2, 0.5])
    stats = real.recommendation_stats(recs, p20, p50)
    return ({
        "production_catalog_games": len(catalog),
        "owned_games_known": len(owned_ids & catalog),
        "owned_overlap_pct": 100 * len(owned_ids & catalog) / len(owned_ids),
        "played_games_known": len(profile_ids),
        "played_games_unknown": len(played_ids - catalog),
        "played_overlap_pct": 100 * len(profile_ids) / len(played_ids),
        "user_vector_games": len(profile_ids),
        "positive_neighbors": len(neighbors),
        "top20_available": len(recs) == 20,
        "real_recommendation_count": len(recs),
        "top20_neighbor_average_shared_games": float(np.mean(shared_counts)) if shared_counts else None,
        "top20_neighbor_median_shared_games": float(np.median(shared_counts)) if shared_counts else None,
        "top20_neighbor_shared_one_share": float(np.mean(np.asarray(shared_counts) == 1)) if shared_counts else None,
        "top20_neighbor_shared_ge2_count": int(np.sum(np.asarray(shared_counts) >= 2)),
        "real_average_recommended_popularity": stats["average_popularity"],
        "real_median_recommended_popularity": stats["median_popularity"],
        "real_bottom50_share": stats["bottom50_share"],
        "real_bottom20_share": stats["bottom20_share"],
        "real_recommendations_with_one_neighbor": int((recs.neighbor_support_count == 1).sum()),
        "real_recommendations_popularity_le2": int((recs.training_popularity <= 2).sum()),
    }, recs)


def data_profile(filtered: pd.DataFrame) -> dict:
    per_user = filtered.groupby("author_steamid").size().to_numpy()
    per_game = filtered.groupby("appid").size().to_numpy()
    return {
        "users": len(per_user), "games": len(per_game), "interactions": len(filtered),
        "average_interactions_per_user": float(np.mean(per_user)),
        "median_interactions_per_user": float(np.median(per_user)),
        "average_interactions_per_game": float(np.mean(per_game)),
        "median_interactions_per_game": float(np.median(per_game)),
    }


def main() -> None:
    args = arguments()
    if args.batch_size <= 0 or args.max_eval_users < 0:
        raise ValueError("batch-size must be positive and max-eval-users must be nonnegative")
    protected = [ROOT / name for name in ("results", "results_v2", "results_real_user")]
    resolved_output = args.output.resolve()
    if any(resolved_output == path.resolve() or path.resolve() in resolved_output.parents
           for path in protected):
        raise ValueError("Output must be separate from earlier experiment result directories")
    owned = load_owned(args.owned_dir)
    output = args.output
    for folder in (output, output / "knn20_real_user_recommendations",
                   output / "neighbors", output / "sample_recommendations"):
        folder.mkdir(parents=True, exist_ok=True)
    print("Loading positive reviews once for all filter policies...", flush=True)
    positive, applications, source_profile = v2.load_positive(args.reviews, args.applications)
    positive = positive.dropna(subset=["review_timestamp"])
    names = (applications.drop_duplicates("appid").set_index("appid")["name"]
             .fillna("<unnamed>").astype(str).to_dict())
    if "game_name" in owned:
        names.update({int(row.appid): str(row.game_name) for _, row in owned.iterrows()
                      if pd.notna(row.game_name) and str(row.game_name).strip()})
    all_rows: list[dict] = []
    recommendations: dict[str, pd.DataFrame] = {}
    with threadpool_limits(limits=1, user_api="blas"):
        for name, method, user_min, game_min in POLICIES:
            print(f"[{name}] Filtering...", flush=True)
            filtered, rounds = apply_policy(positive, method, user_min, game_min)
            profile = data_profile(filtered)
            train, user_ids, app_ids, test_users, test_items = split_temporal(filtered)
            played_ids = set(map(int, owned.loc[owned.playtime_forever > 0, "appid"]))
            offline_catalog = set(map(int, app_ids[np.diff(train.tocsc().indptr) > 0]))
            offline_played_known = len(played_ids & offline_catalog)
            print(f"[{name}] {profile['users']:,} users, {profile['games']:,} games, "
                  f"{len(test_users):,} eligible evaluation users", flush=True)
            offline = offline_evaluate(
                train, user_ids, app_ids, test_users, test_items, names, args.seed,
                args.max_eval_users, args.batch_size,
                output / "sample_recommendations" / f"{name}.txt")
            real_result, recs = real_user_evaluate(filtered, owned, names, output, name)
            recommendations[name] = recs
            row = {"policy": name, "filter_method": method, "user_min": user_min,
                   "game_min": game_min, "filter_rounds": rounds,
                   "offline_train_played_known": offline_played_known,
                   "offline_train_played_overlap_pct": 100 * offline_played_known / len(played_ids),
                   **profile, **offline, **real_result}
            all_rows.append(row)
            print(f"[{name}] test catalog={offline['test_item_catalog_coverage_pct']:.1f}%, "
                  f"Recall@10={offline['recall_at10']:.4f}, "
                  f"real played={real_result['played_games_known']}/"
                  f"{int((owned.playtime_forever > 0).sum())}, "
                  f"positive neighbors={real_result['positive_neighbors']}", flush=True)
    table = pd.DataFrame(all_rows)
    table.to_csv(output / "filter_policy_comparison.csv", index=False, encoding="utf-8-sig")
    offline_columns = ["policy", "evaluation_eligible_users", "evaluation_users",
                       "held_out_known_in_train", "test_item_catalog_coverage_pct",
                       "precision_at10", "recall_at10", "ndcg_at10",
                       "conditional_recall_at10", "conditional_ndcg_at10", "coverage",
                       "train_catalog_games", "average_recommended_popularity",
                       "median_recommended_popularity", "bottom50_share", "bottom20_share",
                       "unique_recommended_games", "popularity_fallback_slots", "runtime_seconds"]
    table[offline_columns].to_csv(output / "offline_metrics.csv", index=False,
                                  encoding="utf-8-sig")
    real_columns = ["policy", "production_catalog_games", "owned_games_known",
                    "owned_overlap_pct", "played_games_known", "played_games_unknown",
                    "played_overlap_pct", "user_vector_games", "positive_neighbors",
                    "top20_available", "real_recommendation_count",
                    "top20_neighbor_average_shared_games", "top20_neighbor_median_shared_games",
                    "top20_neighbor_shared_one_share", "top20_neighbor_shared_ge2_count",
                    "real_average_recommended_popularity", "real_median_recommended_popularity",
                    "real_bottom50_share", "real_bottom20_share",
                    "real_recommendations_with_one_neighbor",
                    "real_recommendations_popularity_le2",
                    "offline_train_played_known", "offline_train_played_overlap_pct"]
    table[real_columns].to_csv(output / "real_user_overlap.csv", index=False,
                               encoding="utf-8-sig")
    overlap_rows = []
    for a, _, _, _ in POLICIES:
        for b, _, _, _ in POLICIES:
            if a >= b:
                continue
            ids_a = set(map(int, recommendations[a].appid))
            ids_b = set(map(int, recommendations[b].appid))
            overlap_rows.append({"policy_a": a, "policy_b": b,
                                 "top20_overlap": len(ids_a & ids_b),
                                 "policy_a_count": len(ids_a), "policy_b_count": len(ids_b)})
    pd.DataFrame(overlap_rows).to_csv(output / "top20_overlap.csv", index=False,
                                      encoding="utf-8-sig")
    (output / "experiment_metadata.json").write_text(json.dumps({
        "source_profile": source_profile,
        "policy_order": [item[0] for item in POLICIES],
        "seed": args.seed, "max_eval_users": args.max_eval_users,
        "evaluation_method": "policy on all positive interactions, then latest per eligible user to test",
        "production_catalog_method": "full policy-filtered positive interactions, without test hold-out",
        "one_pass_policy": "user >= 5 once, then game >= 2 once; users with <2 remaining games stay in train but have no test item",
        "offline_recommendation_method": "run_experiment.py cosine User-KNN k=20 ranking and run_experiment_v2.py train-catalog validation/popularity fallback",
        "real_user_recommendation_method": "positive-score cosine User-KNN k=20, no zero-score fallback; owned games excluded",
        "conditional_metrics": "denominator includes only evaluated users whose test item exists in the train catalog",
        "overall_metrics": "denominator includes every evaluated user, including unrecommendable test items",
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    key = ["policy", "users", "games", "interactions", "test_item_catalog_coverage_pct",
           "recall_at10", "ndcg_at10", "coverage", "train_catalog_games",
           "production_catalog_games", "offline_train_played_known",
           "played_games_known", "played_overlap_pct",
           "positive_neighbors", "real_recommendation_count",
           "real_average_recommended_popularity", "real_bottom20_share"]
    lines = ["Filter policy comparison: positive-only temporal User-KNN k=20",
             "Overall Recall/NDCG count unrecommendable held-out items as misses.",
             "Conditional Recall/NDCG include only test items present in the train catalog.",
             "Offline results reproduce the v2 KNN ranking and train-catalog popularity fallback.",
             "Real-user results have no zero-score fallback and use the full policy catalog.",
             "Shared-game counts are diagnostic only; no hard neighbor threshold is applied.",
             "Policies evaluate different user populations, so offline score differences include cohort effects.", "",
             "[Key comparison]", table[key].to_string(index=False), ""]
    for name, _, _, _ in POLICIES:
        row = table.loc[table.policy == name].iloc[0]
        recs = recommendations[name]
        lines.extend([f"[{name}]", f"Filtering: {row.filter_method}, rounds={row.filter_rounds}",
                      f"Offline eligible/evaluated: {row.evaluation_eligible_users}/{row.evaluation_users}",
                      f"Conditional Recall@10/NDCG@10: {row.conditional_recall_at10:.5f}/{row.conditional_ndcg_at10:.5f}",
                      f"Played overlap: {row.played_games_known}/{int((owned.playtime_forever > 0).sum())} ({row.played_overlap_pct:.1f}%)",
                      f"Positive neighbors: {row.positive_neighbors}; Top20 count: {len(recs)}",
                      f"Real recommendations with support=1: {row.real_recommendations_with_one_neighbor}/{len(recs)}",
                      f"Top20 neighbor shared games mean/median: {row.top20_neighbor_average_shared_games}/{row.top20_neighbor_median_shared_games}",
                      f"Top20 neighbor shared==1 share: {row.top20_neighbor_shared_one_share}; shared>=2 count: {row.top20_neighbor_shared_ge2_count}",
                      "Real-user recommendations:"])
        lines.extend(f"{int(item['rank'])}. {item.game_name} (appid={int(item.appid)}, "
                     f"score={item.recommendation_score:.5f}, support={int(item.neighbor_support_count)}, "
                     f"popularity={int(item.training_popularity)})"
                     for _, item in recs.iterrows())
        lines.append("")
    (output / "summary.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Completed: {output}", flush=True)


if __name__ == "__main__":
    main()
