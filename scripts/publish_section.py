#!/usr/bin/env python3
"""Three-way rendezvous barrier publisher for SIGNAL daily AI brief.

Each of the 3 scheduled tasks (track-ai-trends, x, release-track) runs at 08:00
and invokes this script when it finishes writing its section JSON:

  python3 /Users/shaojianheng/code/gitPageHtml/scripts/publish_section.py \
    --date YYYY-MM-DD \
    --section <trends|x|release> \
    --input <path-to-json>

Behavior under an exclusive file lock (/tmp/gitPageHtml-publish.lock):
  1. Validates the incoming JSON against the section schema and atomically saves
     it to data/<YYYY-MM-DD>/<section>.json.
  2. Checks whether all 3 sections (trends, x, release) for that date now exist
     and are valid.
  3. - If fewer than 3 are ready: returns JSON with allReady=false, shouldNotify=false.
       No git push or notification happens yet.
     - If all 3 are ready: pulls origin/main, regenerates data/manifest.json,
       commits all 3 section files + manifest.json, pushes to origin/main, and
       watches GitHub Actions Pages deployment until success (with 1 auto-retry
       on transient GitHub artifact glitches).
     - Uses an atomic marker under ~/.gemini/antigravity/scratch/signal_notified/
       so ONLY the first transition to 3/3 ready returns shouldNotify=true.
       Subsequent updates on the same date still deploy silently without
       sending duplicate notifications (unless --force-notify is passed).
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
MARKER_DIR = Path.home() / ".gemini" / "antigravity" / "scratch" / "signal_notified"
SITE_BASE_URL = "https://xuanxuan321.github.io/gitPageHtml/"
REPO_SLUG = "xuanxuan321/gitPageHtml"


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


def inspect_date(repo_root: Path, date_str: str) -> tuple[dict[str, bool], dict[str, int]]:
    date_dir = repo_root / "data" / date_str
    ready: dict[str, bool] = {}
    counts: dict[str, int] = {}

    for sec in VALID_SECTIONS:
        f = date_dir / f"{sec}.json"
        if not f.is_file():
            ready[sec] = False
            continue
        try:
            payload = json.loads(f.read_text(encoding="utf-8"))
            validate_payload(sec, payload)
            ready[sec] = True
            if sec == "trends":
                counts[sec] = len(payload.get("items", []))
            elif sec == "x":
                counts[sec] = sum(len(s.get("picks", [])) for s in payload.get("streams", []))
            elif sec == "release":
                counts[sec] = sum(len(t.get("features", [])) for t in payload.get("tools", []))
        except Exception:
            ready[sec] = False

    return ready, counts


def watch_latest_deploy() -> tuple[bool, str]:
    time.sleep(4)
    res = subprocess.run(
        ["gh", "run", "list", "--repo", REPO_SLUG, "--limit", "1", "--json", "databaseId"],
        text=True,
        capture_output=True,
        check=False,
    )
    if res.returncode != 0:
        return False, f"Failed to query GitHub Actions runs: {res.stderr.strip()}"
    runs = json.loads(res.stdout or "[]")
    if not runs:
        return False, "No workflow run found."
    run_id = str(runs[0]["databaseId"])

    watch_res = subprocess.run(
        ["gh", "run", "watch", run_id, "--repo", REPO_SLUG, "--exit-status"],
        text=True,
        capture_output=True,
        check=False,
    )
    if watch_res.returncode == 0:
        return True, f"Workflow run {run_id} deployed successfully."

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
    parser = argparse.ArgumentParser(description="Rendezvous barrier publisher for SIGNAL daily brief.")
    parser.add_argument("--date", required=True, help="Issue date YYYY-MM-DD (Beijing time).")
    parser.add_argument("--section", required=True, choices=VALID_SECTIONS, help="Section: trends, x, or release.")
    parser.add_argument("--input", required=True, help="Path to section JSON file.")
    parser.add_argument("--no-watch", action="store_true", help="Do not wait for GitHub Pages deploy after push.")
    parser.add_argument("--dry-run", action="store_true", help="Validate JSON only without modifying files or git.")
    parser.add_argument("--force-notify", action="store_true", help="Ignore prior notification marker for this date.")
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
        print(json.dumps({"status": "dry_run_ok", "date": args.date, "section": args.section}, ensure_ascii=False))
        return 0

    repo_root = Path(__file__).resolve().parent.parent
    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    MARKER_DIR.mkdir(parents=True, exist_ok=True)

    with LOCK_PATH.open("w", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            # 1. Atomically write this section JSON
            target_dir = repo_root / "data" / args.date
            target_dir.mkdir(parents=True, exist_ok=True)
            target_file = target_dir / f"{args.section}.json"
            tmp_file = target_dir / f".{args.section}.json.tmp"
            tmp_file.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            tmp_file.replace(target_file)

            # 2. Inspect barrier status (are all 3 sections ready?)
            ready, counts = inspect_date(repo_root, args.date)
            ready_list = [s for s in VALID_SECTIONS if ready[s]]
            missing_list = [s for s in VALID_SECTIONS if not ready[s]]
            all_ready = len(missing_list) == 0
            url = f"{SITE_BASE_URL}?date={args.date}"

            if not all_ready:
                result = {
                    "date": args.date,
                    "section": args.section,
                    "allReady": False,
                    "ready": ready_list,
                    "missing": missing_list,
                    "counts": counts,
                    "deployed": False,
                    "shouldNotify": False,
                    "url": url,
                    "message": f"Saved {args.section}.json ({len(ready_list)}/3 ready). Waiting for: {', '.join(missing_list)}.",
                }
                print(json.dumps(result, ensure_ascii=False, indent=2))
                return 0

            # 3. All 3 sections are ready! Pull, generate manifest, commit & push.
            # Retry safely using soft reset if push races with remote.
            pushed = False
            push_msg = ""
            push_ok = False
            for attempt in range(1, 5):
                run_git(repo_root, "fetch", "origin", "main")
                pull_res = run_git(repo_root, "pull", "--rebase", "--autostash", "origin", "main", check=False)
                if pull_res.returncode != 0:
                    run_git(repo_root, "rebase", "--abort", check=False)
                    push_msg = f"git pull --rebase failed: {pull_res.stderr.strip()}"
                    break

                subprocess.run(
                    [sys.executable, str(repo_root / "scripts" / "generate_manifest.py")],
                    cwd=repo_root,
                    check=True,
                    capture_output=True,
                    text=True,
                )

                files_to_add = [
                    "data/manifest.json",
                    *(f"data/{args.date}/{sec}.json" for sec in VALID_SECTIONS),
                ]
                run_git(repo_root, "add", *files_to_add)

                diff_check = run_git(repo_root, "diff", "--cached", "--quiet", check=False)
                if diff_check.returncode == 0:
                    push_ok = True
                    pushed = False
                    push_msg = "All 3 sections already committed and pushed."
                    break

                run_git(repo_root, "commit", "-m", f"chore(brief): assemble and publish {args.date} (3/3)")
                push_res = run_git(repo_root, "push", "origin", "main", check=False)
                if push_res.returncode == 0:
                    push_ok = True
                    pushed = True
                    push_msg = "Assembled 3/3 sections and pushed to origin/main."
                    break

                # Undo local commit while keeping files intact, then retry rebase+push
                run_git(repo_root, "reset", "--mixed", "HEAD~1", check=False)
                push_msg = f"Push attempt {attempt} failed: {push_res.stderr.strip()}"
                time.sleep(min(2 * attempt, 6))

            if not push_ok:
                result = {
                    "date": args.date,
                    "section": args.section,
                    "allReady": True,
                    "ready": ready_list,
                    "missing": [],
                    "counts": counts,
                    "deployed": False,
                    "shouldNotify": False,
                    "url": url,
                    "error": push_msg,
                }
                print(json.dumps(result, ensure_ascii=False, indent=2))
                return 1

            deploy_ok = True
            deploy_msg = push_msg
            if pushed and not args.no_watch:
                deploy_ok, deploy_msg = watch_latest_deploy()

            marker_file = MARKER_DIR / f"{args.date}.notified"
            already_notified = marker_file.is_file()
            should_notify = deploy_ok and (args.force_notify or not already_notified)
            if should_notify:
                marker_file.write_text(
                    json.dumps(
                        {
                            "date": args.date,
                            "triggeredBy": args.section,
                            "counts": counts,
                            "url": url,
                        },
                        ensure_ascii=False,
                        indent=2,
                    )
                    + "\n",
                    encoding="utf-8",
                )

            result = {
                "date": args.date,
                "section": args.section,
                "allReady": True,
                "ready": ready_list,
                "missing": [],
                "counts": counts,
                "pushed": pushed,
                "deployed": deploy_ok,
                "deployMessage": deploy_msg,
                "shouldNotify": should_notify,
                "alreadyNotified": already_notified,
                "url": url,
            }
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0 if deploy_ok else 1
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


if __name__ == "__main__":
    raise SystemExit(main())
