"""Command entry point and owner-only JSON report output.

Exit 0 means the report was written in full; whether anything changed or failed is in the report, never in the
exit code. Exit 2 means there is no usable report.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
import tempfile
from dataclasses import replace

from .captures import FileCapture
from .collector import AREAS, collect, digest, merge_reports
from .config import load_config
from .gradescope import Gradescope
from .model import ReadError
from .pages import RenderedPageReader
from .snapshots import Snapshots
from .store import Courses
from .transport import Brightspace


def write_report(path: str, text: str) -> None:
    destination = Path(path)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=destination.parent,
                                     prefix=".collector-", delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        except BaseException:
            temporary.unlink()
            raise
    try:
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", help="private collector.json override")
    parser.add_argument("--areas", nargs="+", help="space- or comma-separated subset, default: all eight")
    parser.add_argument("--course", action="append", help="restrict to these configured course slugs")
    parser.add_argument("--dry-run", action="store_true", help="read and compare, never write to courses service")
    parser.add_argument("--report", help="write JSON here and print only the human summary to stdout")
    parser.add_argument("--captures", help="directory of rendered list captures from DSH's courses_capture_pages "
                        "(default: $DSH_HOME/data/courses/captures)")
    parser.add_argument("--capture-max-age-minutes", type=int, default=120,
                        help="older captures count as missing and are listed in pages_needed (default: 120)")
    parser.add_argument("--merge-report", action="store_true",
                        help="fold this narrower rerun into the existing --report instead of replacing it")
    parser.add_argument("--snapshots", help="platform snapshot store (default: $DSH_HOME/data/courses/snapshots; "
                        "a dry run uses its dry-run/ subdirectory)")
    parser.add_argument("--ack", nargs="+", metavar="KEY",
                        help="remove handled changes from to_read and exit; reads nothing and needs no credentials")
    args = parser.parse_args(argv)
    home = Path(os.environ.get("DSH_HOME") or Path.home() / ".dsh")
    store_root = Path(args.snapshots) if args.snapshots else home / "data" / "courses" / "snapshots"
    if args.dry_run:
        store_root = store_root / "dry-run"
    if args.ack:
        try:
            with Snapshots.open(store_root) as store:
                done = store.ack(args.ack)
        except (OSError, ReadError) as error:
            print(f"courses-collector: cannot update the pending changes list: {error}", file=sys.stderr)
            return 2
        unknown = sorted(set(args.ack) - set(done))
        print(f"acknowledged {len(done)}" + (f"; not pending: {', '.join(unknown)}" if unknown else ""))
        return 0
    if args.merge_report and not args.report:
        parser.error("--merge-report requires --report")
    if not 1 <= args.capture_max_age_minutes <= 1440:
        parser.error("--capture-max-age-minutes must be between 1 and 1440")
    areas = tuple(area for arg in args.areas for area in arg.split(",")) if args.areas else AREAS
    if len(set(areas)) != len(areas) or set(areas) - set(AREAS):
        parser.error("--areas requires distinct names: " + ", ".join(AREAS))
    try:
        config = load_config(args.config)
        cookie = os.environ.get("BS_COOKIE", "").strip()
        pat = os.environ.get("COURSES_PAT", "").strip()
        if not cookie or not pat:
            raise ReadError("runtime BS_COOKIE and COURSES_PAT are both required")
        if args.course:
            requested = set(args.course)
            selected = tuple(c for c in config.courses if c.slug in requested)
            if len(selected) != len(requested):
                raise ReadError("unknown configured course")
            config = replace(config, courses=selected)
        client = Brightspace(config.brightspace_origin, config.le_version, cookie)
        courses = Courses(config.courses_base_url, pat, dry_run=args.dry_run)
        # Optional: only a course with gradescope_course_id needs it, and its area fails without it.
        gradescope_cookie = os.environ.get("GS_COOKIE", "").strip()
        gradescope = Gradescope(gradescope_cookie) if gradescope_cookie else None
        now = datetime.now(timezone.utc)
        capture = FileCapture(config.brightspace_origin, Path(args.captures) if args.captures else home / "data" / "courses" / "captures",
                              read_at=now, max_age=timedelta(minutes=args.capture_max_age_minutes))
        page_reader = RenderedPageReader(config.brightspace_origin, capture)
        with Snapshots.open(store_root) as snapshots:
            report = collect(config, areas, client, courses, page_reader, gradescope=gradescope,
                             read_at=now.isoformat(), snapshots=snapshots)
        if args.merge_report:
            try:
                previous = json.loads(Path(args.report).read_text(encoding="utf-8"))
            except (OSError, ValueError):
                raise ReadError("cannot read the earlier report to merge into") from None
            report = merge_reports(previous, report)
        text = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        if args.report:
            write_report(args.report, text)
            # The digest beside the report, for a reader whose copy of stdout was cut.
            digest_path = str(Path(args.report).with_suffix(".digest.txt"))
            summary = digest(report, args.report) + f"\nDigest file: {digest_path}"
            write_report(digest_path, summary + "\n")
            print(summary)
        else:
            sys.stdout.write(text)
            print(digest(report), file=sys.stderr)
        return 0
    except ReadError as error:
        print(f"courses-collector: {error}", file=sys.stderr)
        return 2
    except OSError:
        print("courses-collector: could not write the private report", file=sys.stderr)
        return 2
