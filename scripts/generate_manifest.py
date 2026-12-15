#!/usr/bin/env python3
"""Scan data/YYYY-MM-DD/*.json and generate data/manifest.json."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

DATE_DIR_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
SECTIONS = ("trends", "x", "release")


def load_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def main() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    data_root = repo_root / "data"
    data_root.mkdir(parents=True, exist_ok=True)

    date_entries: list[dict] = []
    for child in sorted(data_root.iterdir(), key=lambda p: p.name):
        if not child.is_dir() or not DATE_DIR_RE.match(child.name):
            continue

        sections: dict[str, bool] = {}
        counts: dict[str, int] = {}
        has_any = False

        for sec in SECTIONS:
            sec_file = child / f"{sec}.json"
            if not sec_file.is_file():
                sections[sec] = False
                continue
            payload = load_json(sec_file)
            if payload is None:
                sections[sec] = False
                continue
            sections[sec] = True
            has_any = True

            if sec == "trends":
                counts["trends"] = len(payload.get("items", []))
            elif sec == "x":
                counts["x"] = sum(len(s.get("picks", [])) for s in payload.get("streams", []))
            elif sec == "release":
                counts["release"] = sum(len(t.get("features", [])) for t in payload.get("tools", []))

        if has_any:
            date_entries.append(
                {
                    "date": child.name,
                    "sections": sections,
                    "counts": counts,
                }
            )

    manifest = {
        "schemaVersion": 1,
        "latest": date_entries[-1]["date"] if date_entries else None,
        "totalIssues": len(date_entries),
        "updatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dates": date_entries,
    }

    manifest_path = data_root / "manifest.json"
    # Keep deterministic content unless dates/latest/counts actually changed
    if manifest_path.is_file():
        old = load_json(manifest_path) or {}
        if (
            old.get("latest") == manifest["latest"]
            and old.get("totalIssues") == manifest["totalIssues"]
            and old.get("dates") == manifest["dates"]
        ):
            print("data/manifest.json is already up to date.")
            return

    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Generated data/manifest.json with {len(date_entries)} issue(s). Latest: {manifest['latest']}")


if __name__ == "__main__":
    main()
