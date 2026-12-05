"""Export verified collected sources for the offline/static presentation demo.

No settings(), .env, LLM requests, mock output, or recommendation code is read.
Run with the experiment venv; only explicitly allowlisted source fields leave it.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sys
from collections import Counter
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

EXPERIMENT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(EXPERIMENT))
from game_features.corpus import load_corpus
from game_features.retrieve import rank
from game_features.quality import AUDIT_QUERIES

GAME_NAMES = {250900: "The Binding of Isaac: Rebirth", 1145360: "Hades"}
EXAMPLE_QUERIES = ["passive item", "effect stacking", "boon replacement", "weapon interaction"]
DOC_FIELDS = "document_id game_id source_type title url collected_at published_at raw_sha256 normalized_sha256 game_version dlc mode language acquisition_method description_extent license access_basis normalizer_version external_llm_allowed".split()
PARAGRAPH_FIELDS = "paragraph_id document_id ordinal text text_sha256 game_id source_type title source_url game_version dlc mode published_at".split()


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def safe_url(value):
    u = urlsplit(value)
    if u.scheme != "https" or not u.netloc or u.username or u.password:
        raise ValueError("Unexpected non-public source URL")
    if any(k.lower() in {"key", "api_key", "apikey", "token", "access_token", "password", "secret"} for k, _ in parse_qsl(u.query)):
        raise ValueError("Secret-like source query parameter")
    return value


def build(data_dir, audit_dir, output):
    documents, paragraphs = load_corpus(data_dir)  # Checks raw, normalized and paragraph SHA/content.
    documents = [d for d in documents if d["game_id"] in GAME_NAMES]
    ids = {d["document_id"] for d in documents}
    paragraphs = [p for p in paragraphs if p["document_id"] in ids]
    if not documents or not paragraphs:
        raise ValueError("No collected documents; refusing to create demonstration answers")
    summary = read(audit_dir / "summary.json")
    fingerprint = hashlib.sha256(json.dumps(sorted((d["document_id"], d["raw_sha256"], d["normalized_sha256"]) for d in documents)).encode()).hexdigest()
    if summary["corpus_fingerprint"] != fingerprint:
        raise ValueError("Audit and current corpus differ; regenerate/review the audit first")
    evidence = read(audit_dir / "evidence.json")
    rankings = read(audit_dir / "retrieval_ranks.json")
    by_pid = {p["paragraph_id"]: p for p in paragraphs}
    for e in evidence:
        if e["anchor"] not in by_pid[e["paragraph_id"]]["text"]:
            raise ValueError("Audit quote is missing from the actual paragraph")
    with (audit_dir / "search_top3.csv").open(encoding="utf-8-sig", newline="") as f:
        assessments = [dict(row) for row in csv.DictReader(f)]
    for row in assessments:
        if row["text"] != by_pid[row["paragraph_id"]]["text"]:
            raise ValueError("Audit search snapshot does not match corpus")
    public_docs = []
    for d in documents:
        item = {k: d.get(k) for k in DOC_FIELDS}
        item["url"] = safe_url(d["url"])
        item["data_kind"] = "collected_source"
        item["paragraph_count"] = sum(p["document_id"] == d["document_id"] for p in paragraphs)
        public_docs.append(item)
    public_ps = []
    for p in paragraphs:
        item = {k: p.get(k) for k in PARAGRAPH_FIELDS}
        text = (data_dir / "documents" / p["document_id"] / "normalized.md").read_text(encoding="utf-8")
        offset = text.index(p["text"])
        item["normalized_line_start"] = text[:offset].count("\n") + 1
        item["normalized_line_end"] = text[:offset + len(p["text"])].count("\n") + 1
        item["source_url"] = safe_url(p["source_url"])
        public_ps.append(item)
    games = []
    for game_id, name in GAME_NAMES.items():
        ds = [d for d in documents if d["game_id"] == game_id]
        counts = Counter(d["source_type"] for d in ds)
        games.append({"id": game_id, "name": name, "document_counts": dict(counts),
                      "paragraph_count": sum(p["game_id"] == game_id for p in paragraphs),
                      "wiki_status": "미확보 · 수집 정책/접근 제한", "data_kind": "collected_source"})
    assessment_fields = "game_id scope query_feature query rank score paragraph_id title source_type source_url normalized_line_start normalized_line_end agent_judgment judgment_reason".split()
    event_fields = "at game_id source_type status stage documents reason url".split()
    events = []
    event_path = data_dir / "collection_events.jsonl"
    if event_path.exists():
        for line in event_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                e = json.loads(line)
                if e.get("game_id") in GAME_NAMES:
                    events.append({k: e.get(k) for k in event_fields})
    queries = {**AUDIT_QUERIES, **{q: q for q in EXAMPLE_QUERIES}, "no_match": "zzzzunfindabletokenzzzz", "empty": "", "korean": "효과 누적"}
    fixtures = []
    for game_id in GAME_NAMES:
        for scope in ["all", "official"]:
            pool = [p for p in paragraphs if p["game_id"] == game_id and (scope == "all" or p["source_type"] == scope)]
            for key, query in queries.items():
                fixtures.append({"game_id": game_id, "scope": scope, "key": key, "query": query,
                                 "results": [{"paragraph_id": p["paragraph_id"], "score": score} for score, p in rank(pool, query)]})
    report = EXPERIMENT / "DATA_QUALITY_REPORT.md"
    payload = {"schema_version": 1, "data_kind": "collected_source", "corpus_fingerprint": fingerprint,
               "audit_created_at": summary["created_at"], "api_calls_performed": 0,
               "games": games, "documents": public_docs, "paragraphs": public_ps, "collection_events": events,
               "audit": {"summary": summary, "evidence": evidence, "rankings": rankings,
                         "assessments": [{k: r[k] for k in assessment_fields} for r in assessments]},
               "queries": AUDIT_QUERIES,
               "provenance": {"corpus": "feature-extraction-experiment/data/documents",
                              "audit": "feature-extraction-experiment/runs/quality-004",
                              "report_sha256": sha(report), "retrieve_py_sha256": sha(EXPERIMENT / "game_features/retrieve.py")}}
    output.mkdir(parents=True, exist_ok=True)
    (output / "corpus.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    (output / "python-rankings.json").write_text(json.dumps({"algorithm": "game_features.retrieve.rank (unmodified)", "fixtures": fixtures}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    # Relative report links now point into this static audit directory.
    report_text = report.read_text(encoding="utf-8").replace("runs/quality-004/", "audit/")
    (output / "DATA_QUALITY_REPORT.md").write_text(report_text, encoding="utf-8")
    audit_output = output / "audit"
    audit_output.mkdir(exist_ok=True)
    # Audit exports are deliberately allowlisted; no raw requests, mock outputs, env or local paths.
    for name in ["summary.json", "evidence.json", "retrieval_ranks.json", "evidence.md"]:
        (audit_output / name).write_bytes((audit_dir / name).read_bytes())
    for name in ["official_inventory.csv", "search_top3.csv"]:
        with (audit_dir / name).open(encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        for row in rows:
            for key in ["normalized_file", "raw_file"]:
                if key in row:
                    row[key] = "data/documents/" + row["paragraph_id"].split(":")[0] + ("/raw.bin" if key == "raw_file" else "/normalized.md")
        with (audit_output / name).open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(rows[0]))
            writer.writeheader()
            writer.writerows(rows)
    print(json.dumps({"documents": len(documents), "paragraphs": len(paragraphs), "games": games, "parity_fixtures": len(fixtures), "output": str(output)}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=EXPERIMENT / "data")
    parser.add_argument("--audit", type=Path, default=EXPERIMENT / "runs/quality-004")
    parser.add_argument("--output", type=Path, default=EXPERIMENT.parent / "docs/demo/data")
    args = parser.parse_args()
    build(args.data, args.audit, args.output)
