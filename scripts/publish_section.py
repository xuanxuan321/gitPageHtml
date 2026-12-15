#!/usr/bin/env python3
"""Concurrency-safe publisher for SIGNAL daily brief sections.

Usage:
  python3 scripts/publish_section.py --date 2026-12-15 --section trends --input /tmp/trends.json
  python3 scripts/publish_section.py --date 2026-12-15 --section x --input /tmp/x.json
  python3 scripts/publish_section.py --date 2026-12-15 --section release --input /tmp/release.json
"""

from __future__ import annotations

import argparse
import fcntl
import json
import re
import subprocess
import sys
import time
from pathlib import Path

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
VALID_SECTIONS = ("trends", "x", "release")
VALID_TREND_CATS = {"feature", "tool", "tip", "agent"}
LOCK_PATH = Path("/tmp/gitPageHtml-publish.lock")
SITE_BASE_URL = "https://xuanxuan321.github.io/gitPageHtml/"


def validate_payload(section: str, data: object) -> None:
    if not isinstance(data, dict):
        raise ValueError("Root JSON value must be an object.")

    if section == "trends":
        items = data.get("items")
        if not isinstance(items, list) or not items:
            raise ValueError("trends.json requires a non-empty 'items' array.")
        for i, item in enumerate(items, 1):
            if not isinstance(item, dict):
                raise ValueError(f"trends.items[{i}] must be an object.")
            for req in ("categoryKey", "title", "fact"):
                if not item.get(req):
                    raise ValueError(f"trends.items[{i}] missing required field '{req}'.")
            if item["categoryKey"] not in VALID_TREND_CATS:
                raise ValueError(
                    f"trends.items[{i}].categoryKey must be one of {sorted(VALID_TREND_CATS)}, got {item['categoryKey']!r}."
                )
            sources = item.get("sources")
            if not isinstance(sources, list) or not sources:
                raise ValueError(f"trends.items[{i}] must include at least one source link in 'sources'.")

    elif section == "x":
        streams = data.get("streams")
        if not isinstance(streams, list) or not streams:
            raise ValueError("x.json requires a non-empty 'streams' array.")
        for i, st in enumerate(streams, 1):
            if not isinstance(st, dict):
                raise ValueError(f"x.streams[{i}] must be an object.")
            for req in ("key", "title", "picks"):
                if req not in st:
                    raise ValueError(f"x.streams[{i}] missing required field '{req}'.")
            if not isinstance(st["picks"], list):
                raise ValueError(f"x.streams[{i}].picks must be an array.")

    elif section == "release":
        tools = data.get("tools")
        if not isinstance(tools, list) or not tools:
            raise ValueError("release.json requires a non-empty 'tools' array.")
        for i, tool in enumerate(tools, 1):
            if not isinstance(tool, dict):
                raise ValueError(f"release.tools[{i}] must be an object.")
            for req in ("key", "name", "from", "to", "features"):
                if req not in tool:
                    raise ValueError(f"release.tools[{i}] missing required field '{req}'.")
            if not isinstance(tool["features"], list):
                raise ValueError(f"release.tools[{i}].features must be an array.")


def run_git(repo_root: Path, *args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=repo_root,
        text=True,
        capture_output=True,
        check=check,
    )


def sync_with_remote(repo_root: Path) -> None:
    run_git(repo_root, "fetch", "origin", "main")
    res = run_git(repo_root, "pull", "--rebase", "--autostash", "origin", "main", check=False)
    if res.returncode != 0:
        # Abort any half-finished rebase before surfacing the error
        run_git(repo_root, "rebase", "--abort", check=False)
        raise RuntimeError(f"git pull --rebase failed:\n{res.stdout}\n{res.stderr}")


def write_and_regenerate(repo_root: Path, date_str: str, section: str, payload: dict) -> Path:
    target_dir = repo_root / "data" / date_str
    target_dir.mkdir(parents=True, exist_ok=True)
    target_file = target_dir / f"{section}.json"
    tmp_file = target_dir / f".{section}.json.tmp"
    tmp_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp_file.replace(target_file)

    subprocess.run(
        [sys.executable, str(repo_root / "scripts" / "generate_manifest.py")],
        cwd=repo_root,
        check=True,
    )
    return target_file


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate, save, index, and push a daily brief section.")
    parser.add_argument("--date", required=True, help="Issue date in YYYY-MM-DD (Beijing time).")
    parser.add_argument("--section", required=True, choices=VALID_SECTIONS, help="Section name: trends, x, or release.")
    parser.add_argument("--input", required=True, help="Path to the JSON file to publish.")
    parser.add_argument("--dry-run", action="store_true", help="Validate JSON only without modifying git or pushing.")
    args = parser.parse_args()

    if not DATE_RE.match(args.date):
        print(f"Error: --date must be YYYY-MM-DD, got {args.date!r}", file=sys.stderr)
        return 2

    input_path = Path(args.input).expanduser().resolve()
    if not input_path.is_file():
        print(f"Error: input file not found: {input_path}", file=sys.stderr)
        return 2

    try:
        payload = json.loads(input_path.read_text(encoding="utf-8"))
    except Exception as exc:
        print(f"Error: failed to parse JSON from {input_path}: {exc}", file=sys.stderr)
        return 2

    payload.setdefault("date", args.date)
    try:
        validate_payload(args.section, payload)
    except ValueError as exc:
        print(f"Validation error: {exc}", file=sys.stderr)
        return 2

    if args.dry_run:
        print(f"Dry-run OK: {args.date}/{args.section}.json passed schema validation.")
        return 0

    repo_root = Path(__file__).resolve().parent.parent
    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)

    with LOCK_PATH.open("w", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            max_attempts = 5
            for attempt in range(1, max_attempts + 1):
                sync_with_remote(repo_root)
                target_file = write_and_regenerate(repo_root, args.date, args.section, payload)

                rel_target = str(target_file.relative_to(repo_root))
                run_git(repo_root, "add", rel_target, "data/manifest.json")

                diff_check = run_git(repo_root, "diff", "--cached", "--quiet", check=False)
                if diff_check.returncode == 0:
                    print(f"No changes detected for {rel_target}; already up to date.")
                    print(f"URL: {SITE_BASE_URL}?date={args.date}")
                    return 0

                commit_msg = f"chore(brief): publish {args.date} {args.section}"
                run_git(repo_root, "commit", "-m", commit_msg)

                push_res = run_git(repo_root, "push", "origin", "main", check=False)
                if push_res.returncode == 0:
                    print(f"Published {rel_target} successfully.")
                    print(f"URL: {SITE_BASE_URL}?date={args.date}")
                    return 0

                print(
                    f"Push attempt {attempt}/{max_attempts} failed, retrying after rebase...\n{push_res.stderr.strip()}",
                    file=sys.stderr,
                )
                # Reset local commit softly so next attempt cleanly rebases onto new remote HEAD
                run_git(repo_root, "reset", "--hard", "origin/main")
                time.sleep(min(2 * attempt, 8))

            print("Error: failed to push after maximum retry attempts.", file=sys.stderr)
            return 1
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


if __name__ == "__main__":
    raise SystemExit(main())
