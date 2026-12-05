"""Deterministic local audit exports; annotations are agent review, never model input/gold."""
from __future__ import annotations

import csv
import json
from collections import Counter
from pathlib import Path

from .common import ROOT, digest, read_json, utcnow, write_json
from .corpus import load_corpus
from .retrieve import QUERIES, rank, select

AUDIT_QUERIES = {
    **QUERIES,
    "ordinary_acquisition": "pickup acquire acquired existing effects combine combination passive active boon",
    "attack_change": "projectile tear laser shot attack special cast modifies changes replaces homing",
}


def csv_file(path, rows):
    if not rows:
        return
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def audit(data_dir: Path, output: Path, annotation_path: Path | None = None) -> dict:
    if output.exists():
        raise ValueError("Audit output already exists; use a new path")
    annotation_path = annotation_path or ROOT / "config/quality_audit.json"
    annotations = read_json(annotation_path)
    docs, paragraphs = load_corpus(data_dir)
    source_hash = digest(json.dumps(sorted((d["document_id"], d["raw_sha256"], d["normalized_sha256"]) for d in docs)))
    if annotations.get("corpus_fingerprint") and annotations["corpus_fingerprint"] != source_hash:
        raise ValueError("Audit annotations belong to a different corpus; review sources/rankings and supply new annotations")
    official = [d for d in docs if d["source_type"] == "official"]
    index = {d["document_id"]: d for d in official}
    evidence = []
    for number, (doc_id, anchor, features, level, interpretation) in enumerate(annotations["evidence"], 1):
        d = index[doc_id]
        hits = [p for p in paragraphs if p["document_id"] == doc_id and anchor in p["text"]]
        if not hits:
            raise ValueError(f"Audit anchor not present in frozen corpus: {doc_id}: {anchor}")
        p = hits[0]
        normalized_path = data_dir / "documents" / doc_id / "normalized.md"
        text = normalized_path.read_text(encoding="utf-8")
        offset = text.index(p["text"])
        # Preserve both whole context and exact span; no generated quotations.
        start = p["text"].index(anchor)
        end = p["text"].find("\n\n", start)
        end = len(p["text"]) if end < 0 else end
        excerpt = p["text"][max(0, start - 50):min(end, start + max(350, len(anchor)))]
        raw = json.loads((normalized_path.parent / "raw.bin").read_text(encoding="utf-8"))
        raw_offset = raw.get("contents", "").find(anchor)
        evidence.append({"evidence_id": f"e{number:03d}", "game_id": d["game_id"],
                         "document_id": doc_id, "paragraph_id": p["paragraph_id"],
                         "features": features, "support_level": level, "anchor": anchor,
                         "excerpt": excerpt, "paragraph_text": p["text"], "interpretation": interpretation,
                         "source_url": d["url"], "title": d["title"],
                         "collected_at": d["collected_at"], "published_at": d["published_at"],
                         "version_metadata": d["game_version"], "scope_status": "historical_as_published_not_current_validated",
                         "raw_sha256": d["raw_sha256"], "normalized_sha256": d["normalized_sha256"],
                         "normalized_line_start": text[:offset].count("\n") + 1,
                         "normalized_line_end": text[:offset + len(p["text"])].count("\n") + 1,
                         "normalized_paragraph_char_start": offset,
                         "raw_location": {"json_path": "$.contents", "anchor_char_offset": raw_offset if raw_offset >= 0 else None},
                         "reviewer_kind": annotations["reviewer_kind"]})
    relevant_ids = {e["document_id"] for e in evidence}
    inventory = []
    canonical = {}
    for d in official:
        identity = (d["game_id"], d["normalized_sha256"])
        duplicate_of = canonical.get(identity)
        canonical.setdefault(identity, d["document_id"])
        inventory.append({"game_id": d["game_id"], "document_id": d["document_id"], "title": d["title"],
                          "qualifying_evidence_identified": d["document_id"] in relevant_ids,
                          "duplicate_of": duplicate_of or "", "published_at": d["published_at"],
                          "collected_at": d["collected_at"], "source_url": d["url"],
                          "normalized_sha256": d["normalized_sha256"],
                          "evidence_ids": ",".join(e["evidence_id"] for e in evidence if e["document_id"] == d["document_id"]),
                          "review_status": annotations["review_status"]})
    search_rows, evidence_ranks, summary = [], [], []
    for game in sorted({d["game_id"] for d in official}):
        pool = [p for p in paragraphs if p["game_id"] == game and p["source_type"] == "official"]
        selected, _ = select(pool, 32000)
        selected_ids = {p["paragraph_id"] for p in selected}
        rankings = {feature: rank(pool, query) for feature, query in AUDIT_QUERIES.items()}
        assessments = {}
        for feature, pid, label, reason in annotations.get("search_assessments", []):
            assessments[(feature, pid)] = [label, reason]
        for scope in ["official_only", "all_sources_as_search_cli"]:
            candidates = pool if scope == "official_only" else [p for p in paragraphs if p["game_id"] == game]
            for feature, query in AUDIT_QUERIES.items():
                for position, (score, p) in enumerate(rank(candidates, query)[:3], 1):
                    confirmed = [e for e in evidence if e["paragraph_id"] == p["paragraph_id"]]
                    normalized = data_dir / "documents" / p["document_id"] / "normalized.md"
                    normalized_text = normalized.read_text(encoding="utf-8")
                    offset = normalized_text.index(p["text"])
                    judgment, reason = assessments.get((feature, p["paragraph_id"]), ["not_reviewed", "별도 문맥 검토 필요"])
                    search_rows.append({"game_id": game, "scope": scope, "query_feature": feature,
                                        "query": query, "rank": position, "score": score,
                                        "paragraph_id": p["paragraph_id"], "title": p["title"],
                                        "source_type": p["source_type"], "source_url": p["source_url"],
                                        "normalized_file": str(normalized),
                                        "normalized_line_start": normalized_text[:offset].count("\n") + 1,
                                        "normalized_line_end": normalized_text[:offset + len(p["text"])].count("\n") + 1,
                                        "raw_file": str(normalized.parent / "raw.bin"),
                                        "ordinal_zero_based": p["ordinal"], "text": p["text"],
                                        "audited_evidence_ids": ",".join(e["evidence_id"] for e in confirmed),
                                        "agent_judgment": judgment, "judgment_reason": reason,
                                        "answerability": "check_audited_scope" if confirmed else "not_established_by_this_audit"})
        for e in [x for x in evidence if x["game_id"] == game]:
            row = {"evidence_id": e["evidence_id"], "game_id": game, "paragraph_id": e["paragraph_id"],
                   "in_existing_B_selection": e["paragraph_id"] in selected_ids,
                   "rank_by_query": {feature: next((i for i, (_, p) in enumerate(rs, 1) if p["paragraph_id"] == e["paragraph_id"]), None)
                                     for feature, rs in rankings.items()}}
            evidence_ranks.append(row)
        game_docs = [d for d in official if d["game_id"] == game]
        good = [d for d in game_docs if d["document_id"] in relevant_ids]
        summary.append({"game_id": game, "official_documents": len(game_docs),
                        "unique_official_bodies": len({d["normalized_sha256"] for d in game_docs}),
                        "qualifying_documents": len(good),
                        "unique_qualifying_bodies": len({d["normalized_sha256"] for d in good}),
                        "audited_evidence_spans": sum(e["game_id"] == game for e in evidence),
                        "existing_B_selected_paragraphs": len(selected),
                        "known_evidence_paragraphs_selected": len({e["paragraph_id"] for e in evidence if e["game_id"] == game} & selected_ids),
                        "known_evidence_paragraphs_total": len({e["paragraph_id"] for e in evidence if e["game_id"] == game})})
    output.mkdir(parents=True)
    write_json(output / "evidence.json", evidence)
    write_json(output / "retrieval_ranks.json", evidence_ranks)
    csv_file(output / "official_inventory.csv", inventory)
    csv_file(output / "search_top3.csv", search_rows)
    result = {"created_at": utcnow(), "api_calls_performed": 0, "reviewer_kind": "agent",
              "independent_human_review": False, "method": annotations["method"],
              "annotation_sha256": digest(annotation_path.read_bytes()), "corpus_fingerprint": source_hash,
              "search_algorithm": "Unchanged existing BM25 rank/select; original four queries plus two explicit acquisition/attack probes",
              "precision_and_global_recall": None, "games": summary}
    write_json(output / "summary.json", result)
    lines = ["# Local source and retrieval audit", "", "No LLM API calls. Agent review, not independent human gold.", "", str(result), ""]
    for e in evidence:
        lines += [f"## {e['evidence_id']} · {e['game_id']} · {e['title']}", "", f"[{e['source_url']}]({e['source_url']})",
                  f"`{e['paragraph_id']}` · normalized.md lines {e['normalized_line_start']}–{e['normalized_line_end']}", "",
                  e["interpretation"], "", "> " + e["excerpt"].replace("\n", "\n> "), ""]
    (output / "evidence.md").write_text("\n".join(lines), encoding="utf-8")
    return result
