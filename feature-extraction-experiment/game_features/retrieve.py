from __future__ import annotations

import json
import math
import re
from pathlib import Path

from .common import digest, public_settings, read_json, token_count, utcnow, write_json
from .corpus import load_corpus
from .schema import OUTPUT_SCHEMA, SCHEMA_VERSION, instructions

QUERIES = {
    "group_rules": "passive active item boon equipment slot effect ability attack special cast dash",
    "retention": "acquire pickup new existing keep retain replace exchange lose remove override",
    "application": "stack stacking simultaneously combine modifier duplicate multiple limit cap incompatible",
    "interaction": "interaction effect projectile tear lightning hit trigger damage resource exception synergy",
}


def terms(text: str) -> list[str]:
    return re.findall(r"[a-z]+", text.lower())


def rank(paragraphs: list[dict], query: str) -> list[tuple[float, dict]]:
    if not paragraphs:
        return []
    tokens = [terms(p["title"] + " " + p["text"]) for p in paragraphs]
    average = sum(map(len, tokens)) / max(1, len(tokens))
    wanted = set(terms(query))
    dfs = {w: sum(w in ts for ts in tokens) for w in wanted}
    scores = []
    for p, ts in zip(paragraphs, tokens):
        score = 0.0
        for w in wanted:
            tf = ts.count(w)
            if tf:
                idf = math.log(1 + (len(tokens) - dfs[w] + .5) / (dfs[w] + .5))
                score += idf * tf * 2.2 / (tf + 1.2 * (.25 + .75 * len(ts) / max(1, average)))
        if score:
            scores.append((score, p))
    return sorted(scores, key=lambda item: (-item[0], item[1]["paragraph_id"]))


def select(paragraphs: list[dict], budget: int, max_paragraphs: int = 18) -> tuple[list[dict], list[dict]]:
    rankings = {topic: rank(paragraphs, query) for topic, query in QUERIES.items()}
    chosen, seen, seen_text, used, logs = [], set(), set(), 0, []
    # Round-robin topics avoids filling the context exclusively with named synergies.
    for position in range(max_paragraphs):
        for topic, ranked in rankings.items():
            if position >= len(ranked) or len(chosen) >= max_paragraphs:
                continue
            score, paragraph = ranked[position]
            content_key = (paragraph["source_type"], paragraph["text_sha256"])
            if paragraph["paragraph_id"] in seen or content_key in seen_text:
                continue
            if used + len(paragraph["text"]) > budget:
                continue
            seen.add(paragraph["paragraph_id"])
            seen_text.add(content_key)
            chosen.append(paragraph)
            used += len(paragraph["text"])
            logs.append({"topic": topic, "paragraph_id": paragraph["paragraph_id"], "score": score})
    return chosen, logs


def freeze_job(run_dir: Path, game: dict, condition: str, chosen: list[dict], config: dict,
               completeness: str, repetition: int = 1, retrieval_log: list[dict] | None = None) -> dict:
    """Shared request writer. Review answers and selection rationales are never inputs."""
    payload = {"game_id": game["appid"], "game_name": game["name"], "target_scope": game["scope"],
               "feature": "effect_composition", "source_completeness": completeness, "paragraphs": chosen}
    job_id = f"{game['appid']}-{condition}-r{repetition}"
    request = {"model": config["model"], "instructions": instructions(),
               "input": json.dumps(payload, ensure_ascii=False),
               "text": {"format": {"type": "json_schema", "name": "effect_composition", "strict": True, "schema": OUTPUT_SCHEMA}},
               "max_output_tokens": config["max_output_tokens"], "store": False}
    if config.get("reasoning_effort"):
        request["reasoning"] = {"effort": config["reasoning_effort"]}
    estimate, method = token_count(json.dumps(request, ensure_ascii=False), config["model"])
    write_json(run_dir / "jobs" / f"{job_id}.request.json", request)
    write_json(run_dir / "jobs" / f"{job_id}.input.json", payload)
    write_json(run_dir / "jobs" / f"{job_id}.retrieval.json", retrieval_log or [])
    return {"job_id": job_id, "game_id": game["appid"], "condition": condition, "repetition": repetition,
            "request_sha256": digest(json.dumps(request, ensure_ascii=False, sort_keys=True)),
            "input_token_estimate": estimate, "token_estimate_method": method,
            "max_output_tokens": config["max_output_tokens"], "paragraphs": len(chosen),
            "source_completeness": completeness, "store_description_extent": None}


def prepare(data_dir: Path, run_dir: Path, games: list[dict], config: dict,
            base_chars: int = 32000, review_chars: int = 9000,
            conditions: tuple[str, ...] = ("A", "B", "C")) -> dict:
    if run_dir.exists():
        raise ValueError("Run directory already exists; use a new path to preserve frozen inputs")
    if base_chars < 2400 or review_chars < 0 or config["repetitions"] < 1:
        raise ValueError("Invalid budget/repetitions")
    if not games or not conditions or not set(conditions).issubset({"A", "B", "C"}):
        raise ValueError("Select at least one enabled game and a valid condition")
    if config["max_output_tokens"] < 1:
        raise ValueError("max_output_tokens must be positive")
    docs, all_paragraphs = load_corpus(data_dir)
    run_dir.mkdir(parents=True)
    # Frozen catalog is review-only and NEVER included in model requests.
    write_json(run_dir / "corpus_catalog.json", {"documents": docs, "paragraphs": all_paragraphs})
    write_json(run_dir / "schema.json", OUTPUT_SCHEMA)
    (run_dir / "instructions.md").write_text(instructions(), encoding="utf-8")
    jobs = []
    warnings = []
    for game in games:
        appid = game["appid"]
        ps = [p for p in all_paragraphs if p["game_id"] == appid and p["external_llm_allowed"] is True]
        stores = [p for p in ps if p["source_type"] == "store"]
        full = {d["document_id"] for d in docs if d["game_id"] == appid and d["source_type"] == "store" and d.get("description_extent") != "short_only"}
        if full:
            # Use one store snapshot, not several historical descriptions or local fallback.
            keep = max((d for d in docs if d["document_id"] in full), key=lambda d: (d["collected_at"], d["document_id"]))["document_id"]
            stores = [p for p in stores if p["document_id"] == keep]
        a = stores[:]
        if sum(len(p["text"]) for p in a) > base_chars:
            a, _ = select(stores, base_chars)
        base, base_log = select([p for p in ps if p["source_type"] in {"wiki", "official"}], base_chars)
        reviews, review_log = select([p for p in ps if p["source_type"] == "review"], review_chars, max_paragraphs=8)
        for condition, chosen, retrieval_log in [("A", a, []), ("B", base, base_log), ("C", base + reviews, base_log + review_log)]:
            if condition not in conditions:
                continue
            kinds = set(p["source_type"] for p in chosen)
            expected = {"A": {"store"}, "B": {"wiki", "official"}, "C": {"wiki", "official", "review"}}[condition]
            completeness = "complete_source_types" if expected.issubset(kinds) else "partial_missing_" + "_".join(sorted(expected - kinds))
            if not chosen:
                completeness = "empty_input"
            extent = "full" if full else "short_only_fallback" if stores else "missing"
            for repetition in range(1, config["repetitions"] + 1):
                job = freeze_job(run_dir, game, condition, chosen, config, completeness, repetition, retrieval_log)
                job.update(store_description_extent=extent if condition == "A" else None,
                           base_paragraph_ids=[p["paragraph_id"] for p in base] if condition in {"B", "C"} else [])
                jobs.append(job)
            warnings.append({"game_id": appid, "condition": condition, "source_completeness": completeness})
    import platform
    import importlib.metadata
    runtime = {"python": platform.python_version(), "packages": {name: importlib.metadata.version(name) for name in ["python-dotenv", "jsonschema", "tiktoken"]}}
    manifest = {"created_at": utcnow(), "schema_version": SCHEMA_VERSION, "config": public_settings(config), "runtime": runtime,
                "base_char_budget": base_chars, "review_char_budget": review_chars,
                "jobs": jobs, "warnings": warnings,
                "method": "Frozen per-game A/B/C; C contains exact B base plus reviews; source availability is not silently substituted."}
    write_json(run_dir / "manifest.json", manifest)
    return manifest


def verify_frozen_job(run_dir: Path, job: dict) -> tuple[dict, dict]:
    request = read_json(run_dir / "jobs" / f"{job['job_id']}.request.json")
    if digest(json.dumps(request, ensure_ascii=False, sort_keys=True)) != job["request_sha256"]:
        raise ValueError("Frozen request integrity check failed")
    payload = read_json(run_dir / "jobs" / f"{job['job_id']}.input.json")
    if json.loads(request["input"]) != payload:
        raise ValueError("Frozen payload differs from actual request")
    return request, payload
