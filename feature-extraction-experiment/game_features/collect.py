from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import urllib.robotparser
from datetime import datetime, timezone
from pathlib import Path

from .common import append_json, digest, read_jsonl, utcnow, write_json
from .corpus import normalize, save_document

STEAM_POLICY = "https://steamcommunity.com/dev/apiterms"
NEWS_POLICY = "https://partner.steamgames.com/doc/webapi/ISteamNews"
WIKI_CANDIDATES = {
    250900: ["https://bindingofisaacrebirth.wiki.gg/wiki/Items", "https://bindingofisaacrebirth.wiki.gg/wiki/Tear_Effects"],
    1145360: ["https://hades.fandom.com/wiki/Boons", "https://hades.fandom.com/wiki/Daedalus_Hammer"],
}


class FetchError(RuntimeError):
    pass


class SameHostRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl).scheme != "https" or urllib.parse.urlsplit(newurl).netloc != urllib.parse.urlsplit(req.full_url).netloc:
            raise FetchError("Cross-host redirect requires separate policy review")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class Fetcher:
    """No browser spoofing, proxy fallback, CAPTCHA bypass or retry after access denial."""
    def __init__(self, data_dir: Path, user_agent: str, delay: float = 1.0):
        self.data_dir, self.user_agent, self.delay = data_dir, user_agent, delay
        self.robots = {}
        self.last_request = 0.0
        self.opener = urllib.request.build_opener(SameHostRedirect())

    def _get(self, url: str) -> tuple[bytes, str]:
        parsed = urllib.parse.urlsplit(url)
        if parsed.scheme != "https" or parsed.username or parsed.password:
            raise FetchError("Only HTTPS URLs without credentials are supported")
        time.sleep(max(0, self.delay - (time.monotonic() - self.last_request)))
        self.last_request = time.monotonic()
        request = urllib.request.Request(url, headers={"User-Agent": self.user_agent})
        try:
            with self.opener.open(request, timeout=25) as response:
                if urllib.parse.urlsplit(response.geturl()).netloc != parsed.netloc:
                    raise FetchError("Cross-host redirect requires separate policy review")
                raw = response.read(12_000_001)
                if len(raw) > 12_000_000:
                    raise FetchError("Document exceeds 12 MB limit")
                return raw, response.headers.get("Content-Type", "")
        except urllib.error.HTTPError as exc:
            raise FetchError(f"HTTP {exc.code}; no access-control bypass attempted") from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise FetchError(f"Network failure ({type(exc).__name__})") from None

    def get(self, url: str, documented_api: bool = False) -> tuple[bytes, str]:
        if not documented_api:
            parsed = urllib.parse.urlsplit(url)
            origin = f"{parsed.scheme}://{parsed.netloc}"
            if origin not in self.robots:
                raw, _ = self._get(origin + "/robots.txt")
                self.snapshot(raw, {"kind": "robots_policy", "url": origin + "/robots.txt", "at": utcnow()})
                parser = urllib.robotparser.RobotFileParser()
                parser.parse(raw.decode("utf-8", errors="replace").splitlines())
                self.robots[origin] = parser
            parser = self.robots[origin]
            if not parser.can_fetch(self.user_agent, url):
                raise FetchError("robots.txt disallows this user agent/path")
            crawl_delay = parser.crawl_delay(self.user_agent) or parser.crawl_delay("*")
            if crawl_delay:
                time.sleep(max(0, crawl_delay - (time.monotonic() - self.last_request)))
        return self._get(url)

    def snapshot(self, raw: bytes, metadata: dict) -> str:
        sha = digest(raw)
        folder = self.data_dir / "responses" / sha
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "raw.bin").write_bytes(raw)
        write_json(folder / "metadata.json", {**metadata, "sha256": sha})
        return sha


def base_meta(game_id: int, kind: str, url: str, title: str, policy: str, access: str) -> dict:
    return {"game_id": game_id, "source_type": kind, "url": url, "title": title,
            "game_version": "unknown", "dlc": "unknown", "mode": "unknown", "language": "en",
            "license": "Publisher/author copyrighted content; retained locally for requested analysis, no republication license asserted",
            "policy_url": policy, "access_basis": access, "external_llm_allowed": True,
            "acquisition_method": "automatic", "input_format": "text"}


def collect_remote(data_dir: Path, games: list[dict], config: dict) -> list[dict]:
    fetcher = Fetcher(data_dir, config["user_agent"])
    events = []
    def event(**kw):
        entry = {"at": utcnow(), **kw}
        append_json(data_dir / "collection_events.jsonl", entry)
        events.append(entry)
    for game in games:
        appid = game["appid"]
        for url in WIKI_CANDIDATES.get(appid, []):
            event(game_id=appid, source_type="wiki", url=url, stage="collection", status="blocked_policy",
                  reason="External research harvesting permission not established. API availability is not permission. Use allowed export/manual import after confirming rights.",
                  policy_url="https://support.wiki.gg/wiki/New_Wiki" if "wiki.gg" in url else "https://www.fandom.com/terms-of-use")
        store_url = f"https://store.steampowered.com/api/appdetails?appids={appid}&l=english"
        try:
            raw, _ = fetcher.get(store_url)
            sha = fetcher.snapshot(raw, {"url": store_url, "at": utcnow(), "kind": "store_response"})
            payload = json.loads(raw)
            if payload.get(str(appid), {}).get("success") is not True:
                raise FetchError("Store returned success=false")
            data = payload[str(appid)]["data"]
            html = "<h2>Short description</h2>" + data.get("short_description", "") + "<h2>About this game</h2>" + data.get("about_the_game", data.get("detailed_description", ""))
            text = normalize(html.encode("utf-8"), "html")
            if not text.strip():
                raise FetchError("Store description is empty")
            meta = base_meta(appid, "store", f"https://store.steampowered.com/app/{appid}/", game["name"] + " store description", STEAM_POLICY, "Public store text; robots checked; endpoint compatibility not guaranteed")
            meta["response_sha256"] = sha
            save_document(data_dir, raw, meta, text)
            event(game_id=appid, source_type="store", status="collected", stage="collection", response_sha256=sha)
        except (FetchError, ValueError, KeyError, UnicodeError) as exc:
            event(game_id=appid, source_type="store", status="failed", stage="collection", reason=str(exc)[:350])
        news_url = f"https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid={appid}&count=100&maxlength=0&feeds=steam_community_announcements"
        try:
            raw, _ = fetcher.get(news_url, documented_api=True)
            sha = fetcher.snapshot(raw, {"url": news_url, "at": utcnow(), "kind": "official_news_response"})
            items = json.loads(raw).get("appnews", {}).get("newsitems", [])
            saved, excluded = 0, []
            for item in items:
                # Steam marks its own CDN announcement redirect as external too.
                # Trust the explicitly selected developer feed, not that boolean.
                if item.get("feedname") != "steam_community_announcements":
                    continue
                title = item.get("title", "")
                if (appid == 1145360 and re.search(r"\bHades\s*(II|2)\b", title, re.I)) or (appid == 250900 and re.search(r"\bMewgenics\b", title, re.I)):
                    excluded.append({"title": title, "reason": "explicit_other_game_title"})
                    continue
                text = normalize(item.get("contents", "").encode("utf-8"), "html")
                if not text.strip():
                    continue
                meta = base_meta(appid, "official", item["url"], item.get("title", "Announcement"), NEWS_POLICY, "Documented Steam news API; developer announcement feed only; no third-party feeds")
                meta["published_at"] = datetime.fromtimestamp(item["date"], timezone.utc).isoformat()
                meta["response_sha256"] = sha
                save_document(data_dir, json.dumps(item, ensure_ascii=False).encode("utf-8"), meta, text)
                saved += 1
            event(game_id=appid, source_type="official", status="collected" if saved else "empty", stage="collection", documents=saved, response_sha256=sha,
                  excluded_announcements=excluded,
                  reason="Recent bounded announcement window; not a complete history. Game version/DLC not inferred; cross-promotion may remain and needs scope review.")
        except (FetchError, ValueError, KeyError, UnicodeError) as exc:
            event(game_id=appid, source_type="official", status="failed", stage="collection", reason=str(exc)[:350])
    return events


def collect_reviewed(data_dir: Path, manifest_path: Path, config: dict) -> list[dict]:
    """Explicitly reviewed permission registry, not a command-line policy bypass."""
    from .common import read_json
    entries = read_json(manifest_path)
    if not isinstance(entries, list):
        raise ValueError("Reviewed source manifest must be a list of source metadata objects")
    fetcher, events = Fetcher(data_dir, config["user_agent"]), []
    for meta in entries:
        if meta.get("permission_confirmed") is not True or not meta.get("access_basis") or not meta.get("license") or not meta.get("policy_url"):
            raise ValueError("Each reviewed source requires permission_confirmed=true, access_basis, policy_url and license; default wiki policies remain blocked")
        if meta.get("source_type") not in {"wiki", "official"}:
            raise ValueError("Reviewed web sources must be wiki or official")
        from .corpus import validate_source_url
        validate_source_url(meta["url"])
        try:
            raw, _ = fetcher.get(meta["url"])
            document = save_document(data_dir, raw, {**meta, "collected_at": utcnow(), "acquisition_method": "reviewed_web_collection"})
            event = {"at": utcnow(), "status": "collected", "stage": "collection", "document_id": document["document_id"], "url": meta["url"], "game_id": meta["game_id"], "source_type": meta["source_type"]}
        except (FetchError, UnicodeError, ValueError) as exc:
            event = {"at": utcnow(), "status": "failed", "stage": "collection", "reason": str(exc)[:350], "game_id": meta["game_id"], "source_type": meta["source_type"]}
        append_json(data_dir / "collection_events.jsonl", event)
        events.append(event)
    return events


def collect_local(data_dir: Path, games: list[dict], reviews: Path, applications: Path) -> dict:
    ids = {game["appid"] for game in games}
    counts = {str(appid): {"all": 0, "english": 0, "nonempty_english": 0} for appid in ids}
    csv.field_size_limit(20_000_000)
    if applications.exists():
        with applications.open(encoding="utf-8-sig", newline="") as stream:
            for row in csv.DictReader(stream):
                if row.get("appid", "").isdigit() and int(row["appid"]) in ids and row.get("short_description", "").strip():
                    appid = int(row["appid"])
                    # Explicit fallback only: A is flagged as short-only, never a full store description.
                    meta = base_meta(appid, "store", f"https://store.steampowered.com/app/{appid}/#local-short", row["name"] + " LOCAL short description", STEAM_POLICY, "Existing local CSV; original acquisition provenance incomplete")
                    meta.update({"acquisition_method": "local_csv", "source_path": str(applications), "description_extent": "short_only", "source_acquired_at": "unknown", "dataset_updated_at": row.get("updated_at")})
                    save_document(data_dir, row["short_description"].encode("utf-8"), meta)
    if not reviews.exists():
        raise ValueError("Review CSV does not exist")
    with reviews.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            if not row.get("appid", "").isdigit() or int(row["appid"]) not in ids:
                continue
            appid = int(row["appid"])
            counts[str(appid)]["all"] += 1
            if row.get("language") != "english":
                continue
            counts[str(appid)]["english"] += 1
            if not row.get("review_text", "").strip():
                continue
            counts[str(appid)]["nonempty_english"] += 1
            # Preserve original review text and relevant metadata, exclude SteamID/author profile.
            selected = {key: row.get(key) for key in ["recommendationid", "appid", "language", "review_text", "timestamp_created", "timestamp_updated", "voted_up"]}
            meta = base_meta(appid, "review", f"https://steamcommunity.com/recommended/{row['recommendationid']}/", "Steam review " + row["recommendationid"], "https://partner.steamgames.com/doc/store/getreviews", "Existing local CSV; original collector/license not established; no claim of redistribution rights")
            meta.update({"acquisition_method": "local_csv", "source_path": str(reviews), "source_acquired_at": "unknown", "review_id": row["recommendationid"], "voted_up": row.get("voted_up"), "review_updated_timestamp": row.get("timestamp_updated")})
            try:
                meta["published_at"] = datetime.fromtimestamp(int(float(row["timestamp_created"])), timezone.utc).isoformat()
            except (ValueError, TypeError, OverflowError):
                meta["published_at"] = None
            save_document(data_dir, json.dumps(selected, ensure_ascii=False).encode("utf-8"), meta, row["review_text"])
    sha = hashlib.sha256()
    with reviews.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(block)
    summary = {"at": utcnow(), "reviews_sha256": sha.hexdigest(), "counts": counts,
               "review_quality": "Not judged: language/nonempty counts are not system-fact quality labels",
               "source_acquired_at": "unknown; ingestion timestamp is NOT original collection time"}
    write_json(data_dir / "local_summary.json", summary)
    return summary
