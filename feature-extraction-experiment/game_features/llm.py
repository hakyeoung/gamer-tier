from __future__ import annotations

import json
import math
import time
import urllib.error
import urllib.request
from pathlib import Path

from .common import read_json, utcnow, write_json
from .retrieve import verify_frozen_job
from .schema import FIELDS, SCHEMA_VERSION, validate_output


class MissingAPIKey(ValueError):
    pass


def dry_run(run_dir: Path) -> dict:
    manifest = read_json(run_dir / "manifest.json")
    from .input_review import verify_human_receipt
    verify_human_receipt(run_dir, manifest)
    request_settings = []
    for job in manifest["jobs"]:
        request, _ = verify_frozen_job(run_dir, job)
        request_settings.append({"job_id": job["job_id"], "model": request["model"],
                                 "reasoning": request.get("reasoning"), "max_output_tokens": request["max_output_tokens"]})
    jobs = [j for j in manifest["jobs"] if j["paragraphs"] and not (run_dir / "results_real" / f"{j['job_id']}.json").exists()]
    estimated = sum(j["input_token_estimate"] for j in jobs)
    maximum = sum(j["max_output_tokens"] for j in jobs)
    config = manifest["config"]
    cost = None
    if config["input_price"] is not None and config["output_price"] is not None:
        cost = (estimated * config["input_price"] + maximum * config["output_price"]) / 1_000_000
    checks = budget_checks(run_dir, manifest, jobs)
    result = {"mode": "dry_run", "api_calls_performed": 0, "planned_calls": len(jobs),
              "empty_jobs_skipped": sum(not j["paragraphs"] for j in manifest["jobs"]),
              "persisted_jobs_skipped": sum((run_dir / "results_real" / f"{j['job_id']}.json").exists() for j in manifest["jobs"]),
              "estimated_input_tokens": estimated, "maximum_output_tokens": maximum,
              "estimated_cost_usd_at_output_cap": cost,
              "cost_note": "Planning estimate only; not a billing quote. Null prices mean unknown, not zero.",
              "model": config["model"], "request_settings": request_settings, "jobs": manifest["jobs"]}
    result.update(checks)
    write_json(run_dir / "dry_run.json", result)
    return result


def budget_checks(run_dir: Path, manifest: dict, pending: list[dict]) -> dict:
    """Local preflight, not a provider billing guarantee. Reserve attempts before sending."""
    config = manifest["config"]
    reservations = [read_json(p) for p in (run_dir / "paid_attempts").glob("*.json")]
    padded = [math.ceil(j["input_token_estimate"] * 1.2) + 512 for j in pending]
    prices = (config.get("input_price"), config.get("output_price"))
    problems = []
    readiness = manifest.get("execution_readiness")
    if readiness and readiness.get("real_execution_allowed") is not True:
        problems.append("evidence_selection_or_source_review_pending")
    if config.get("max_calls") is not None and len(reservations) + len(pending) > config["max_calls"]:
        problems.append("max_calls_exceeded")
    if config.get("max_input_tokens") is not None and any(n > config["max_input_tokens"] for n in padded):
        problems.append("max_input_tokens_exceeded")
    for reservation in reservations:
        if not (run_dir / "results_real" / f"{reservation['job_id']}.json").exists():
            problems.append("unresolved_paid_attempt_requires_usage_reconciliation")
    budget = None
    if all(p is not None and math.isfinite(p) and p >= 0 for p in prices) and all(r.get("reserved_cost_usd") is not None for r in reservations):
        future = sum(n * prices[0] + j["max_output_tokens"] * prices[1] for n, j in zip(padded, pending)) / 1_000_000
        budget = sum(r["reserved_cost_usd"] for r in reservations) + future
    if config.get("max_cost_usd") is not None:
        if budget is None:
            problems.append("cost_limit_requires_finite_nonnegative_prices")
        elif budget > config["max_cost_usd"]:
            problems.append("max_cost_usd_exceeded")
    return {"budget_allowed": not problems, "budget_violations": problems,
            "reserved_paid_attempts": len(reservations), "padded_input_tokens": sum(padded),
            "estimated_reserved_cost_usd": budget,
            "limits": {k: config.get(k) for k in ["max_calls", "max_input_tokens", "max_cost_usd"]},
            "limit_note": "Run-local preflight only; input count/prices are estimates. Use provider project limits as well. Output cap is enforced in the API request."}


def call_openai(request_body: dict, api_key: str) -> tuple[dict, dict]:
    if not api_key:
        raise MissingAPIKey("OPENAI_API_KEY is not set. Set it in feature-extraction-experiment/.env or the environment. Collection, --mode mock and --dry-run need no key.")
    request = urllib.request.Request("https://api.openai.com/v1/responses", method="POST",
                                     data=json.dumps(request_body, ensure_ascii=False).encode("utf-8"),
                                     headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            result = json.load(response)
            request_id = response.headers.get("x-request-id")
    except urllib.error.HTTPError as exc:
        # Never persist response error bodies, request headers, or exception reprs.
        raise RuntimeError(f"OpenAI HTTP {exc.code}; no automatic retry (avoids unintended duplicate charges)") from None
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        raise RuntimeError(f"OpenAI request failed ({type(exc).__name__}); outcome may be unknown, inspect account usage before retry") from None
    metadata = {"response_id": result.get("id"), "request_id": request_id,
                "model": result.get("model"), "usage": result.get("usage"), "status": result.get("status")}
    metadata["incomplete_reason"] = (result.get("incomplete_details") or {}).get("reason")
    if result.get("status") != "completed":
        return {"execution_error": "response_not_completed"}, metadata
    texts = []
    for output in result.get("output", []):
        for content in output.get("content", []):
            if content.get("type") == "refusal":
                return {"execution_error": "model_refusal"}, metadata
            if content.get("type") == "output_text":
                texts.append(content.get("text", ""))
    try:
        return json.loads("".join(texts)), metadata
    except json.JSONDecodeError:
        return {"execution_error": "invalid_json", "output_text": "".join(texts)}, metadata


def extract(run_dir: Path, config: dict, mode: str) -> dict:
    if mode != "real":
        return _extract(run_dir, config, mode)
    # Exclusive run lock prevents concurrent processes exceeding this run's allowance.
    lock = run_dir / "real_execution.lock"
    try:
        handle = lock.open("x", encoding="utf-8")
    except FileExistsError:
        raise ValueError("Run already locked; reconcile any unfinished paid attempt before removing stale lock") from None
    try:
        with handle:
            handle.write(utcnow())
        plan = dry_run(run_dir)
        if not plan["budget_allowed"]:
            raise ValueError("Paid execution blocked: " + ", ".join(plan["budget_violations"]))
        return _extract(run_dir, config, mode)
    finally:
        lock.unlink()


def _extract(run_dir: Path, config: dict, mode: str) -> dict:
    manifest = read_json(run_dir / "manifest.json")
    folder = run_dir / ("results_mock" if mode == "mock" else "results_real")
    folder.mkdir(exist_ok=True)
    if mode == "real" and not config["api_key"]:
        message = "OPENAI_API_KEY is not set. No actual LLM calls were made. Configure experiment .env; collection, mock and dry-run remain available."
        previous = [read_json(p)["execution"] for p in sorted(folder.glob("*-r*.json"))]
        write_json(folder / "execution.json", {"mode": "real", "status": "blocked_missing_api_key", "api_calls_performed": sum(e.get("api_calls_performed", 0) for e in previous), "jobs": previous, "reason": message, "at": utcnow()})
        raise MissingAPIKey(message)
    events = []
    for job in manifest["jobs"]:
        output_path = folder / f"{job['job_id']}.json"
        if output_path.exists():
            events.append({"job_id": job["job_id"], "status": "existing_output_preserved"})
            continue
        request, payload = verify_frozen_job(run_dir, job)
        start = time.perf_counter()
        event = {"job_id": job["job_id"], "mode": mode, "at": utcnow(), "api_calls_performed": 0}
        if not payload["paragraphs"]:
            event["status"] = "skipped_empty_input"
            result = None
        elif mode == "mock":
            result = {"schema_version": SCHEMA_VERSION, "game_id": job["game_id"], "records": [],
                      "unanswered": [{"field": field, "reason": "Mock plumbing check only; no system facts inferred"} for field in FIELDS], "hypotheses": []}
            event["status"] = "mock_only_not_an_experiment_result"
        else:
            # A timeout/crash can still incur a charge. Never silently repeat an attempt.
            attempt = run_dir / "paid_attempts" / f"{job['job_id']}.json"
            attempt.parent.mkdir(exist_ok=True)
            frozen = manifest["config"]
            padded = math.ceil(job["input_token_estimate"] * 1.2) + 512
            reservation_cost = None
            if frozen.get("input_price") is not None and frozen.get("output_price") is not None:
                reservation_cost = (padded * frozen["input_price"] + job["max_output_tokens"] * frozen["output_price"]) / 1_000_000
            with attempt.open("x", encoding="utf-8") as stream:
                json.dump({"job_id": job["job_id"], "at": utcnow(), "reserved_cost_usd": reservation_cost,
                           "status": "reserved_before_network_send"}, stream)
            event["api_calls_performed"] = 1
            try:
                result, metadata = call_openai(request, config["api_key"])
                event.update(metadata)
                event["response_status"] = metadata.get("status")
                event["status"] = "response_incomplete" if isinstance(result, dict) and result.get("execution_error") == "response_not_completed" else "response_received"
            except RuntimeError as exc:
                result = None
                event.update(status="api_error", reason=str(exc))
        issues = []
        if result is not None:
            try:
                issues = validate_output(result, payload["paragraphs"], job["game_id"])
                event["schema_valid"] = True
            except Exception as exc:
                # jsonschema validation messages may echo data; log category only.
                event.update(schema_valid=False, validation_error=type(exc).__name__)
        event["elapsed_seconds"] = time.perf_counter() - start
        event["issues"] = issues
        write_json(output_path, {"execution": event, "output": result})
        events.append(event)
    # Rebuild accounting from all persisted outputs, including resumed executions.
    persisted = [read_json(p)["execution"] for p in sorted(folder.glob("*-r*.json"))]
    summary = {"mode": mode, "status": "mock_only" if mode == "mock" else "executed_with_per_job_status",
               "api_calls_performed": sum(e.get("api_calls_performed", 0) for e in persisted), "jobs": persisted}
    write_json(folder / "execution.json", summary)
    return summary
