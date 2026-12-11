from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from . import VERSION
from .collect import collect_local, collect_remote, collect_reviewed
from .common import ROOT, WORKSPACE, append_json, read_json, settings, utcnow
from .corpus import import_document, load_corpus, rebuild_normalization
from .evaluate import report
from .llm import MissingAPIKey, dry_run, extract
from .retrieve import prepare, rank
from .quality import audit
from .evidence_experiment import manual_kit, prepare_evidence
from .input_review import create_input_review, finalize_input_review, refresh_review_notes


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Independent, evidence-grounded offline game feature pilot")
    p.add_argument("--data-dir", type=Path, default=ROOT / "data")
    commands = p.add_subparsers(dest="command", required=True)
    commands.add_parser("doctor", help="Print key presence only, never the key")
    commands.add_parser("normalize", help="Rebuild derived text/paragraphs from original snapshots; frozen runs unchanged")
    quality = commands.add_parser("audit-quality", help="Local source/retrieval audit; never calls an LLM")
    quality.add_argument("--output", type=Path, required=True)
    quality.add_argument("--annotations", type=Path, help="Review-only notes bound to the inspected corpus")
    collect = commands.add_parser("collect", help="Local CSV first; optional approved public API sources")
    collect.add_argument("--remote", action="store_true", help="Also access store and documented official announcement APIs")
    collect.add_argument("--reviews", type=Path, default=WORKSPACE / "experiment/data/reviews.csv")
    collect.add_argument("--applications", type=Path, default=WORKSPACE / "experiment/data/applications.csv")
    reviewed = commands.add_parser("collect-reviewed", help="Collect only sources with documented permission; robots checks still mandatory")
    reviewed.add_argument("--manifest", type=Path, required=True)
    imp = commands.add_parser("import-doc", help="Import a lawfully obtained text/HTML document")
    imp.add_argument("--file", type=Path, required=True)
    imp.add_argument("--metadata", type=Path, required=True)
    kit = commands.add_parser("manual-kit", help="Create metadata/instruction templates; no network access")
    kit.add_argument("--output", type=Path, required=True)
    search = commands.add_parser("search", help="Inspect local paragraph retrieval without an LLM")
    search.add_argument("--game", type=int, required=True)
    search.add_argument("--query", required=True)
    search.add_argument("--limit", type=int, default=8)
    prep = commands.add_parser("prepare", help="Freeze A/B/C prompts. Reviewer/gold files are never read")
    prep.add_argument("--run", type=Path, required=True)
    prep.add_argument("--repetitions", type=int)
    prep.add_argument("--base-chars", type=int, default=32000)
    prep.add_argument("--review-chars", type=int, default=9000)
    prep.add_argument("--game", type=int, help="Prepare just one enabled game")
    prep.add_argument("--condition", choices=["A", "B", "C"], help="Prepare just one input condition")
    prep.add_argument("--max-output-tokens", type=int)
    prep.add_argument("--max-calls", type=int, help="Cumulative paid attempt cap for this run")
    prep.add_argument("--max-input-tokens", type=int, help="Per-call planning cap, with 20%% + 512 token margin")
    prep.add_argument("--max-cost-usd", type=float, help="Cumulative estimated budget; requires both token prices")
    evidence = commands.add_parser("prepare-evidence", help="Freeze DIRECT/RETRIEVED over an identical document bundle; no LLM calls")
    evidence.add_argument("--selection", type=Path, required=True)
    evidence.add_argument("--run", type=Path, required=True)
    evidence.add_argument("--game", type=int)
    evidence.add_argument("--arm", choices=["DIRECT", "RETRIEVED", "RETRIEVAL"])
    evidence.add_argument("--scope", choices=["system_structure", "official_document_facts"], default="system_structure")
    evidence.add_argument("--base-chars", type=int, default=32000)
    evidence.add_argument("--max-paragraphs", type=int, default=18)
    evidence.add_argument("--repetitions", type=int)
    evidence.add_argument("--reasoning-effort", choices=["none", "low", "medium", "high", "xhigh", "max"])
    evidence.add_argument("--max-output-tokens", type=int)
    evidence.add_argument("--max-calls", type=int, default=1)
    evidence.add_argument("--max-input-tokens", type=int)
    evidence.add_argument("--max-cost-usd", type=float)
    review = commands.add_parser("review-inputs", help="Create a local source/agent/human review packet; no API calls")
    review.add_argument("--run", type=Path, required=True)
    review.add_argument("--output", type=Path, required=True)
    review.add_argument("--game", type=int, default=250900)
    finalize = commands.add_parser("finalize-input-review", help="Validate human review and prepare two isolated one-call runs")
    finalize.add_argument("--packet", type=Path, required=True)
    finalize.add_argument("--output", type=Path, required=True)
    notes = commands.add_parser("refresh-review-notes", help="Update agent commentary only; frozen inputs/human answers unchanged")
    notes.add_argument("--packet", type=Path, required=True)
    notes.add_argument("--annotations", type=Path, default=ROOT / "config/isaac_review_reassessment.json")
    compare = commands.add_parser("compare-evidence", help="Compare facts/unknown/evidence and retrieval separately; never calls an LLM")
    compare.add_argument("--direct", type=Path, required=True)
    compare.add_argument("--retrieval", type=Path, required=True)
    compare.add_argument("--output", type=Path, required=True)
    compare.add_argument("--direct-reviews", type=Path)
    compare.add_argument("--retrieval-reviews", type=Path)
    compare.add_argument("--gold", type=Path)
    ext = commands.add_parser("extract", help="Dry-run, mock or real Responses API extraction")
    ext.add_argument("--run", type=Path, required=True)
    ext.add_argument("--mode", choices=["mock", "real"], default="real")
    ext.add_argument("--dry-run", action="store_true")
    rep = commands.add_parser("report", help="Produce review artifacts; no invented accuracy metrics")
    rep.add_argument("--run", type=Path, required=True)
    rep.add_argument("--mode", choices=["mock", "real"], default="real")
    rep.add_argument("--reviews", type=Path, help="Completed HUMAN claim-review CSV")
    rep.add_argument("--gold", type=Path, help="Completed HUMAN gold CSV")
    return p


def main(argv=None) -> int:
    args = parser().parse_args(argv)
    started = time.perf_counter()
    try:
        config = settings()
        games = [g for g in read_json(ROOT / "config/games.json")["games"] if g["enabled"]]
        if args.command == "doctor":
            result = {"version": VERSION, "python": sys.version.split()[0], "model": config["model"],
                      "api_key_present": bool(config["api_key"]), "active_games": [g["appid"] for g in games]}
        elif args.command == "collect":
            result = {"local": collect_local(args.data_dir, games, args.reviews, args.applications)}
            if args.remote:
                result["remote_events"] = collect_remote(args.data_dir, games, config)
        elif args.command == "normalize":
            result = rebuild_normalization(args.data_dir)
        elif args.command == "audit-quality":
            result = audit(args.data_dir, args.output, args.annotations)
        elif args.command == "import-doc":
            result = import_document(args.data_dir, args.file, args.metadata)
        elif args.command == "manual-kit":
            result = manual_kit(args.output)
        elif args.command == "review-inputs":
            result = create_input_review(args.run, args.output, args.game)
        elif args.command == "finalize-input-review":
            result = finalize_input_review(args.packet, args.output)
        elif args.command == "refresh-review-notes":
            result = refresh_review_notes(args.packet, args.annotations)
        elif args.command == "compare-evidence":
            from .compare_evidence import compare_evidence
            result = compare_evidence(args.direct, args.retrieval, args.output, args.direct_reviews, args.retrieval_reviews, args.gold)
        elif args.command == "collect-reviewed":
            result = collect_reviewed(args.data_dir, args.manifest, config)
        elif args.command == "search":
            _, paragraphs = load_corpus(args.data_dir)
            result = [{"score": score, **p} for score, p in rank([p for p in paragraphs if p["game_id"] == args.game], args.query)[:args.limit]]
        elif args.command in {"prepare", "prepare-evidence"}:
            if getattr(args, "reasoning_effort", None) is not None:
                config["reasoning_effort"] = args.reasoning_effort
            if args.repetitions is not None:
                config["repetitions"] = args.repetitions
            if args.game is not None:
                games = [g for g in games if g["appid"] == args.game]
            for argument, key in [(args.max_output_tokens, "max_output_tokens"),
                                  (args.max_calls, "max_calls"), (args.max_input_tokens, "max_input_tokens"),
                                  (args.max_cost_usd, "max_cost_usd")]:
                if argument is not None:
                    if argument <= 0:
                        raise ValueError("Execution limits must be positive")
                    config[key] = argument
            if args.command == "prepare-evidence":
                manifest = prepare_evidence(args.data_dir, args.run, args.selection, games, config,
                                            (("RETRIEVED" if args.arm == "RETRIEVAL" else args.arm),) if args.arm else ("DIRECT", "RETRIEVED"),
                                            args.base_chars, args.max_paragraphs, args.scope)
                result = {"run": str(args.run), "jobs": len(manifest["jobs"]), "execution_readiness": manifest["execution_readiness"]}
            else:
                manifest = prepare(args.data_dir, args.run, games, config, args.base_chars, args.review_chars,
                                   (args.condition,) if args.condition else ("A", "B", "C"))
                result = {"run": str(args.run), "jobs": len(manifest["jobs"]), "source_states": manifest["warnings"]}
        elif args.command == "extract":
            result = dry_run(args.run) if args.dry_run else extract(args.run, config, args.mode)
            if args.dry_run:
                result = {k: v for k, v in result.items() if k != "jobs"}
        elif args.command == "report":
            result = report(args.run, args.mode, args.reviews, args.gold)
        else:
            raise ValueError("Unknown command")
        print(json.dumps(result, ensure_ascii=True, indent=2))
        append_json(args.data_dir / "activity.jsonl", {"at": utcnow(), "command": args.command, "status": "completed", "elapsed_seconds": time.perf_counter() - started})
        return 0
    except (ValueError, RuntimeError, OSError, KeyError) as exc:
        # Errors intentionally contain no request headers, environment values or server body.
        print(f"ERROR: {exc}", file=sys.stderr)
        append_json(args.data_dir / "activity.jsonl", {"at": utcnow(), "command": args.command, "status": "failed", "error_type": type(exc).__name__, "elapsed_seconds": time.perf_counter() - started})
        return 2
