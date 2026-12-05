"""Human input review packets and one-call run preparation. No provider calls."""
from __future__ import annotations

import copy
import html
import json
import shutil
from datetime import datetime
from pathlib import Path

from .common import ROOT, digest, read_json, utcnow, write_json
from .evaluate import read_csv, write_csv
from .evidence_experiment import raw_span
from .retrieve import verify_frozen_job
from .review_ui import render_editor

CHECKS = ["official_documents_only", "historical_scope_only", "no_memory_completion",
          "model_schema_and_limits_checked", "one_call_per_arm", "approve_prepared_inputs"]
HUMAN_COLUMNS = ["relevance", "raw_checked", "scope_checked", "input_approved", "reviewer", "reviewer_kind", "reviewed_at", "notes"]
PLAN_FILES = ["manifest.json", "corpus_catalog.json", "schema.json", "instructions.md", "comparison.json",
              "selection_review_only.json", "selection_source.review_only.json", "source_snapshots", "jobs"]


def paired_jobs(run: Path, game: int) -> tuple[dict, dict, dict]:
    manifest = read_json(run / "manifest.json")
    if manifest.get("evaluation_scope") != "official_document_facts":
        raise ValueError("Prepare an official_document_facts pair first")
    matches = {arm: [j for j in manifest["jobs"] if j["game_id"] == game and j["condition"] == arm] for arm in ["DIRECT", "RETRIEVED"]}
    if any(len(rows) != 1 for rows in matches.values()):
        raise ValueError("Exactly one DIRECT and one RETRIEVED job are required")
    direct, retrieval = matches["DIRECT"][0], matches["RETRIEVED"][0]
    left, lp = verify_frozen_job(run, direct)
    right, rp = verify_frozen_job(run, retrieval)
    if {k: v for k, v in left.items() if k != "input"} != {k: v for k, v in right.items() if k != "input"}:
        raise ValueError("Model, schema, instructions and generation settings must be identical")
    if {k: v for k, v in lp.items() if k != "paragraphs"} != {k: v for k, v in rp.items() if k != "paragraphs"}:
        raise ValueError("Game and documented scope must be identical")
    return manifest, direct, retrieval


def _stamp(value: str) -> bool:
    try:
        return datetime.fromisoformat(value).tzinfo is not None
    except (ValueError, TypeError):
        return False


def create_input_review(run: Path, output: Path, game: int = 250900) -> dict:
    if output.exists():
        raise ValueError("Review packet already exists; never overwrite human annotations")
    manifest, direct, retrieval = paired_jobs(run, game)
    comparison = next(c for c in read_json(run / "comparison.json") if c["game_id"] == game)
    catalog = read_json(run / "corpus_catalog.json")
    ps = {p["paragraph_id"]: p for p in catalog["paragraphs"] if p["game_id"] == game}
    docs = {d["document_id"]: d for d in catalog["documents"] if d["game_id"] == game}
    if any(d["source_type"] != "official" for d in docs.values()):
        raise ValueError("Review packet contains non-official sources")
    d_ids, r_ids = comparison["direct_paragraph_ids"], comparison["retrieved_paragraph_ids"]
    required = set(d_ids) | set(r_ids)
    ordered = list(dict.fromkeys([p for p in d_ids if p not in r_ids] + d_ids + r_ids + sorted(ps)))
    prior = read_json(ROOT / "config/quality_audit.json")["evidence"]
    output.mkdir(parents=True)
    plan = output / "plan"
    plan.mkdir()
    for name in PLAN_FILES:
        source = run / name
        if source.is_dir():
            shutil.copytree(source, plan / name)
        else:
            shutil.copy2(source, plan / name)
    frozen = {p.relative_to(plan).as_posix(): digest(p.read_bytes()) for p in plan.rglob("*") if p.is_file()}
    rows, cards = [], []
    for number, pid in enumerate(ordered, 1):
        p, label = ps[pid], f"P{number:02d}"
        doc = docs[p["document_id"]]
        original = read_json(plan / "source_snapshots" / doc["document_id"] / "raw.bin")
        original_text = original.get("contents", "")
        normalized = (plan / "source_snapshots" / doc["document_id"] / "normalized.md").read_text(encoding="utf-8")
        start = normalized.index(p["text"])
        assessment = comparison.get("paragraph_assessments", {}).get(pid, {})
        notes = [note for did, anchor, _, _, note in prior if did == p["document_id"] and anchor in p["text"]]
        target_quotes = [t["quote"] for t in comparison["targets"] if t["paragraph_id"] == pid]
        flags = ["기본 게임과 공식 확장은 하나의 게임. 수치 증가·병행·교체·상호작용·예외와 일반화 범위를 구별"]
        if pid in d_ids and pid not in r_ids:
            flags.insert(0, "우선 검수: DIRECT에만 포함되어 검색 누락 비교에 중요")
        if assessment.get("relevance") in {"no", "insufficient"}:
            flags.append("에이전트가 무관/불충분으로 본 문단: 판정 확인 필요")
        if doc["game_version"] == "unknown":
            flags.append("버전 unknown만으로 제외하지 않음. 삭제·대체·베타 불확실성이 있는 규칙만 확인 가능한 최신 근거와 구별")
        if p["text"] and p["text"][0].islower():
            flags.append("문장 중간에서 시작할 수 있음: 인접 문단·전체 원문 확인")
        row = {"review_id": label, "paragraph_id": pid, "text_sha256": digest(p["text"]),
               "selected_DIRECT": pid in d_ids, "selected_RETRIEVED": pid in r_ids,
               "review_required": pid in required, "title": doc["title"], "source_url": doc["url"],
               "published_at": doc["published_at"], "collected_at": doc["collected_at"],
               "document_version": doc["game_version"], "normalized_line_start": normalized[:start].count("\n") + 1,
               "normalized_line_end": normalized[:start + len(p["text"])].count("\n") + 1,
               "raw_span": json.dumps(raw_span(original_text, p["text"])),
               "agent_relevance": assessment.get("relevance", "selected_evidence_draft" if target_quotes else "not_reviewed"),
               "agent_notes": "\n".join([assessment.get("notes", "")] + notes).strip(),
               "human_attention": "\n".join(flags), "text": p["text"],
               **{field: "pending" if field in {"relevance", "raw_checked", "scope_checked", "input_approved"} else "" for field in HUMAN_COLUMNS}}
        rows.append(row)
        cards.append({**row, "target_quotes": target_quotes})
    write_csv(output / "paragraph_review.csv", rows, list(rows[0]))
    write_json(output / "review_rows.original.json", rows)
    write_json(output / "execution_confirmation.json", {"reviewer_kind": "", "reviewer": "", "reviewed_at": "", **{c: False for c in CHECKS}, "notes": ""})
    targets = [{"target_id": t["target_id"], "paragraph_id": t["paragraph_id"], "source_quote": t["quote"],
                "DIRECT_contains": t["selected_DIRECT"], "RETRIEVAL_contains": t["selected_RETRIEVED"],
                "human_target_valid": "pending", "reviewer": "", "reviewer_kind": "", "notes": ""} for t in comparison["targets"]]
    write_csv(output / "target_review.csv", targets, list(targets[0]))
    from .schema import FIELDS
    from .evaluate import GOLD_COLUMNS
    write_csv(output / "gold_review.csv", [{"gold_id": f"{game}-{f}-EDIT_SCOPE", "game_id": game, "field": f, "eligible": "pending", "source_access": "available", "raw_support": "unknown", "normalized_support": "unknown", "answerable_DIRECT": "unknown", "answerable_RETRIEVED": "unknown"} for f in FIELDS], GOLD_COLUMNS)
    write_json(output / "review_manifest.json", {"created_at": utcnow(), "game_id": game, "source_run": str(run.resolve()),
               "scope": "official_document_facts", "plan_files": frozen,
               "rows_sha256": digest((output / "review_rows.original.json").read_bytes()),
               "required_paragraph_ids": sorted(required), "direct_job_id": direct["job_id"], "retrieval_job_id": retrieval["job_id"],
               "model": manifest["config"]["model"], "max_output_tokens": direct["max_output_tokens"]})
    _render(output, cards, docs, direct, retrieval)
    return {"packet": str(output), "review_required": len(required), "candidate_paragraphs": len(rows),
            "DIRECT_paragraphs": len(d_ids), "RETRIEVAL_paragraphs": len(r_ids), "api_calls_performed": 0}


def _render(output: Path, cards: list[dict], docs: dict, direct: dict, retrieval: dict,
            reassessment: dict | None = None) -> None:
    esc = lambda x: html.escape(str(x))
    request, _ = verify_frozen_job(output / "plan", direct)
    style = "body{font:16px/1.6 system-ui,sans-serif;max-width:1400px;margin:30px auto;padding:0 20px;color:#182234}table{border-collapse:collapse;width:100%}td,th{border:1px solid #cad2df;padding:8px;text-align:left}section{border:1px solid #cad2df;margin:22px 0;padding:20px;border-radius:10px}.cols{display:grid;grid-template-columns:1fr 2fr;gap:24px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f5f8;padding:12px}mark{background:#fff0a0}.pending{color:#a24700}small{color:#526175}@media(max-width:800px){.cols{display:block}}"
    style += ".review-controls{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:14px}.review-controls label,#execution-fields label{display:block;margin:10px 0}input[type=text],select,textarea{box-sizing:border-box;max-width:100%;padding:8px;font:inherit}textarea{display:block;width:100%}input[type=checkbox]{width:20px;height:20px;vertical-align:middle}button{padding:10px 14px;font:inherit;cursor:pointer;margin:6px 8px 6px 0}.review-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px}.review-state{font-weight:600}.review-error{color:#a00020}progress{width:100%;height:20px}[data-review-editor]{border-top:2px solid #cad2df;margin-top:20px;padding-top:12px}"
    editor_tools, editor_footer = render_editor(output, CHECKS)
    parts = ["<!doctype html><html lang='ko'><meta charset='utf-8'><title>Isaac 공식 문서 입력 검수</title>", f"<style>{style}</style><body>",
             "<h1>Isaac · DIRECT / RETRIEVAL 입력 검수</h1><p>실제 LLM 미실행. 내부 파일명 RETRIEVED = 표시명 RETRIEVAL. 에이전트 의견은 정답이 아닙니다.</p>",
             f"<p>DIRECT {direct['paragraphs']}문단 · RETRIEVAL {retrieval['paragraphs']}문단 · 각 출력 상한 {direct['max_output_tokens']}토큰</p>",
             f"<p>동결 요청: 모델 {esc(request['model'])} · reasoning {esc(request.get('reasoning', {}))}. 실행 시 .env를 바꿔도 이 요청은 바뀌지 않습니다.</p>",
             "<p><a href='paragraph_review.csv'>편집할 문단 검수 CSV</a> · <a href='execution_confirmation.json'>실행 조건 확인 JSON</a> · <a href='gold_review.csv'>별도 사람 정답 CSV</a> · <a href='#sources'>전체 원본 문서</a></p>",
             f"<p>필수 {sum(c['review_required'] for c in cards)}문단의 검수 UI에서 직접 판단을 기록하고 CSV·JSON을 내려받으세요. 입력에 무관한 문단도 검색 오탐 비교를 위해 승인할 수 있습니다. 본문을 수정하거나 모르는 버전을 확정하지 마세요. 입력을 승인할 수 없는 문단은 no로 둡니다. 나머지 후보는 보존되며 전체 검색 재현율 평가용입니다.</p>",
             "<table><tr><th>문단</th><th>DIRECT</th><th>RETRIEVAL</th><th>기존 에이전트 판정</th><th>사람 검수</th></tr>"]
    if reassessment:
        banner = "<section id='updated-policy'><h2>변경된 검수 기준 · 에이전트 재검토 초안</h2><p>기본 게임과 공식 DLC는 하나의 게임입니다. 정확한 DLC·버전 확인은 필수 조건이 아닙니다. 아래 재검토는 기존 자동 주의사항의 과도한 버전 제한보다 우선하며, 사람 정답이 아닙니다. 동결 입력과 사람 검수 파일은 변경하지 않았습니다.</p>"
        banner += "".join(f"<p>{esc(value)}</p>" for value in reassessment["policy"].values())
        banner += "<p><a href='agent_reassessment.md'>문단별 재검토 전체</a> · <a href='agent_reassessment.csv'>검토 의견 CSV</a> · <a href='agent_reassessment.json'>원문 해시로 연결한 검토 의견</a></p></section>"
        parts.insert(-1, banner)
    parts.insert(-1, editor_tools)
    for c in cards:
        updated = (reassessment or {}).get("paragraphs", {}).get(c["paragraph_id"])
        opinion = c["agent_relevance"] + (" → " + updated["relevance"] if updated else "")
        status_attr = f" data-review-status='{c['review_id']}'" if c['review_required'] else ""
        parts.append(f"<tr><td><a href='#{c['review_id']}'>{c['review_id']}</a> {esc(c['title'])}</td><td>{'포함' if c['selected_DIRECT'] else '—'}</td><td>{'포함' if c['selected_RETRIEVED'] else '—'}</td><td>{esc(opinion)}</td><td{status_attr}>{'검수 미완료' if c['review_required'] else '후보·입력 대상 아님'}</td></tr>")
    parts.append("</table>")
    md = ["# Isaac 입력 검수 인덱스", "", "원문과 에이전트 의견 및 브라우저 검수 UI: [review.html](review.html). 현재 검수 상태는 HTML에서 CSV를 불러와 확인하세요.", ""]
    for c in cards:
        text = esc(c["text"])
        for quote in sorted(c["target_quotes"], key=len, reverse=True):
            text = text.replace(esc(quote), "<mark>" + esc(quote) + "</mark>", 1)
        pid = c["paragraph_id"]
        updated = (reassessment or {}).get("paragraphs", {}).get(pid)
        updated_html = ""
        if updated:
            labels = {"relevance": "특징 추출과의 관련성", "facts": "원문으로 확인할 핵심 사실", "evidence_level": "개별 사례와 일반화 수준", "structural_support": "게임 구조를 지지하는 범위", "revision": "기존 판정의 수정", "human_checks": "사람의 추가 확인"}
            updated_html = "<h3>변경 기준으로 재검토 · agent 초안</h3>" + "".join(f"<h4>{label}</h4><p>{esc(updated[key])}</p>" for key, label in labels.items())
        parts += [f"<section id='{c['review_id']}'><h2>{c['review_id']} · {'필수 검수' if c['review_required'] else '추가 후보'}</h2>",
                  f"<p><code>{esc(pid)}</code><br><a href='{esc(c['source_url'])}'>{esc(c['title'])}</a><br>게시 {esc(c['published_at'])} · 수집 {esc(c['collected_at'])} · 판본 {esc(c['document_version'])} · 정규화 {c['normalized_line_start']}–{c['normalized_line_end']}행</p>",
                  f"<p><small>원본 $.contents 문자 위치(구간 끝 제외): {esc(c['raw_span'])}. unmapped이면 아래 전체 원본에서 확인합니다.</small></p>",
                  f"<p><a href='#source-{pid.split(':')[0]}'>실제 원본 $.contents와 인접 문맥</a></p><div class='cols'><div><h3>기존 에이전트 의견 (보존)</h3><pre>{esc(c['agent_relevance'])}\n{esc(c['agent_notes'])}</pre>{updated_html}<details><summary>기존 자동 생성 주의사항 · 변경된 기준은 위 재검토 참조</summary><pre>{esc(c['human_attention'])}</pre></details></div><div><h3>모델에 들어가는 실제 정규화 문단 · 변경 없음</h3><pre>{text}</pre></div></div>"]
        if c['review_required']:
            parts.append(f"<div data-review-editor='{c['review_id']}'></div>")
        parts.append("</section>")
        md += [f"- [{c['review_id']}](review.html#{c['review_id']}) · `{pid}` · DIRECT={c['selected_DIRECT']}, RETRIEVAL={c['selected_RETRIEVED']} · 에이전트={c['agent_relevance']}"]
    parts.append("<h2 id='sources'>전체 원문 · 원본 JSON의 contents 필드</h2>")
    for did, d in docs.items():
        raw = read_json(output / "plan/source_snapshots" / did / "raw.bin")
        parts.append(f"<section id='source-{did}'><h3>{esc(d['title'])}</h3><p><a href='plan/source_snapshots/{did}/raw.bin'>보존한 원본 JSON</a> · <a href='plan/source_snapshots/{did}/normalized.md'>정규화 전체 문서</a></p><details><summary>원본 contents 펼치기 (HTML/BBCode를 실행하지 않고 표시)</summary><pre>{esc(raw.get('contents', ''))}</pre></details></section>")
    parts += [editor_footer, "</body></html>"]
    (output / "review.html").write_text("\n".join(parts), encoding="utf-8")
    (output / "review_index.md").write_text("\n".join(md), encoding="utf-8")


def refresh_review_notes(packet: Path, annotation_path: Path) -> dict:
    """Update derived review reports only; never change frozen inputs or human answers."""
    meta = read_json(packet / "review_manifest.json")
    for name, sha in meta["plan_files"].items():
        if digest((packet / "plan" / name).read_bytes()) != sha:
            raise ValueError("Frozen review input changed")
    if digest((packet / "review_rows.original.json").read_bytes()) != meta["rows_sha256"]:
        raise ValueError("Original review rows changed")
    protected = {name: digest((packet / name).read_bytes()) for name in ["paragraph_review.csv", "execution_confirmation.json", "review_rows.original.json", "target_review.csv", "gold_review.csv"]}
    notes = read_json(annotation_path)
    if notes.get("reviewer_kind") != "agent":
        raise ValueError("Reassessment must remain agent review, not human gold")
    rows = read_json(packet / "review_rows.original.json")
    by_id = {r["paragraph_id"]: r for r in rows}
    for pid, note in notes["paragraphs"].items():
        if pid not in by_id or note["review_id"] != by_id[pid]["review_id"]:
            raise ValueError("Reassessment does not match this packet's paragraphs")
        note["source_text_sha256"] = by_id[pid]["text_sha256"]
    write_json(packet / "agent_reassessment.json", notes)
    review_rows = [{"paragraph_id": pid, "reviewer_kind": "agent", **note} for pid, note in notes["paragraphs"].items()]
    write_csv(packet / "agent_reassessment.csv", review_rows, list(review_rows[0]))
    lines = ["# Isaac 검토 의견 재평가", "", "에이전트 초안이며 사람 정답이 아닙니다. 동결 입력·사람 검수 파일은 유지했습니다.", ""]
    lines.extend(notes["policy"].values())
    for r in review_rows:
        lines += ["", f"## {r['review_id']} · {r['relevance']}", f"`{r['paragraph_id']}`", "", f"- 핵심 사실: {r['facts']}", f"- 근거 수준: {r['evidence_level']}", f"- 구조 지지: {r['structural_support']}", f"- 수정: {r['revision']}", f"- 사람 확인: {r['human_checks']}"]
    (packet / "agent_reassessment.md").write_text("\n".join(lines), encoding="utf-8")
    catalog = read_json(packet / "plan/corpus_catalog.json")
    comparison = next(c for c in read_json(packet / "plan/comparison.json") if c["game_id"] == meta["game_id"])
    manifest, direct, retrieval = paired_jobs(packet / "plan", meta["game_id"])
    cards = [{**r, "target_quotes": [t["quote"] for t in comparison["targets"] if t["paragraph_id"] == r["paragraph_id"]]} for r in rows]
    _render(packet, cards, {d["document_id"]: d for d in catalog["documents"]}, direct, retrieval, notes)
    if any(digest((packet / name).read_bytes()) != sha for name, sha in protected.items()):
        raise ValueError("Protected human review file changed")
    return {"packet": str(packet), "agent_reassessments": len(review_rows), "human_files_unchanged": True, "frozen_inputs_unchanged": True, "api_calls_performed": 0}


def finalize_input_review(packet: Path, output: Path) -> dict:
    """Validate completed human inputs and freeze two separate one-call runs."""
    if output.exists():
        raise ValueError("Approved pair already exists; use a new path")
    meta = read_json(packet / "review_manifest.json")
    plan = packet / "plan"
    for name, expected in meta["plan_files"].items():
        if digest((plan / name).read_bytes()) != expected:
            raise ValueError("Frozen review plan changed; create a new review packet")
    if digest((packet / "review_rows.original.json").read_bytes()) != meta["rows_sha256"]:
        raise ValueError("Original review rows changed")
    originals = {r["paragraph_id"]: r for r in read_json(packet / "review_rows.original.json")}
    rows = read_csv(packet / "paragraph_review.csv")
    by_id = {r["paragraph_id"]: r for r in rows}
    if len(by_id) != len(rows) or set(by_id) != set(originals):
        raise ValueError("Review CSV must retain exactly the original paragraph IDs")
    pending = []
    for pid, row in by_id.items():
        source = originals[pid]
        if digest(row["text"]) != source["text_sha256"] or row["text_sha256"] != source["text_sha256"] or row["source_url"] != source["source_url"]:
            raise ValueError("Read-only paragraph text/hash/source changed; recreate the review")
        if pid not in meta["required_paragraph_ids"]:
            continue
        valid = (row.get("reviewer_kind") == "human" and bool(row.get("reviewer", "").strip()) and _stamp(row.get("reviewed_at"))
                 and row.get("relevance") in {"yes", "no", "partial"}
                 and all(row.get(f) == "yes" for f in ["raw_checked", "scope_checked", "input_approved"]))
        if not valid:
            pending.append(source["review_id"])
    if pending:
        raise ValueError("Human paragraph review incomplete or input rejected: " + ", ".join(pending))
    confirmation = read_json(packet / "execution_confirmation.json")
    if confirmation.get("reviewer_kind") != "human" or not confirmation.get("reviewer", "").strip() or not _stamp(confirmation.get("reviewed_at")) or any(confirmation.get(c) is not True for c in CHECKS):
        raise ValueError("Human execution conditions are not confirmed")
    manifest, direct, retrieval = paired_jobs(plan, meta["game_id"])
    output.mkdir(parents=True)
    receipt = {"created_at": utcnow(), "game_id": meta["game_id"], "scope": "official_document_facts",
               "reviewer": confirmation["reviewer"], "reviewer_kind": "human", "reviewed_at": confirmation["reviewed_at"],
               "confirmation": confirmation,
               "review_hashes": {name: digest((packet / name).read_bytes()) for name in ["paragraph_review.csv", "execution_confirmation.json"]},
               "source_files_sha256": {name: sha for name, sha in meta["plan_files"].items() if name != "manifest.json" and not name.startswith("jobs/")},
               "request_hashes": {j["job_id"]: j["request_sha256"] for j in [direct, retrieval]}}
    for folder, job in [("DIRECT", direct), ("RETRIEVAL", retrieval)]:
        child = output / folder
        child.mkdir()
        for name in PLAN_FILES:
            if name == "manifest.json":
                continue
            source = plan / name
            if source.is_dir():
                shutil.copytree(source, child / name)
            else:
                shutil.copy2(source, child / name)
        # Each child contains exactly its own request; no accidental batch execution.
        for other in [direct, retrieval]:
            if other["job_id"] == job["job_id"]:
                continue
            for suffix in ["input.json", "request.json", "retrieval.json"]:
                (child / "jobs" / f"{other['job_id']}.{suffix}").unlink()
        write_json(child / "human_review_receipt.json", receipt)
        for name in ["paragraph_review.csv", "execution_confirmation.json"]:
            shutil.copy2(packet / name, child / name)
        child_manifest = copy.deepcopy(manifest)
        child_manifest["jobs"] = [job]
        child_manifest["config"]["max_calls"] = 1
        child_manifest["execution_readiness"] = {"real_execution_allowed": True, "holds": [], "scope": "official_document_facts", "review_receipt_sha256": digest((child / "human_review_receipt.json").read_bytes())}
        write_json(child / "manifest.json", child_manifest)
    write_json(output / "pair.json", {"created_at": utcnow(), "game_id": meta["game_id"], "scope": "official_document_facts", "DIRECT": "DIRECT", "RETRIEVAL": "RETRIEVAL", "api_calls_performed": 0})
    return {"approved_pair": str(output), "runs": [str(output / "DIRECT"), str(output / "RETRIEVAL")], "api_calls_performed": 0}


def verify_human_receipt(run: Path, manifest: dict) -> None:
    readiness = manifest.get("execution_readiness", {})
    expected = readiness.get("review_receipt_sha256")
    if not expected:
        return
    path = run / "human_review_receipt.json"
    if digest(path.read_bytes()) != expected:
        raise ValueError("Frozen human review receipt changed")
    receipt = read_json(path)
    for name, sha in receipt.get("source_files_sha256", {}).items():
        if digest((run / name).read_bytes()) != sha:
            raise ValueError("Approved source snapshot or comparison metadata changed")
    for name, sha in receipt["review_hashes"].items():
        if digest((run / name).read_bytes()) != sha:
            raise ValueError("Approved human review inputs changed; prepare a new reviewed pair")
    for job in manifest["jobs"]:
        if receipt["request_hashes"].get(job["job_id"]) != job["request_sha256"]:
            raise ValueError("Approved request hash differs from review receipt")
