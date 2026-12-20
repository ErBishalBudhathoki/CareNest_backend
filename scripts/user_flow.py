#!/usr/bin/env python3
"""Shared helpers for capturing the employee / client / family app flows."""
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_admin_flow as flow  # noqa: E402
import capture_admin_full as cap  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SEED = os.path.join(ROOT, "scripts", "seed_user_flow_qa.js")


def creds(prefix):
    """Read EMAIL/PASSWORD constants from the QA seed script (never printed)."""
    src = open(SEED).read()
    email = re.search(rf"{prefix}_EMAIL\s*=\s*'([^']+)'", src).group(1)
    pw = re.search(rf"{prefix}_PASSWORD\s*=\s*'([^']+)'", src).group(1)
    return email, pw


def fill(text):
    subprocess.run(
        [flow.MOBILECLI, "io", "fill", text, "--device", flow.MOBILE_DEVICE],
        capture_output=True,
        text=True,
        timeout=30,
    )


def fields():
    ns = [
        n
        for n in flow.dump()
        if n["class"].endswith("TextField") or n["class"].endswith("EditText")
    ]
    ns.sort(key=lambda n: n["bounds"][1])
    return ns


def hide_keyboard():
    out = subprocess.run(
        ["adb", "-s", flow.DEVICE, "shell", "dumpsys", "input_method"],
        capture_output=True,
        text=True,
    ).stdout
    if "mInputShown=true" in out:
        flow.adb("shell", "input", "keyevent", "4")
        time.sleep(0.8)


def labels():
    return [n["label"].replace("\n", " / ") for n in flow.dump() if n["label"]]


def find_label(substr, exact=False):
    for n in flow.dump():
        l = n["label"].replace("\n", " / ")
        if exact and l.strip().lower() == substr.lower():
            return n
        if not exact and substr.lower() in l.lower():
            return n
    return None


def tap_label(substr, exact=False, wait=2.5):
    n = find_label(substr, exact=exact)
    if not n:
        raise RuntimeError(f"label not found: {substr}")
    flow.tap(n["cx"], n["cy"])
    time.sleep(wait)
    return n


def login(email, password):
    """From the login screen, sign in and dismiss the notifications prompt."""
    for _ in range(10):
        ns = flow.dump()
        if flow.find(ns, lambda l: l.strip().lower() == "sign in"):
            break
        time.sleep(1.0)
    email_l = email.strip().lower()
    for _ in range(6):
        es = fields()
        if len(es) < 2:
            time.sleep(1.0)
            continue
        if es[0]["label"].strip().lower() != email_l:
            flow.tap(es[0]["cx"], es[0]["cy"])
            time.sleep(0.9)
            fill(email)
            time.sleep(1.0)
            continue
        pw_label = es[1]["label"].strip()
        pw_filled = bool(pw_label) and all(ch in "•●*" for ch in pw_label)
        if not pw_filled:
            flow.tap(es[1]["cx"], es[1]["cy"])
            time.sleep(0.9)
            fill(password)
            time.sleep(1.0)
            continue
        break
    hide_keyboard()
    ns = flow.dump()
    btn = flow.find(ns, lambda l: l.strip().lower() == "sign in")
    if not btn:
        raise RuntimeError("sign in button not found")
    flow.tap(btn["cx"], btn["cy"])
    for _ in range(20):
        time.sleep(1.5)
        ns = flow.dump()
        if flow.find(ns, lambda l: "Enable Notifications" in l):
            c = flow.find(ns, lambda l: l.strip().lower() in ("cancel", "dismiss", "not now"))
            if c:
                flow.tap(c["cx"], c["cy"])
                time.sleep(1.5)
            continue
        if flow.find(ns, lambda l: l.strip().upper() == "HELLO,") or flow.find(
            ns, lambda l: "CLIENT DASHBOARD" in l.upper() or "FAMILY DASHBOARD" in l.upper()
        ):
            break
    time.sleep(2)


def logout():
    """Log out from whatever role dashboard is showing (Settings -> LOGOUT)."""
    for _ in range(4):
        ns = flow.dump()
        if flow.find(ns, lambda l: l.strip().lower() == "sign in"):
            return True
        out = flow.find(ns, lambda l: l.strip().lower() == "logout")
        if out:
            flow.tap(out["cx"], out["cy"])
            time.sleep(1.5)
            ns = flow.dump()
            confirm = flow.find(
                ns, lambda l: l.strip().lower() in ("logout", "log out", "yes", "confirm")
            )
            if confirm:
                flow.tap(confirm["cx"], confirm["cy"])
            time.sleep(4)
            continue
        settings = flow.find(ns, lambda l: l.strip().lower() == "settings")
        if settings:
            flow.tap(settings["cx"], settings["cy"])
            time.sleep(2.5)
            continue
        back = flow.find(ns, lambda l: l.strip().lower() == "back")
        if back:
            flow.tap(back["cx"], back["cy"])
        else:
            flow.back()
        time.sleep(1.5)
    return flow.find(flow.dump(), lambda l: l.strip().lower() == "sign in") is not None
