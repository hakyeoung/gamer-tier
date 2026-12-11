from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


def digest(data: bytes | str) -> str:
    return hashlib.sha256(data.encode("utf-8") if isinstance(data, str) else data).hexdigest()


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def append_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(value, ensure_ascii=False, allow_nan=False) + "\n")


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def settings() -> dict:
    from dotenv import load_dotenv

    # Explicit process environment wins; local experiment .env wins over root .env.
    load_dotenv(ROOT / ".env", override=False)
    load_dotenv(WORKSPACE / ".env", override=False)
    def price(name):
        value = os.getenv(name, "").strip()
        return float(value) if value else None
    return {
        "api_key": os.getenv("OPENAI_API_KEY", "").strip(),
        "model": os.getenv("OPENAI_MODEL", "gpt-4.1-mini").strip(),
        "reasoning_effort": (os.getenv("OPENAI_REASONING_EFFORT", "").strip()
                             or os.getenv("PILOT_REASONING_EFFORT", "").strip() or None),
        "max_output_tokens": int(os.getenv("PILOT_MAX_OUTPUT_TOKENS", "6000")),
        "repetitions": int(os.getenv("PILOT_REPETITIONS", "1")),
        "input_price": price("PILOT_INPUT_USD_PER_MILLION"),
        "output_price": price("PILOT_OUTPUT_USD_PER_MILLION"),
        "user_agent": os.getenv("PILOT_USER_AGENT", "SteamFeaturePilot/0.1 (local research pilot)"),
    }


def public_settings(config: dict) -> dict:
    return {k: v for k, v in config.items() if k != "api_key"}


def token_count(value: str, model: str) -> tuple[int, str]:
    try:
        import tiktoken
        try:
            encoding = tiktoken.encoding_for_model(model)
        except KeyError:
            encoding = tiktoken.get_encoding("o200k_base")
        return len(encoding.encode(value)), "local_tokenizer_estimate"
    except Exception:
        # Deliberately conservative planning heuristic; not a billing count.
        return max(1, len(value.encode("utf-8"))), "utf8_bytes_conservative_estimate"
