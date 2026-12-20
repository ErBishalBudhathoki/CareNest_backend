#!/usr/bin/env python3
"""Full-length (scroll-stitched) captures for the drill-down sub-screens.

Reuses the navigation sequences in capture_admin_subs.py but swaps the single
viewport screenshot for capture_admin_full.capture_screen (stitched tall image
in raw/full/<id>.png + scrolled frames in raw/scroll/<id>_sN.png).

Usage: python3 scripts/capture_admin_subs_full.py [step ...]
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_admin_flow as c  # noqa: E402
import capture_admin_full as cap  # noqa: E402
import capture_admin_subs as subs  # noqa: E402


def full_shot(name):
    cap.capture_screen(name, wait=0.4)
    print("  shot", name, flush=True)


subs.c.screenshot = full_shot

if __name__ == "__main__":
    only = set(sys.argv[1:])
    for name, fn in subs.STEPS:
        if only and name not in only:
            continue
        print("==", name, flush=True)
        subs.step(name, fn)
        subs.leave_to_desk()
        time.sleep(1.0)
    print("done")
