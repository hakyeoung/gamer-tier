from __future__ import annotations

import json
import re
from html.parser import HTMLParser
from pathlib import Path

from .common import digest, read_json, read_jsonl, utcnow, write_json


class TextParser(HTMLParser):
    """Keep table cells, headings and image alt text (including DLC/version labels)."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "nav", "noscript"}:
            self.skip += 1
        if not self.skip:
            if tag in {"p", "div", "li", "tr", "h1", "h2", "h3", "h4", "br", "table"}:
                self.parts.append("\n\n")
            if tag in {"td", "th"}:
                self.parts.append(" | ")
            if tag == "img":
                self.parts.append(" " + dict(attrs).get("alt", "") + " ")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "nav", "noscript"} and self.skip:
            self.skip -= 1
        elif not self.skip and tag in {"p", "li", "tr", "h1", "h2", "h3", "h4"}:
            self.parts.append("\n\n")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def normalize(raw: bytes, input_format: str) -> str:
    value = raw.decode("utf-8-sig", errors="strict")
    if input_format == "html":
        # Steam announcements mix HTML with documented community BBCode.
        value = re.sub(r"\[img\].*?\[/img\]", "", value, flags=re.I | re.S)
        value = re.sub(r"\[/?(?:p|h[1-6]|list|olist)(?:=[^\]]*)?\]|\[/?\*\]", "<br><br>", value, flags=re.I)
        value = re.sub(r"\[/?(?:b|i|u|strike|url|quote|code)(?:=[^\]]*)?\]", "", value, flags=re.I)
        parser = TextParser()
        parser.feed(value)
        value = "".join(parser.parts)
    elif input_format != "text":
        raise ValueError("input_format must be text or html; use adapter for JSON")
    return "\n\n".join(re.sub(r"\s+", " ", p).strip() for p in re.split(r"\n\s*\n", value) if p.strip())


def paragraphize(text: str, document_id: str, max_chars: int = 2400) -> list[dict]:
    # Keep neighboring context rather than embedding isolated table rows.
    units = text.split("\n\n")
    chunks, current = [], ""
    for unit in units:
        while len(unit) > max_chars:
            if current:
                chunks.append(current)
                current = ""
            split = unit.rfind(" ", 0, max_chars)
            split = split if split > max_chars // 2 else max_chars
            chunks.append(unit[:split])
            unit = unit[split:].lstrip()
        if current and len(current) + len(unit) + 2 > max_chars:
            chunks.append(current)
            current = ""
        current = current + "\n\n" + unit if current else unit
    if current:
        chunks.append(current)
    return [{"paragraph_id": f"{document_id}:p{i:04d}", "document_id": document_id,
             "ordinal": i, "text": chunk, "text_sha256": digest(chunk)}
            for i, chunk in enumerate(chunks)]


def save_document(data_dir: Path, raw: bytes, metadata: dict, text: str | None = None) -> dict:
    required = {"game_id", "source_type", "url", "title", "game_version", "dlc", "mode",
                "language", "license", "access_basis", "policy_url", "external_llm_allowed"}
    missing = required - metadata.keys()
    if missing:
        raise ValueError("Missing document metadata: " + ", ".join(sorted(missing)))
    if metadata["source_type"] not in {"store", "wiki", "official", "review"}:
        raise ValueError("Unsupported source_type")
    raw_sha = digest(raw)
    document_id = "d-" + digest(f"{metadata['game_id']}|{metadata['source_type']}|{metadata['url']}|{raw_sha}")[:24]
    target = data_dir / "documents" / document_id
    target.mkdir(parents=True, exist_ok=True)
    if (target / "metadata.json").exists():
        return read_json(target / "metadata.json")
    (target / "raw.bin").write_bytes(raw)
    normalized = text if text is not None else normalize(raw, metadata.get("input_format", "text"))
    normalized = normalized.replace("\r\n", "\n").replace("\r", "\n")
    (target / "normalized.md").write_text(normalized, encoding="utf-8", newline="\n")
    paragraphs = paragraphize(normalized, document_id)
    record = {**metadata, "document_id": document_id, "collected_at": metadata.get("collected_at", utcnow()),
              "raw_sha256": raw_sha, "normalized_sha256": digest(normalized),
              "normalizer_version": "html-bbcode-v3-lf", "paragraph_count": len(paragraphs),
              "published_at": metadata.get("published_at"), "revision_id": metadata.get("revision_id")}
    write_json(target / "metadata.json", record)
    write_json(target / "paragraphs.json", paragraphs)
    return record


def rebuild_normalization(data_dir: Path) -> dict:
    """Replay stored source adapters; never modify raw originals or frozen run inputs."""
    updated = 0
    for path in sorted((data_dir / "documents").glob("*/metadata.json")):
        meta = read_json(path)
        raw = (path.parent / "raw.bin").read_bytes()
        if digest(raw) != meta["raw_sha256"]:
            raise ValueError("Raw document integrity failure; cannot normalize")
        method = meta.get("acquisition_method")
        kind = meta["source_type"]
        if kind == "review" and method == "local_csv":
            text = json.loads(raw)["review_text"]
        elif kind == "store" and method == "automatic":
            data = json.loads(raw)[str(meta["game_id"])]["data"]
            html = "<h2>Short description</h2>" + data.get("short_description", "") + "<h2>About this game</h2>" + data.get("about_the_game", data.get("detailed_description", ""))
            text = normalize(html.encode("utf-8"), "html")
        elif kind == "official" and method == "automatic":
            text = normalize(json.loads(raw).get("contents", "").encode("utf-8"), "html")
        else:
            text = normalize(raw, meta.get("input_format", "text"))
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        (path.parent / "normalized.md").write_text(text, encoding="utf-8", newline="\n")
        paragraphs = paragraphize(text, meta["document_id"])
        meta.update(normalized_sha256=digest(text), normalizer_version="html-bbcode-v3-lf", paragraph_count=len(paragraphs))
        write_json(path, meta)
        write_json(path.parent / "paragraphs.json", paragraphs)
        updated += 1
    return {"documents_normalized": updated, "raw_originals_modified": False}


def load_corpus(data_dir: Path) -> tuple[list[dict], list[dict]]:
    documents, paragraphs = [], []
    for path in sorted((data_dir / "documents").glob("*/metadata.json")):
        doc = read_json(path)
        raw = (path.parent / "raw.bin").read_bytes()
        text = (path.parent / "normalized.md").read_text(encoding="utf-8")
        if digest(raw) != doc["raw_sha256"] or digest(text) != doc["normalized_sha256"]:
            raise ValueError(f"Corpus integrity check failed for {doc['document_id']}")
        ps = read_json(path.parent / "paragraphs.json")
        if ps != paragraphize(text, doc["document_id"]):
            raise ValueError(f"Paragraph integrity check failed for {doc['document_id']}")
        documents.append(doc)
        paragraphs.extend({**p, "game_id": doc["game_id"], "source_type": doc["source_type"],
                           "external_llm_allowed": doc["external_llm_allowed"],
                           "source_url": doc["url"], "title": doc["title"],
                           "game_version": doc["game_version"], "dlc": doc["dlc"],
                           "mode": doc["mode"], "published_at": doc["published_at"]} for p in ps)
    return documents, paragraphs


def validate_source_url(value: str) -> None:
    from urllib.parse import urlsplit, parse_qsl
    url = urlsplit(value)
    sensitive = {"key", "api_key", "apikey", "token", "access_token", "password", "secret"}
    if url.scheme != "https" or not url.netloc or url.username or url.password or any(k.lower() in sensitive for k, _ in parse_qsl(url.query)):
        raise ValueError("Use a canonical HTTPS source URL without credentials or secret query parameters; revision/oldid parameters are allowed")


def import_document(data_dir: Path, source_path: Path, metadata_path: Path) -> dict:
    meta = read_json(metadata_path)
    if meta.get("permission_confirmed") is not True or not meta.get("access_basis") or not meta.get("license"):
        raise ValueError("Manual import requires permission_confirmed=true and actual access_basis/license")
    from datetime import datetime
    try:
        stamp = datetime.fromisoformat(meta["collected_at"])
        if stamp.tzinfo is None:
            raise ValueError()
    except (KeyError, ValueError):
        raise ValueError("collected_at must be the actual ISO timestamp with timezone") from None
    validate_source_url(meta["url"])
    for field in ["license", "access_basis", "title"]:
        if "REPLACE" in meta[field]:
            raise ValueError("Replace template metadata before importing")
    meta["acquisition_method"] = "manual_import"
    return save_document(data_dir, source_path.read_bytes(), meta)
