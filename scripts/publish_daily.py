#!/usr/bin/env python3
"""Aggregate and publish all ready sections for a given date to GitHub Pages.

Usage:
  python3 scripts/publish_daily.py --date 2026-12-15 [--watch] [--dry-run]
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

from publish_section import LOCK_PATH, SITE_BASE_URL, VALID_SECTIONS, run_git, validate_payload

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
REPO_SLUG = "xuanxuan321/gitPageHtml"


def inspect_date(repo_root: Path, date_str: str) -> dict:
    date_dir = repo_root / "data" / date_str
    ready: dict[str, bool] = {}
    counts: dict[str, int] = {}
    errors: dict[str, str] = {}

    for sec in VALID_SECTIONS:
        f = date_dir / f"{sec}.json"
        if not f.is_file():
            ready[sec] = False
            continue
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
            validate_payload(sec, data)
            ready[sec] = True
            if sec == "trends":
                counts[sec] = len(data.get("items", []))
            elif sec == "x":
                counts[sec] = sum(len(s.get("picks", [])) for s in data.get("streams", []))
            elif sec == "release":
                counts[sec] = sum(len(t.get("features", [])) for t in data.get("tools", []))
        except Exception as exc:
            ready[sec] = False
            errors[sec] = str(exc)

    return {"date": date_str, "ready": ready, "counts": counts, "errors": errors}


def watch_latest_deploy() -> tuple[bool, str]:
    time.sleep(4)
    res = subprocess.run(
        ["gh", "run", "list", "--repo", REPO_SLUG, "--limit", "1", "--json", "databaseId,status,conclusion"],
        text=True,
        capture_output=True,
        check=False,
    )
    if res.returncode != 0:
        return False, f"Failed to list workflow runs: {res.stderr.strip()}"
    runs = json.loads(res.stdout or "[]")
    if not runs:
        return False, "No workflow runs found."
    run_id = str(runs[0]["databaseId"])

    watch_res = subprocess.run(
        ["gh", "run", "watch", run_id, "--repo", REPO_SLUG, "--exit-status"],
        text=True,
        capture_output=True,
        check=False,
    )
    if watch_res.returncode == 0:
        return True, f"Workflow run {run_id} deployed successfully."

    # Retry once if GitHub Pages had a transient artifact metadata glitch
    if "Fetching artifact metadata failed" in (watch_res.stdout + watch_res.stderr):
        subprocess.run(["gh", "run", "rerun", run_id, "--repo", REPO_SLUG], check=False)
        time.sleep(4)
        retry_res = subprocess.run(
            ["gh", "run", "watch", run_id, "--repo", REPO_SLUG, "--exit-status"],
            text=True,
            capture_output=True,
            check=False,
        )
        if retry_res.returncode == 0:
            return True, f"Workflow run {run_id} deployed successfully on retry."
        return False, f"Workflow run {run_id} failed on retry: {retry_res.stderr.strip()}"

    return False, f"Workflow run {run_id} failed: {watch_res.stderr.strip()}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate, index, push, and optionally watch daily brief deploy.")
    parser.add_argument("--date", required=True, help="Issue date YYYY-MM-DD (Beijing time).")
    parser.add_argument("--watch", action="store_true", help="Wait for GitHub Pages deployment to complete.")
    parser.add_argument("--dry-run", action="store_true", help="Validate files without committing or pushing.")
    args = parser.parse_args()

    if not DATE_RE.match(args.date):
        print(f"Error: --date must be YYYY-MM-DD, got {args.date!r}", file=sys.stderr)
        return 2

    repo_root = Path(__file__).resolve().parent.parent
    report = inspect_date(repo_root, args.date)
    report["url"] = f"{SITE_BASE_URL}?date={args.date}"

    if report["errors"]:
        print(json.dumps(report, ensure_ascii=False, indent=2))
        print("Error: one or more section JSON files failed validation.", file=sys.stderr)
        return 2

    if not any(report["ready"].values()):
        print(json.dumps(report, ensure_ascii=False, indent=2))
        print(f"Error: no ready section JSON files found under data/{args.date}/", file=sys.stderr)
        return 2

    if args.dry_run:
        report["status"] = "dry_run_ok"
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0

    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    with LOCK_PATH.open("w", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            run_git(repo_root, "fetch", "origin", "main")
            pull_res = run_git(repo_root, "pull", "--rebase", "--autostash", "origin", "main", check=False)
            if pull_res.returncode != 0:
                run_git(repo_root, "rebase", "--abort", check=False)
                raise RuntimeError(f"git pull --rebase failed:\n{pull_res.stdout}\n{pull_res.stderr}")

            subprocess.run(
                [sys.executable, str(repo_root / "scripts" / "generate_manifest.py")],
                cwd=repo_root,
                check=True,
            )

            files_to_add = ["data/manifest.json"]
            for sec, is_ready in report["ready"].items():
                if is_ready:
                    files_to_add.append(f"data/{args.date}/{sec}.json")
            run_git(repo_root, "add", *files_to_add)

            diff_check = run_git(repo_root, "diff", "--cached", "--quiet", check=False)
            pushed = False
            if diff_check.returncode != 0:
                ready_names = ",".join(sec for sec in VALID_SECTIONS if report["ready"][sec])
                run_git(repo_root, "commit", "-m", f"chore(brief): publish {args.date} ({ready_names})")
                run_git(repo_root, "push", "origin", "main")
                pushed = True

            report["pushed"] = pushed
            if args.watch and pushed:
                ok, msg = watch_latest_deploy()
                report["deployOk"] = ok
                report["deployMessage"] = msg
                print(json.dumps(report, ensure_ascii=False, indent=2))
                return 0 if ok else 1

            report["deployOk"] = True
            report["deployMessage"] = "No new git diff; already published." if not pushed else "Pushed to main."
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 0
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


if __name__ == "__main__":
    raise SystemExit(main())
