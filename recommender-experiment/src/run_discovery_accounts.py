"""Run the existing discovery recommendation policies for named Steam accounts."""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import sparse

import run_discovery_filter as discovery
import run_experiment_v2 as v2
import run_filter_experiment as filters
import run_real_user as real


ROOT = Path(__file__).resolve().parents[1]
KST = timezone(timedelta(hours=9))


def arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--account", action="append", required=True,
                        help="nickname,SteamID64; repeat once per account")
    parser.add_argument("--output", type=Path, default=ROOT / "results_multi_user_discovery" /
                        datetime.now(KST).strftime("%Y%m%d_%H%M%S_KST"))
    return parser.parse_args()


def parse_accounts(values: list[str]) -> list[tuple[str, str]]:
    accounts = []
    for value in values:
        nickname, separator, steam_id = value.strip().rpartition(",")
        nickname, steam_id = nickname.strip(), steam_id.strip()
        if not separator or not re.fullmatch(r"[A-Za-z0-9_.-]+", nickname) or nickname in (".", ".."):
            raise ValueError("Each account must be nickname,SteamID64 with a safe nickname")
        if not steam_id.isdecimal() or len(steam_id) != 17:
            raise ValueError(f"Invalid SteamID64 for {nickname}")
        accounts.append((nickname, steam_id))
    if len({name.casefold() for name, _ in accounts}) != len(accounts):
        raise ValueError("Nicknames must be unique")
    if len({steam_id for _, steam_id in accounts}) != len(accounts):
        raise ValueError("SteamID64 values must be unique")
    return accounts


def save_json(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> None:
    args = arguments()
    accounts = parse_accounts(args.account)
    api_key = real.environment("STEAM_API_KEY")
    if not api_key:
        raise ValueError("STEAM_API_KEY is missing from environment or workspace .env")
    # A fresh directory prevents replacement of any earlier personal result.
    args.output.mkdir(parents=True, exist_ok=False)
    fetched_at = datetime.now(KST).isoformat(timespec="seconds")
    snapshots: dict[str, dict] = {}
    account_rows = []
    for nickname, steam_id in accounts:
        folder = args.output / nickname
        folder.mkdir()
        metadata = {"nickname": nickname, "steam_id": steam_id, "fetched_at_kst": fetched_at,
                    "owned_source": "Steam GetOwnedGames API", "owned_status": "available",
                    "owned_error": None}
        try:
            owned = real.load_owned_steam(steam_id, api_key)
        except (ValueError, RuntimeError) as exc:
            # No shared cached snapshot: it could belong to another account.
            owned = None
            metadata.update(owned_status="unavailable", owned_error=str(exc))
        wishlist = discovery.fetch_wishlist(steam_id, api_key)
        save_json(folder / "wishlist.json", wishlist)
        save_json(folder / "account.json", metadata)
        if owned is not None:
            owned.to_csv(folder / "owned_snapshot.csv", index=False, encoding="utf-8-sig")
        row = {**metadata, "owned_games": len(owned) if owned is not None else None,
               "played_games": int((owned.playtime_forever > 0).sum()) if owned is not None else None,
               "wishlist_status": wishlist["status"], "wishlist_games": wishlist["count"],
               "wishlist_filtering_available": wishlist["available"]}
        account_rows.append(row)
        snapshots[nickname] = {"owned": owned, "wishlist": wishlist, "folder": folder}
        print(f"[{nickname}] owned={row['owned_games']}, played={row['played_games']}, "
              f"wishlist={wishlist['count']} ({wishlist['status']}), owned status={metadata['owned_status']}",
              flush=True)
    pd.DataFrame(account_rows).to_csv(args.output / "accounts.csv", index=False, encoding="utf-8-sig")

    result_rows = []
    if any(snapshot["owned"] is not None for snapshot in snapshots.values()):
        print("Loading positive game reviews once and sharing each policy matrix across accounts...", flush=True)
        positive, applications, _ = v2.load_positive(
            ROOT.parent / "experiment/data/reviews.csv", ROOT.parent / "experiment/data/applications.csv")
        positive = positive.dropna(subset=["review_timestamp"])
        names = (applications.drop_duplicates("appid").set_index("appid")["name"]
                 .fillna("<unnamed>").astype(str).to_dict())
        for policy, method, user_min, game_min in filters.POLICIES:
            selected, _ = filters.apply_policy(positive, method, user_min, game_min)
            user_ids = np.sort(selected.author_steamid.unique())
            app_ids = np.sort(selected.appid.unique())
            user_map = pd.Series(np.arange(len(user_ids), dtype=np.int32), index=user_ids)
            app_map = pd.Series(np.arange(len(app_ids), dtype=np.int32), index=app_ids)
            train = sparse.csr_matrix(
                (np.ones(len(selected), dtype=np.float32),
                 (selected.author_steamid.map(user_map).to_numpy(np.int32),
                  selected.appid.map(app_map).to_numpy(np.int32))),
                shape=(len(user_ids), len(app_ids)))
            catalog = set(map(int, app_ids))
            for nickname, snapshot in snapshots.items():
                owned = snapshot["owned"]
                if owned is None:
                    continue
                wishlist = snapshot["wishlist"]
                owned_ids = set(map(int, owned.appid))
                played_ids = set(map(int, owned.loc[owned.playtime_forever > 0, "appid"]))
                wishlist_ids = {int(item["appid"]) for item in wishlist["items"]} if wishlist["available"] else set()
                profile = played_ids & catalog
                profile_indices = np.asarray(sorted(int(app_map[appid]) for appid in profile), dtype=np.int32)
                raw, neighbor_count = discovery.rank_raw_candidates(train, app_ids, user_ids, profile_indices, names)
                final, removed_owned, removed_wishlist = discovery.filter_candidates(raw, owned_ids, wishlist_ids)
                owned_only, _, _ = discovery.filter_candidates(raw, owned_ids, set())
                if set(map(int, final.appid)) & (owned_ids | wishlist_ids):
                    raise RuntimeError(f"Exclusion check failed for {nickname}/{policy}")
                if len(final) != min(20, len(raw) - len(removed_owned) - len(removed_wishlist)):
                    raise RuntimeError(f"Candidate count check failed for {nickname}/{policy}")
                folder = snapshot["folder"] / policy
                folder.mkdir()
                for filename, frame in (("raw_candidates.csv", raw), ("recommendations.csv", final),
                                        ("filtered_owned_games.csv", removed_owned),
                                        ("filtered_wishlist_games.csv", removed_wishlist)):
                    frame.to_csv(folder / filename, index=False, encoding="utf-8-sig")
                row = {"nickname": nickname, "policy": policy, "training_catalog_games": len(catalog),
                       "owned_games_known": len(owned_ids & catalog), "played_games_known": len(profile),
                       "played_overlap_pct": 100 * len(profile) / len(played_ids) if played_ids else None,
                       "positive_neighbors": neighbor_count, "raw_candidates": len(raw),
                       "removed_owned": len(removed_owned), "removed_wishlist": len(removed_wishlist),
                       "final_recommendations": len(final),
                       "wishlist_filtering_available": wishlist["available"],
                       "owned_only_top20_wishlist_count": len(set(map(int, owned_only.appid)) & wishlist_ids)
                       if wishlist["available"] else None,
                       "owned_only_final_overlap": len(set(map(int, owned_only.appid)) & set(map(int, final.appid))),
                       "final_owned_count": 0,
                       "final_wishlist_count": 0 if wishlist["available"] else None}
                save_json(folder / "metrics.json", row)
                result_rows.append(row)
                print(f"[{nickname}/{policy}] played overlap={len(profile)}/{len(played_ids)}, "
                      f"neighbors={neighbor_count}, recommendations={len(final)}", flush=True)
    metrics = pd.DataFrame(result_rows)
    metrics.to_csv(args.output / "policy_comparison.csv", index=False, encoding="utf-8-sig")
    report = ["# 계정별 Steam 추천 결과", "", f"조회 시각: {fetched_at}", "",
              "User-KNN k=20. 플레이한 카탈로그 게임만 profile에 사용하고 소유·찜 목록 게임을 제외했습니다.",
              "사용자 ≥5를 대표 결과로 표시하며, 나머지 네 정책도 계정별 폴더에 저장했습니다.", ""]
    for account in account_rows:
        nickname = account["nickname"]
        folder = snapshots[nickname]["folder"]
        lines = [f"## {nickname}", "", f"SteamID64: {account['steam_id']}",
                 f"보유 게임 조회: {account['owned_status']}",
                 f"보유: {account['owned_games']}, 플레이: {account['played_games']}, "
                 f"찜 목록: {account['wishlist_games']} ({account['wishlist_status']})", ""]
        if account["owned_status"] != "available":
            lines.extend([f"게임 목록을 조회하지 못해 추천을 실행하지 못했습니다: {account['owned_error']}", ""])
        else:
            own_metrics = metrics[metrics.nickname == nickname]
            lines.extend(["| 정책 | 플레이 게임 겹침 | 겹침 비율 | 유사 이웃 | 소유 제외 | 찜 제외 | 최종 추천 |",
                          "|---|---:|---:|---:|---:|---:|---:|"])
            for item in own_metrics.itertuples(index=False):
                ratio = f"{item.played_overlap_pct:.1f}%" if pd.notna(item.played_overlap_pct) else "해당 없음"
                lines.append(f"| {item.policy} | {item.played_games_known} | {ratio} | {item.positive_neighbors} | "
                             f"{item.removed_owned} | {item.removed_wishlist} | {item.final_recommendations} |")
            lines.extend(["", "### 사용자 ≥5 최종 추천", ""])
            recs = pd.read_csv(folder / "user_ge5/recommendations.csv")
            if recs.empty:
                lines.append("생성된 추천이 없습니다.")
            for item in recs.itertuples(index=False):
                lines.append(f"{item.rank}. {item.game_name} — App ID {item.appid}, "
                             f"점수 {item.recommendation_score:.6f}, 이웃 지지 {item.neighbor_support_count}, "
                             f"학습 인기도 {item.training_popularity}")
            if not account["wishlist_filtering_available"]:
                lines.extend(["", "찜 목록 조회가 불가능해 소유 게임 제외만 적용했습니다."])
            lines.append("")
        (folder / "summary.md").write_text("\n".join(lines), encoding="utf-8")
        report.extend(lines)
    (args.output / "report.md").write_text("\n".join(report) + "\n", encoding="utf-8")
    save_json(args.output / "run_metadata.json", {"fetched_at_kst": fetched_at, "k": 20,
              "policies": [policy[0] for policy in filters.POLICIES],
              "owned_api": "existing run_real_user.load_owned_steam", "wishlist_api": discovery.WISHLIST_ENDPOINT,
              "cross_account_snapshot_fallback": False, "final_exclusion_checks_passed": True})
    print(f"Completed: {args.output}", flush=True)


if __name__ == "__main__":
    main()
