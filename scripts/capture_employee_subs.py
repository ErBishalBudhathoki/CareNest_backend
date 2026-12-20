#!/usr/bin/env python3
"""Drill-down captures for the employee app (tabs and sub-screens of tiles).

Usage: python3 scripts/capture_employee_subs.py [screen-id ...]
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_admin_flow as flow  # noqa: E402
import capture_admin_full as cap  # noqa: E402
import user_flow as uf  # noqa: E402
import capture_employee_flow as ef  # noqa: E402


def tap_scrolled(label, max_swipes=8):
    for _ in range(max_swipes + 1):
        n = uf.find_label(label)
        if n and 250 < n["bounds"][1] and n["bounds"][3] < 2150:
            flow.tap(n["cx"], n["cy"])
            time.sleep(3.0)
            return True
        flow.adb("shell", "input", "swipe", "540", "1700", "540", "900", "500")
        time.sleep(0.9)
    return False


def tile_then(tile_label, sub_label, screen_id):
    def fn():
        if not ef.open_from_home(tile_label):
            raise RuntimeError(f"cannot open {tile_label}")
        if not tap_scrolled(sub_label):
            raise RuntimeError(f"cannot find {sub_label} on {tile_label}")
        cap.capture_screen(screen_id)
        print("   ", screen_id, [l[:48] for l in uf.labels()][:6], flush=True)
        flow.back()
        time.sleep(2.5)
        ef.back_to_home()
    return fn


def shift_detail():
    if not ef.ensure_app():
        raise RuntimeError("cannot reach home")
    ef.home_top()
    n = uf.find_label("2026-12-24")
    if not n:
        raise RuntimeError("shift card not found")
    flow.tap(n["cx"], n["cy"])
    time.sleep(3.0)
    cap.capture_screen("employee-shift-detail")
    print("    employee-shift-detail", [l[:48] for l in uf.labels()][:6], flush=True)
    flow.back()
    time.sleep(2.5)
    ef.back_to_home()


STEPS = [
    ("employee-training-certifications", tile_then("TRAINING & COMPLIANCE", "CERTIFICATIONS", "employee-training-certifications")),
    ("employee-training-modules", tile_then("TRAINING & COMPLIANCE", "TRAINING MODULES", "employee-training-modules")),
    ("employee-training-compliance", tile_then("TRAINING & COMPLIANCE", "COMPLIANCE CHECKLISTS", "employee-training-compliance")),
    ("employee-timesheet", tile_then("TIME CLOCK", "TIMESHEET", "employee-timesheet")),
    ("employee-clock-requests", tile_then("TIME CLOCK", "REQUESTS", "employee-clock-requests")),
    ("employee-expense-add", tile_then("EXPENSE INSIGHTS", "Add Expense", "employee-expense-add")),
    ("employee-shift-detail", shift_detail),
]

if __name__ == "__main__":
    only = set(sys.argv[1:])
    for sid, fn in STEPS:
        if only and sid not in only:
            continue
        print("==", sid, flush=True)
        try:
            fn()
        except Exception as exc:
            print(f"!! {sid}: {exc}", flush=True)
            try:
                ef.ensure_app()
            except Exception:
                pass
    print("done", flush=True)
