from __future__ import annotations

import csv
import json
from collections import Counter
from pathlib import Path

from .common import digest, read_json, read_jsonl, write_json
from .schema import FIELDS

CLAIM_COLUMNS = ["job_id", "claim_id", "record_id", "record_type", "group", "scope", "field", "status", "value", "conditions", "evidence", "quote_integrity", "reviewer", "reviewer_kind", "correct", "evidence_supported", "specificity", "matched_gold_ids", "error_stage", "review_minutes", "notes"]
GOLD_COLUMNS = ["gold_id", "game_id", "field", "group", "scope", "expected_value", "eligible", "reviewer", "reviewer_kind", "source_paragraph_ids", "source_access", "raw_support", "normalized_support", "answerable_A", "answerable_B", "answerable_C", "answerable_DIRECT", "answerable_RETRIEVED", "review_minutes", "notes"]


def write_csv(path: Path, rows: list[dict], columns: list[str]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def read_csv(path: Path | None) -> list[dict]:
    if not path or not path.exists():
        return []
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def claim_id(record: dict, fact: dict) -> str:
    return digest(json.dumps({"record": record["record_id"], "scope": record["scope"], "fact": fact}, ensure_ascii=False, sort_keys=True))[:24]


def diagnose_stage(gold: dict, condition: str) -> str:
    if gold.get("source_access") == "blocked":
        return "collection"
    if gold.get("raw_support") == "no":
        return "source_insufficient"
    if gold.get("raw_support") == "yes" and gold.get("normalized_support") == "no":
        return "normalization"
    if gold.get("normalized_support") == "yes" and gold.get("answerable_" + condition) == "no":
        return "retrieval"
    if gold.get("answerable_" + condition) == "yes":
        return "llm_interpretation_if_output_incorrect_or_missing"
    return "pending_review"


def report(run_dir: Path, mode: str, review_path: Path | None = None, gold_path: Path | None = None) -> dict:
    manifest = read_json(run_dir / "manifest.json")
    catalog = read_json(run_dir / "corpus_catalog.json")
    result_dir = run_dir / ("results_mock" if mode == "mock" else "results_real")
    report_dir = run_dir / ("report_mock" if mode == "mock" else "report_real")
    report_dir.mkdir(exist_ok=True)
    if (review_path and review_path.resolve() == (report_dir / "claim_review_template.csv").resolve()) or (gold_path and gold_path.resolve() == (report_dir / "gold_template.csv").resolve()):
        raise ValueError("Copy human annotation templates to a separate path first; supplied annotations must never be overwritten")
    reviews = read_csv(review_path)
    review_index = {(r["job_id"], r["claim_id"]): r for r in reviews}
    if len(review_index) != len(reviews):
        raise ValueError("Duplicate reviewed claim identifiers")
    gold = read_csv(gold_path)
    paragraph_ids = {p["paragraph_id"] for p in catalog["paragraphs"]}
    valid_gold = [g for g in gold if g.get("eligible") == "yes" and g.get("reviewer_kind") == "human" and g.get("reviewer", "").strip() and g.get("expected_value", "").strip() and g.get("source_paragraph_ids", "").strip() and set(x.strip() for x in g["source_paragraph_ids"].split(";")).issubset(paragraph_ids)]
    gold_ids = {g["gold_id"] for g in valid_gold}
    if len(gold_ids) != len(valid_gold):
        raise ValueError("Duplicate gold IDs")
    claims, metrics, diagnoses = [], [], []
    execution_file = result_dir / "execution.json"
    execution = read_json(execution_file) if execution_file.exists() else {"status": "not_executed", "api_calls_performed": 0}
    for job in manifest["jobs"]:
        path = result_dir / f"{job['job_id']}.json"
        result = read_json(path) if path.exists() else None
        output = (result or {}).get("output")
        schema_valid = (result or {}).get("execution", {}).get("schema_valid", False)
        asserted, judged, supported, specificity, correct_count = 0, 0, [], [], 0
        covered = set()
        for record in (output or {}).get("records", []) if schema_valid else []:
            for fact in record["facts"]:
                cid = claim_id(record, fact)
                issue = [i for i in result["execution"]["issues"] if i.get("record_id") == record["record_id"] and i.get("field") in {None, fact["field"]}]
                row = {"job_id": job["job_id"], "claim_id": cid, "record_id": record["record_id"],
                       "record_type": record["record_type"], "group": record["group"], "scope": record["scope"],
                       "field": fact["field"], "status": fact["status"], "value": fact["value"], "conditions": fact["conditions"],
                       "evidence": json.dumps(fact["evidence"], ensure_ascii=False), "quote_integrity": "fail" if issue else "pass",
                       "correct": "pending", "evidence_supported": "pending", "specificity": "", "reviewer_kind": ""}
                reviewed = review_index.get((job["job_id"], cid))
                if reviewed:
                    for field in CLAIM_COLUMNS[12:]:
                        row[field] = reviewed.get(field, "")
                claims.append(row)
                if fact["status"] != "confirmed":
                    continue
                asserted += 1
                if row.get("reviewer_kind") != "human" or not row.get("reviewer", "").strip():
                    continue
                if row["correct"] not in {"yes", "no"} or row["evidence_supported"] not in {"yes", "no"}:
                    continue
                judged += 1
                correct_count += row["correct"] == "yes"
                supported.append(row["evidence_supported"] == "yes" and not issue)
                if row.get("specificity") in {"0", "1", "2", "3"}:
                    specificity.append(int(row["specificity"]))
                if row["correct"] == "yes" and row["evidence_supported"] == "yes" and not issue:
                    matched = {x.strip() for x in row.get("matched_gold_ids", "").split(";") if x.strip()}
                    eligible_ids = {g["gold_id"] for g in valid_gold if str(g["game_id"]) == str(job["game_id"]) and g["field"] == fact["field"] and g["group"] == record["group"] and g["scope"] == record["scope"]}
                    # Require an exact human gold value; broad matching cannot inflate coverage.
                    exact = {g["gold_id"] for g in valid_gold if g["expected_value"] == fact["value"]}
                    covered |= matched & eligible_ids & exact
        eligible = [g for g in valid_gold if str(g["game_id"]) == str(job["game_id"])]
        answerable = {g["gold_id"] for g in eligible if g.get("answerable_" + job["condition"]) == "yes"}
        for g in eligible:
            if g["gold_id"] not in covered:
                diagnoses.append({"job_id": job["job_id"], "gold_id": g["gold_id"], "stage": diagnose_stage(g, job["condition"])})
        actual = mode == "real" and schema_valid
        complete_review = actual and asserted > 0 and judged == asserted
        usage = (result or {}).get("execution", {}).get("usage") or {}
        prices = manifest["config"]
        cost = None
        if usage and prices["input_price"] is not None and prices["output_price"] is not None:
            cost = (usage.get("input_tokens", 0) * prices["input_price"] + usage.get("output_tokens", 0) * prices["output_price"]) / 1_000_000
        metrics.append({**{k: job[k] for k in ["job_id", "game_id", "condition", "source_completeness", "store_description_extent"]},
                        "execution_status": (result or {}).get("execution", {}).get("status", execution["status"]),
                        "metric_status": "mock_not_scientific" if mode == "mock" else "not_executed_or_invalid" if not actual else "human_review_complete" if complete_review and eligible else "pending_human_review",
                        "confirmed_claims": asserted, "reviewed_confirmed_claims": judged,
                        "accuracy": correct_count / judged if complete_review else None,
                        "evidence_support_rate": sum(supported) / len(supported) if complete_review else None,
                        "specificity_mean_0_to_3": sum(specificity) / len(specificity) if complete_review and len(specificity) == asserted else None,
                        "verified_coverage": len(covered) / len(eligible) if actual and eligible and (asserted == judged) else None,
                        "answerable_recall": len(covered & answerable) / len(answerable) if actual and answerable and asserted == judged else None,
                        "gold_targets": len(eligible), "actual_input_tokens": usage.get("input_tokens"),
                        "actual_output_tokens": usage.get("output_tokens"), "configured_rate_cost_usd": cost})
    # Never overwrite supplied human annotations. Templates are regenerated separately.
    write_csv(report_dir / "claim_review_template.csv", claims, CLAIM_COLUMNS)
    template_gold = [{"gold_id": f"{appid}-{field}-EDIT_SCOPE", "game_id": appid, "field": field, "eligible": "pending", "reviewer_kind": "", "source_access": "unknown", "raw_support": "unknown", "normalized_support": "unknown",
                      **{"answerable_" + condition: "unknown" for condition in ["A", "B", "C", "DIRECT", "RETRIEVED"]}}
                     for appid in sorted({j["game_id"] for j in manifest["jobs"]}) for field in FIELDS]
    write_csv(report_dir / "gold_template.csv", template_gold, GOLD_COLUMNS)
    write_csv(report_dir / "metrics.csv", metrics, list(metrics[0]) if metrics else ["job_id"])
    write_json(report_dir / "metrics.json", metrics)
    write_json(report_dir / "stage_diagnosis.json", diagnoses)
    inventory = [{k: d.get(k) for k in ["document_id", "game_id", "source_type", "title", "url", "collected_at", "published_at", "game_version", "dlc", "mode", "license", "access_basis", "external_llm_allowed", "raw_sha256"]} for d in catalog["documents"]]
    write_csv(report_dir / "source_inventory.csv", inventory, list(inventory[0]) if inventory else ["document_id"])
    write_json(report_dir / "evidence_index.json", {p["paragraph_id"]: p for p in catalog["paragraphs"]})
    counts = Counter((d["game_id"], d["source_type"]) for d in catalog["documents"])
    lines = ["# 파일럿 실행 보고서", "", f"실행 모드: **{mode}**. 상태: **{execution['status']}**.",
             f"실제 API 호출: {execution.get('api_calls_performed', 0)}회.",
             "", "Mock은 배선 검사용이며 정확도·커버리지의 실험 결과가 아닙니다. null은 미측정입니다.",
             "독립적인 사람 정답·검수가 없으면 정확도/근거 지지율을 계산하지 않습니다.",
             "", "| 게임 App ID | 소스 | 확보 문서 수 |", "|---|---|---:|"]
    for (appid, kind), count in sorted(counts.items()):
        lines.append(f"| {appid} | {kind} | {count} |")
    lines += ["", "| 실행 | 자료 상태 | 실행 상태 | 정확도 | 검증 커버리지 | 근거 지지율 | 구체성 |",
              "|---|---|---|---|---|---|---|"]
    for m in metrics:
        lines.append(f"| {m['job_id']} | {m['source_completeness']} | {m['execution_status']} | {m['accuracy']} | {m['verified_coverage']} | {m['evidence_support_rate']} | {m['specificity_mean_0_to_3']} |")
    input_review_note = ("사람 입력 검수 확정 영수증이 있습니다. 추출 사실의 정답 검수는 별도입니다."
                         if manifest.get("execution_readiness", {}).get("review_receipt_sha256") else
                         "직접 선정 초안은 사람 검토 전이며, 문단 포함과 사실 정답을 구분합니다.")
    design_note = ("실험 A=DIRECT, 실험 B=RETRIEVED는 같은 문서 묶음을 사용합니다. 기존 데이터 소스 A/B/C와 별개입니다. " + input_review_note
                   if manifest.get("experiment_type") == "evidence_delivery" else
                   "B의 문서를 C에 그대로 유지합니다. 위키가 빠진 B/C는 완전한 조건 비교가 아닙니다.")
    lines += ["", design_note,
              "A가 short_only_fallback이면 상점 상세 설명 조건과 구분해야 합니다.",
              "출처의 수집 시점은 게임 버전이나 원본 CSV 수집 시점이 아닙니다.",
              "", "검수 파일: source_inventory.csv, evidence_index.json, claim_review_template.csv, gold_template.csv.",
              "사람 검수 시간은 검수자가 review_minutes에 입력한 실제 시간만 집계합니다. 현재 미입력 시간은 unknown입니다.",
              "이 결과로 추천 정확도 개선 또는 전체 게임의 조합 자유도를 주장할 수 없습니다."]
    if mode == "real":
        for job in manifest["jobs"]:
            path = result_dir / f"{job['job_id']}.json"
            if not path.exists():
                continue
            item = read_json(path)
            if not item.get("execution", {}).get("schema_valid"):
                continue
            lines += ["", "## " + job["job_id"] + " — 모델 주장, 검수 전"]
            for record in item["output"]["records"]:
                lines += ["", f"- {record['record_type']} / {record['group']} / {record['scope']}"]
                for fact in record["facts"]:
                    lines.append(f"  - {fact['field']}: {fact['status']} / {fact['value']} / 조건: {fact['conditions']}")
                    for evidence in fact["evidence"]:
                        lines.append(f"    - {evidence['paragraph_id']}: {evidence['quote']}")
            if item["output"]["hypotheses"]:
                lines += ["", "추론(시스템 사실과 분리):", json.dumps(item["output"]["hypotheses"], ensure_ascii=False)]
    (report_dir / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    summary = {"mode": mode, "report_dir": str(report_dir), "metric_rows": len(metrics),
               "human_verified_gold_targets": len(valid_gold), "human_reviewed_claims": sum(m["reviewed_confirmed_claims"] for m in metrics),
               "human_review_minutes": sum(float(r["review_minutes"]) for r in reviews + gold if r.get("reviewer_kind") == "human" and r.get("review_minutes", "").strip()) if reviews or gold else None}
    write_json(report_dir / "summary.json", summary)
    return summary
