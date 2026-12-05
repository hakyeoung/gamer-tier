"""Compare supplied evidence with unchanged retrieval over an identical document bundle."""
from __future__ import annotations

import json
import html
import re
import shutil
from pathlib import Path

from .common import ROOT, digest, public_settings, read_json, utcnow, write_json
from .corpus import load_corpus
from .evaluate import write_csv
from .retrieve import QUERIES, freeze_job, rank, select
from .schema import OUTPUT_SCHEMA, SCHEMA_VERSION, instructions

TOPICS = ("retention_replacement", "simultaneous_interaction", "ordinary_acquisition", "attack_change")
ARMS = ("DIRECT", "RETRIEVED")


def raw_span(raw: str, quote: str) -> dict:
    """Locate a normalized quote in source markup, without changing the input corpus."""
    literal = raw.find(quote)
    if literal >= 0:
        return {"start": literal, "end": literal + len(quote), "method": "literal"}
    chars, positions = [], []
    pattern = r"<[^>]*>|\[/?(?:b|i|u|strike|url|p|h[1-6]|list|olist|\*)(?:=[^\]]*)?\]|&(?:#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);|."
    for match in re.finditer(pattern, raw, re.S):
        token = match.group()
        if token.startswith("<"):
            value = " " if re.match(r"</?(?:p|div|li|br|h[1-6]|tr|td|th)\b", token, re.I) else ""
        elif token.startswith("[") and len(token) > 1:
            value = " " if re.match(r"\[/?(?:p|h[1-6]|list|olist|\*)", token, re.I) else ""
        else:
            value = html.unescape(token)
        for char in value:
            char = " " if char.isspace() else char
            if char == " " and chars and chars[-1] == " ":
                continue
            chars.append(char)
            positions.append((match.start(), match.end()))
    plain = "".join(chars)
    normalized_quote = re.sub(r"\s+", " ", quote)
    start = plain.find(normalized_quote)
    if start >= 0:
        return {"start": positions[start][0], "end": positions[start + len(normalized_quote) - 1][1], "method": "markup_aligned"}
    return {"start": None, "end": None, "method": "unmapped_requires_review"}


def _unique(values: list[str], label: str) -> None:
    if len(values) != len(set(values)):
        raise ValueError(f"Duplicate {label}")


def prepare_evidence(data_dir: Path, run_dir: Path, selection_path: Path, games: list[dict], config: dict,
                     arms: tuple[str, ...] = ARMS, chars: int = 32000, max_paragraphs: int = 18,
                     scope: str = "system_structure") -> dict:
    if run_dir.exists():
        raise ValueError("Run directory already exists; use a new path")
    if not arms or not set(arms).issubset(ARMS) or not games or chars < 2400 or max_paragraphs < 1:
        raise ValueError("Invalid games, arms or retrieval budget")
    if config["max_output_tokens"] < 1 or config["repetitions"] < 1:
        raise ValueError("Token cap and repetitions must be positive")
    _unique(list(arms), "experiment arms")
    if scope not in {"system_structure", "official_document_facts"}:
        raise ValueError("Unknown experiment scope")
    config = {"max_calls": 1, **config}
    selection = read_json(selection_path)
    documents, paragraphs = load_corpus(data_dir)
    docs_by_id = {d["document_id"]: d for d in documents}
    ps_by_id = {p["paragraph_id"]: p for p in paragraphs}
    planned, comparisons, source_docs, source_ps, selected_review = [], [], {}, {}, []
    holds = []
    for game in games:
        entries = [b for b in selection["bundles"] if b["game_id"] == game["appid"]]
        if len(entries) != 1:
            raise ValueError("Exactly one document bundle is required per selected game")
        bundle = entries[0]
        ids, direct_ids = bundle["document_ids"], bundle["direct_paragraph_ids"]
        _unique(ids, "bundle documents")
        _unique(direct_ids, "direct paragraph IDs")
        if not ids or not direct_ids:
            raise ValueError("A nonempty document bundle and direct selection are required")
        for doc_id in ids:
            doc = docs_by_id.get(doc_id)
            if not doc or doc["game_id"] != game["appid"] or doc["source_type"] not in {"wiki", "official"}:
                raise ValueError("Bundle contains an unknown, wrong-game or unsupported document")
            if doc.get("external_llm_allowed") is not True:
                raise ValueError("Bundle document is not allowed for external LLM input")
            if scope == "official_document_facts" and doc["source_type"] != "official":
                raise ValueError("Official-document-only scope requires official sources")
            source_docs[doc_id] = doc
        pool = [p for p in paragraphs if p["document_id"] in ids]
        allowed = {p["paragraph_id"] for p in pool}
        if not set(direct_ids).issubset(allowed):
            raise ValueError("Direct evidence must belong to the identical document bundle")
        direct = [ps_by_id[pid] for pid in direct_ids]
        if sum(len(p["text"]) for p in direct) > chars:
            raise ValueError("Direct evidence exceeds common character budget; never silently truncate curated evidence")
        for p in pool:
            source_ps[p["paragraph_id"]] = p
        retrieved, log = select(pool, chars, max_paragraphs)
        retrieved_ids = {p["paragraph_id"] for p in retrieved}
        curator = bundle.get("curator", {})
        human = curator.get("reviewer_kind") == "human" and bool(curator.get("reviewer", "").strip())
        if human:
            from datetime import datetime
            try:
                human = datetime.fromisoformat(curator["reviewed_at"]).tzinfo is not None
            except (KeyError, ValueError):
                human = False
        if not human:
            holds.append(f"{game['appid']}:human_evidence_selection_pending")
        sufficient = bundle.get("sufficiency", {})
        if scope == "system_structure" and any(sufficient.get(topic) != "sufficient" for topic in TOPICS):
            holds.append(f"{game['appid']}:evidence_sufficiency_not_verified")
        missing_sources = [u for u in bundle.get("required_source_urls", [])
                           if not any(docs_by_id[i]["url"] == u for i in ids)]
        if missing_sources and scope == "system_structure":
            holds.append(f"{game['appid']}:required_core_documents_missing")
        if scope == "official_document_facts":
            holds.append(f"{game['appid']}:scoped_input_review_required")
        wiki_present = any(docs_by_id[i]["source_type"] == "wiki" for i in ids)
        completeness = "core_bundle_with_wiki" if wiki_present else "partial_missing_wiki"
        if scope == "official_document_facts":
            completeness = "official_document_facts_only_not_full_game_system"
        targets = bundle.get("evidence_targets", [])
        _unique([t["target_id"] for t in targets], "evidence targets")
        target_rows = []
        for target in targets:
            pid, quote = target["paragraph_id"], target["quote"]
            if pid not in allowed or not quote or quote not in ps_by_id[pid]["text"]:
                raise ValueError("Review target must be a verbatim span in the document bundle")
            doc = docs_by_id[ps_by_id[pid]["document_id"]]
            normalized = (data_dir / "documents" / doc["document_id"] / "normalized.md").read_text(encoding="utf-8")
            paragraph_start = normalized.index(ps_by_id[pid]["text"])
            quote_start = paragraph_start + ps_by_id[pid]["text"].index(quote)
            raw = (data_dir / "documents" / doc["document_id"] / "raw.bin").read_bytes()
            if doc.get("acquisition_method") == "automatic" and doc["source_type"] == "official":
                raw_text, raw_path = json.loads(raw).get("contents", ""), "$.contents"
            elif doc.get("input_format") in {"text", "html"}:
                raw_text, raw_path = raw.decode("utf-8-sig"), "raw_document"
            else:
                raw_text, raw_path = "", "adapter_review_required"
            target_rows.append({"target_id": target["target_id"], "game_id": game["appid"],
                                "paragraph_id": pid, "quote": quote, "topics": target.get("topics", []),
                                "source_url": doc["url"], "source_raw_sha256": doc["raw_sha256"],
                                "normalized_char_start": quote_start, "normalized_char_end": quote_start + len(quote),
                                "normalized_line": normalized[:quote_start].count("\n") + 1,
                                "raw_field": raw_path, "raw_literal_char_offset": raw_text.find(quote),
                                "raw_span": raw_span(raw_text, quote),
                                "source_span_present": True, "semantic_ground_truth": "pending_human_review",
                                "selected_DIRECT": pid in set(direct_ids), "selected_RETRIEVED": pid in retrieved_ids,
                                "llm_interpretation": "not_executed", "unsupported_output_claims": "not_executed"})
        covered_ids = {t["paragraph_id"] for t in target_rows}
        rankings = {name: rank(pool, query) for name, query in QUERIES.items()}
        target_ranks = {pid: {name: next((i for i, (_, p) in enumerate(rows, 1) if p["paragraph_id"] == pid), None)
                              for name, rows in rankings.items()} for pid in sorted(covered_ids)}
        record = {"game_id": game["appid"], "document_ids": ids, "bundle_paragraph_ids": [p["paragraph_id"] for p in pool],
                  "bundle_sha256": digest(json.dumps([(d, docs_by_id[d]["raw_sha256"], docs_by_id[d]["normalized_sha256"]) for d in ids])),
                  "direct_paragraph_ids": direct_ids, "retrieved_paragraph_ids": [p["paragraph_id"] for p in retrieved],
                  "missing_direct_paragraph_ids": [pid for pid in direct_ids if pid not in retrieved_ids],
                  "retrieved_extra_paragraph_ids": [p["paragraph_id"] for p in retrieved if p["paragraph_id"] not in direct_ids],
                  "missing_required_source_urls": missing_sources, "curator": curator, "sufficiency": sufficient,
                  "paragraph_assessments": bundle.get("paragraph_assessments", {}),
                  "targets": target_rows, "target_ranks": target_ranks,
                  "note": "Direct selection and evidence targets are review annotations, not gold answers. Extra retrieval hits are not automatically false positives."}
        comparisons.append(record)
        selected_review.append(bundle)
        for arm in arms:
            for repetition in range(1, config["repetitions"] + 1):
                request_game = game if scope == "system_structure" else {
                    **game, "scope": "Only facts explicitly supported by the supplied official document snapshots, in their documented historical scope. Missing or unspecified mechanics remain unknown. No claim of full game-system coverage."}
                planned.append((request_game, arm, direct if arm == "DIRECT" else retrieved, completeness, repetition,
                                [] if arm == "DIRECT" else log))
    run_dir.mkdir(parents=True)
    write_json(run_dir / "corpus_catalog.json", {"documents": list(source_docs.values()), "paragraphs": list(source_ps.values())})
    write_json(run_dir / "schema.json", OUTPUT_SCHEMA)
    (run_dir / "instructions.md").write_text(instructions(), encoding="utf-8")
    # Preserve original snapshots and review choices outside the model request directory.
    for doc_id in source_docs:
        dest = run_dir / "source_snapshots" / doc_id
        dest.mkdir(parents=True)
        for name in ["raw.bin", "normalized.md", "metadata.json", "paragraphs.json"]:
            shutil.copy2(data_dir / "documents" / doc_id / name, dest / name)
    write_json(run_dir / "selection_review_only.json", {"bundles": selected_review})
    (run_dir / "selection_source.review_only.json").write_bytes(selection_path.read_bytes())
    write_json(run_dir / "comparison.json", comparisons)
    jobs = [freeze_job(run_dir, game, arm, chosen, config, completeness, repetition, log)
            for game, arm, chosen, completeness, repetition, log in planned]
    manifest = {"experiment_type": "evidence_delivery", "created_at": utcnow(), "schema_version": SCHEMA_VERSION,
                "evaluation_scope": scope,
                "config": public_settings(config), "jobs": jobs,
                "selection_sha256": digest(selection_path.read_bytes()),
                "retriever_queries": QUERIES, "retriever_source_sha256": digest((Path(__file__).parent / "retrieve.py").read_bytes()),
                "base_char_budget": chars, "retrieved_max_paragraphs": max_paragraphs,
                "execution_readiness": {"real_execution_allowed": not holds, "holds": holds},
                "method": "Experiment A=DIRECT; B=RETRIEVED. Distinct from source conditions A/B/C. Identical bundle, model, schema and instructions; different evidence delivery only."}
    write_json(run_dir / "manifest.json", manifest)
    _review_artifacts(run_dir, comparisons, source_ps, source_docs)
    return manifest


def _review_artifacts(run_dir: Path, comparisons: list[dict], ps: dict, docs: dict) -> None:
    targets = [t for c in comparisons for t in c["targets"]]
    if targets:
        write_csv(run_dir / "evidence_review.csv", targets, list(targets[0]))
    rows, lines = [], ["# 직접 근거 / 검색 근거 비교", "", "실제 LLM 미실행. 검토 초안은 사람 정답이 아닙니다.", ""]
    for c in comparisons:
        game_targets = c["targets"]
        lines += [f"## {c['game_id']}", "", f"문서 {len(c['document_ids'])}, 전체 문단 {len(c['bundle_paragraph_ids'])}, 직접 선정 {len(c['direct_paragraph_ids'])}, 검색 선정 {len(c['retrieved_paragraph_ids'])}.",
                  f"근거 조각 포함: DIRECT {sum(t['selected_DIRECT'] for t in game_targets)}/{len(game_targets)}, RETRIEVED {sum(t['selected_RETRIEVED'] for t in game_targets)}/{len(game_targets)}.",
                  "전체 검색 재현율·정확도가 아닌 검토용 근거 집합의 포함 수입니다.", ""]
        for pid in c["bundle_paragraph_ids"]:
            p = ps[pid]
            assessment = c["paragraph_assessments"].get(pid, {})
            normalized_file = run_dir / "source_snapshots" / p["document_id"] / "normalized.md"
            text = normalized_file.read_text(encoding="utf-8")
            offset = text.index(p["text"])
            rows.append({"game_id": c["game_id"], "paragraph_id": pid, "title": p["title"], "source_url": p["source_url"],
                         "normalized_file": str(normalized_file), "normalized_line_start": text[:offset].count("\n") + 1,
                         "normalized_line_end": text[:offset + len(p["text"])].count("\n") + 1,
                         "selected_DIRECT": pid in c["direct_paragraph_ids"], "selected_RETRIEVED": pid in c["retrieved_paragraph_ids"],
                         "has_target_span": any(t["paragraph_id"] == pid for t in game_targets),
                         "text": p["text"], "agent_relevance": assessment.get("relevance", "not_reviewed"),
                         "agent_notes": assessment.get("notes", ""),
                         "relevance": "pending", "reviewer": "", "reviewer_kind": "", "notes": ""})
        for pid in dict.fromkeys(c["direct_paragraph_ids"] + c["retrieved_paragraph_ids"]):
            p, d = ps[pid], docs[ps[pid]["document_id"]]
            labels = ("DIRECT " if pid in c["direct_paragraph_ids"] else "") + ("RETRIEVED" if pid in c["retrieved_paragraph_ids"] else "")
            lines += [f"### {pid} · {labels}", "", f"[{p['title']}]({p['source_url']}) · 게시 {d['published_at']} · 수집 {d['collected_at']} · 버전 {d['game_version']}",
                      f"[동결 원문](source_snapshots/{d['document_id']}/normalized.md)", "", p["text"], ""]
    if rows:
        write_csv(run_dir / "paragraph_review.csv", rows, list(rows[0]))
    (run_dir / "evidence_packet.md").write_text("\n".join(lines), encoding="utf-8")


def manual_kit(output: Path) -> dict:
    """Only creates local templates. Does not contact or copy blocked wiki pages."""
    if output.exists():
        raise ValueError("Manual kit already exists; use a new directory")
    entries = read_json(ROOT / "config/core_sources.json")
    output.mkdir(parents=True)
    for entry in entries:
        meta = {"game_id": entry["game_id"], "source_type": "wiki", "url": entry["url"], "title": entry["title"],
                "collected_at": "REPLACE_WITH_ACTUAL_ISO_TIMESTAMP", "published_at": None, "revision_id": None,
                "game_version": "unknown", "dlc": "unknown", "mode": "unknown", "language": "en",
                "license": "REPLACE_WITH_ACTUAL_LICENSE_OR_PERMISSION", "access_basis": "REPLACE_WITH_VERIFIED_ACCESS_BASIS",
                "policy_url": entry["policy_url"], "permission_confirmed": False, "external_llm_allowed": False, "input_format": "html"}
        write_json(output / (entry["key"] + ".metadata.json"), meta)
    instructions_text = (ROOT / "MANUAL_CORE_SOURCES.md").read_text(encoding="utf-8")
    (output / "README.md").write_text(instructions_text, encoding="utf-8")
    return {"output": str(output), "templates": len(entries), "network_requests": 0, "documents_acquired": 0}
