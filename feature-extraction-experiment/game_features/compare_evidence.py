"""Offline comparison of separate one-call evidence runs, including incomplete runs."""
from __future__ import annotations

import json
from collections import Counter
from pathlib import Path

from .common import digest, read_json, utcnow, write_json
from .evaluate import claim_id, read_csv, report, write_csv
from .retrieve import verify_frozen_job


def _job(run: Path, arm: str) -> tuple[dict, dict, dict, dict]:
    m = read_json(run / "manifest.json")
    from .input_review import verify_human_receipt
    verify_human_receipt(run, m)
    jobs = [j for j in m["jobs"] if j["condition"] == arm]
    if len(jobs) != 1 or m.get("evaluation_scope") != "official_document_facts":
        raise ValueError("Compare one official-document-only job per arm")
    request, payload = verify_frozen_job(run, jobs[0])
    return m, jobs[0], request, payload


def compare_evidence(direct_run: Path, retrieval_run: Path, output: Path,
                     direct_reviews: Path | None = None, retrieval_reviews: Path | None = None,
                     gold: Path | None = None) -> dict:
    if output.exists():
        raise ValueError("Comparison output exists; use a new path to preserve annotations")
    lm, lj, lq, lp = _job(direct_run, "DIRECT")
    rm, rj, rq, rp = _job(retrieval_run, "RETRIEVED")
    if {k: v for k, v in lq.items() if k != "input"} != {k: v for k, v in rq.items() if k != "input"}:
        raise ValueError("Cannot compare different models, schemas, instructions or generation settings")
    if {k: v for k, v in lp.items() if k != "paragraphs"} != {k: v for k, v in rp.items() if k != "paragraphs"}:
        raise ValueError("Cannot compare different games or scopes")
    lc = next(c for c in read_json(direct_run / "comparison.json") if c["game_id"] == lj["game_id"])
    rc = next(c for c in read_json(retrieval_run / "comparison.json") if c["game_id"] == rj["game_id"])
    if lc["bundle_sha256"] != rc["bundle_sha256"]:
        raise ValueError("Cannot compare different document bundles")
    expected = [set(lc["direct_paragraph_ids"]), set(rc["retrieved_paragraph_ids"])]
    for payload, wanted in zip([lp, rp], expected):
        if {p["paragraph_id"] for p in payload["paragraphs"]} != wanted:
            raise ValueError("Frozen paragraph selection differs from comparison record")
    output.mkdir(parents=True)
    facts, unanswered, summaries, target_diagnoses = [], [], [], []
    for name, run, manifest, job, reviews in [("DIRECT", direct_run, lm, lj, direct_reviews), ("RETRIEVAL", retrieval_run, rm, rj, retrieval_reviews)]:
        report(run, "real", reviews, gold)
        metric = next(m for m in read_json(run / "report_real/metrics.json") if m["job_id"] == job["job_id"])
        item_path = run / "results_real" / f"{job['job_id']}.json"
        item = read_json(item_path) if item_path.exists() else {}
        execution = item.get("execution", {})
        valid = execution.get("schema_valid") is True
        status = execution.get("status", "not_executed")
        result = item.get("output") or {}
        human = {(r["job_id"], r["claim_id"]): r for r in read_csv(reviews)}
        counter = Counter()
        if valid:
            for record in result.get("records", []):
                for fact in record["facts"]:
                    counter[fact["status"]] += 1
                    cid = claim_id(record, fact)
                    row = human.get((job["job_id"], cid), {})
                    reviewed = row.get("reviewer_kind") == "human" and bool(row.get("reviewer", "").strip())
                    relevant_issues = [i for i in execution.get("issues", []) if i.get("record_id") == record["record_id"] and i.get("field") in {None, fact["field"]}]
                    facts.append({"arm": name, "job_id": job["job_id"], "claim_id": cid, "record_id": record["record_id"],
                                  "group": record["group"], "scope": record["scope"], "field": fact["field"], "status": fact["status"],
                                  "value": fact["value"], "conditions": fact["conditions"], "reason": fact["reason"],
                                  "evidence": json.dumps(fact["evidence"], ensure_ascii=False),
                                  "quote_integrity": "fail" if relevant_issues else "pass",
                                  "human_correct": row.get("correct", "pending") if reviewed else "pending",
                                  "human_evidence_supported": row.get("evidence_supported", "pending") if reviewed else "pending",
                                  "issues": json.dumps(relevant_issues, ensure_ascii=False)})
            for field in result.get("unanswered", []):
                unanswered.append({"arm": name, **field, "note": "unanswered entry; separate from a record-level unknown"})
        summaries.append({"arm": name, "execution_status": status, "usable_output": valid,
                          "response_status": execution.get("response_status"), "incomplete_reason": execution.get("incomplete_reason"),
                          "actual_model": execution.get("model"),
                          "status_counts": {s: counter[s] for s in ["confirmed", "unknown", "conflict", "not_applicable"]} if valid else None,
                          "unanswered_fields": len(result.get("unanswered", [])) if valid else None,
                          "extraction_metrics": metric})
        target_diagnoses.extend(read_json(run / "report_real/stage_diagnosis.json"))
    actual_models = {s["actual_model"] for s in summaries if s["actual_model"]}
    conditions_match = len(actual_models) == 1 if all(s["usable_output"] and s["actual_model"] for s in summaries) else None
    # Retrieval relevance is evaluated from human paragraph annotations, separately from claims.
    review_rows = read_csv(retrieval_run / "paragraph_review.csv")
    selected_ids = {p["paragraph_id"] for p in rp["paragraphs"]}
    judged = [r for r in review_rows if r["paragraph_id"] in selected_ids and r.get("reviewer_kind") == "human"
              and r.get("reviewer", "").strip() and r.get("relevance") in {"yes", "no", "partial"}]
    labels = Counter(r["relevance"] for r in judged)
    retrieval_metrics = {"selected_paragraphs": len(selected_ids), "human_reviewed_selected": len(judged),
                         "relevant": labels["yes"] if len(judged) == len(selected_ids) else None,
                         "partially_relevant": labels["partial"] if len(judged) == len(selected_ids) else None,
                         "irrelevant": labels["no"] if len(judged) == len(selected_ids) else None,
                         "strict_relevant_fraction": labels["yes"] / len(selected_ids) if selected_ids and len(judged) == len(selected_ids) else None,
                         "global_recall": None,
                         "agent_reference_spans_selected": sum(t["selected_RETRIEVED"] for t in lc["targets"]),
                         "agent_reference_spans_total": len(lc["targets"]),
                         "note": "Partial relevance is reported separately. Agent target coverage is not independent human recall or extraction accuracy."}
    result = {"created_at": utcnow(), "api_calls_performed_by_report": 0, "scope": "official_document_facts",
              "requested_model": lq["model"], "output_cap": lq["max_output_tokens"], "request_settings_match": True,
              "actual_models_match": conditions_match, "arms": summaries, "retrieval_metrics": retrieval_metrics,
              "facts": facts, "unanswered": unanswered, "misses_or_errors": target_diagnoses,
              "semantic_comparison": "Human-reviewed gold links required; record IDs or similar prose alone are not semantic matches."}
    write_json(output / "comparison.json", result)
    write_csv(output / "facts.csv", facts, list(facts[0]) if facts else ["arm", "status", "field", "value", "human_evidence_supported"])
    write_csv(output / "unanswered.csv", unanswered, list(unanswered[0]) if unanswered else ["arm", "field", "reason"])
    lines = ["# Isaac · DIRECT / RETRIEVAL 결과 비교", "", "공식 문서에 명시된 사실만 평가합니다. 보고서 생성은 API를 호출하지 않습니다.",
             "RETRIEVAL은 내부 파일명 RETRIEVED에 해당합니다. 문서 밖의 게임 시스템·재미·추천 성능을 평가하지 않습니다.",
             "", f"요청 모델: {lq['model']} · 출력 상한: {lq['max_output_tokens']} · 요청 조건 일치: True · 실제 응답 모델 일치: {conditions_match}",
             "", "| 조건 | 실행 | confirmed | unknown | conflict | not_applicable | unanswered | 정확도 | 의미상 근거 지지율 |",
             "|---|---|---:|---:|---:|---:|---:|---|---|"]
    for s in summaries:
        counts, m = s["status_counts"] or {}, s["extraction_metrics"]
        show = lambda k: counts.get(k, "미실행/무효")
        lines.append(f"| {s['arm']} | {s['execution_status']} | {show('confirmed')} | {show('unknown')} | {show('conflict')} | {show('not_applicable')} | {s['unanswered_fields']} | {m['accuracy']} | {m['evidence_support_rate']} |")
    lines += ["", "## 검색 평가 (추출 정확도와 별도)", "", "```json", json.dumps(retrieval_metrics, ensure_ascii=False, indent=2), "```",
              "", "## 모델의 사실 주장·unknown·근거", "", "인용 문자열 일치는 의미상 지지를 보장하지 않습니다. 사람 검수 전 pending은 지지된 사실로 계산하지 않습니다."]
    if not facts:
        lines += ["", "실제 모델 출력이 아직 없습니다. 추출 사실·unknown 판정·오류를 만들어 채우지 않았습니다."]
    for fact in facts:
        lines += ["", f"### {fact['arm']} · {fact['field']} · {fact['status']}",
                  f"- 적용 범위: {fact['scope']} / {fact['group']}", f"- 값: {fact['value']}", f"- 조건: {fact['conditions']}",
                  f"- 이유: {fact['reason']}", f"- 인용 일치: {fact['quote_integrity']}; 사람의 정확성/의미 지지 판정: {fact['human_correct']} / {fact['human_evidence_supported']}",
                  f"- 근거: {fact['evidence']}"]
    lines += ["", "## 미응답 필드", "", json.dumps(unanswered, ensure_ascii=False, indent=2),
              "", "## 누락·오류 단계", "", json.dumps(target_diagnoses, ensure_ascii=False, indent=2),
              "", "사람 gold가 없으면 누락·정확도는 미측정입니다. source_insufficient / normalization / retrieval / llm_interpretation을 구분합니다. 두 결과 중 하나가 미실행·무효이면 완성된 비교로 해석하지 않습니다."]
    (output / "report.md").write_text("\n".join(lines), encoding="utf-8")
    return {"output": str(output), "arms_executed": sum(s["usable_output"] for s in summaries), "facts": len(facts), "api_calls_performed": 0}
