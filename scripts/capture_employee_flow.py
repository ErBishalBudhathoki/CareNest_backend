#!/usr/bin/env python3
"""Full-length captures for the employee (worker) app screens.

Drives the employee dashboard (logged in as the QA worker) and captures the
dashboard plus every Quick Action / Personal Settings screen and its
drill-downs into docs/features/user_flows/employee/raw/.

Usage: python3 scripts/capture_employee_flow.py [screen-id ...]
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_admin_flow as flow  # noqa: E402
import capture_admin_full as cap  # noqa: E402
import user_flow as uf  # noqa: E402

ROLE = "employee"
BASE = os.path.abspath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "features", "user_flows", ROLE, "raw")
)
cap.RAW = BASE
cap.FULL = os.path.join(BASE, "full")
cap.SCROLL = os.path.join(BASE, "scroll")
os.makedirs(cap.FULL, exist_ok=True)
os.makedirs(cap.SCROLL, exist_ok=True)


def is_home():
    ns = flow.dump()
    for n in ns:
        l = (n["label"] or "").upper()
        if "UPCOMING SHIFTS" in l or "QUICK ACTIONS" in l or l.strip() == "HELLO,":
            return True
    return False


def is_launcher_or_shade():
    ns = flow.dump()
    for n in ns:
        l = (n["label"] or "")
        if any(k in l for k in ("At a glance", "Clear all silent notifications", "Play Store", "Google search")):
            return True
    return False


def ensure_app():
    """Bring the app to the employee home from any state (login, onboarding, launcher)."""
    for _ in range(4):
        if is_home():
            return True
        ns = flow.dump()
        if flow.find(ns, lambda l: l.strip().lower() == "sign in"):
            email, pw = uf.creds("EMPLOYEE")
            uf.login(email, pw)
            dismiss_dialogs()
            continue
        if is_launcher_or_shade():
            flow.adb("shell", "input", "keyevent", "4")
            time.sleep(1.0)
            flow.adb("shell", "monkey", "-p", "com.bishal.invoice.dev", "-c", "android.intent.category.LAUNCHER", "1")
            time.sleep(12)
            continue
        if not ns:
            # onboarding carousel / splash (no semantics): tap Continue/Skip
            flow.tap(540, 2100)
            time.sleep(1.5)
            flow.tap(950, 170)
            time.sleep(2.5)
            continue
        # some other app screen: go back once
        flow.back()
        time.sleep(2.0)
    return is_home()


def dismiss_dialogs():
    ns = flow.dump()
    if flow.find(ns, lambda l: "Enable Notifications" in l):
        c = flow.find(ns, lambda l: l.strip().lower() == "cancel")
        if c:
            flow.tap(c["cx"], c["cy"])
            time.sleep(1.5)


def home_top():
    dismiss_dialogs()
    if is_home():
        cap.scroll_to_top()


def open_from_home(label, exact=False, max_swipes=12, wait=3.0):
    ensure_app()
    home_top()
    for _ in range(max_swipes + 1):
        ns = flow.dump()
        node = None
        for n in ns:
            l = n["label"].replace("\n", " / ")
            if exact and l.strip().lower() == label.lower():
                node = n
                break
            if not exact and label.lower() in l.lower():
                node = n
                break
        if node and 250 < node["bounds"][1] and node["bounds"][3] < 2150:
            flow.tap(node["cx"], node["cy"])
            time.sleep(wait)
            return True
        flow.adb("shell", "input", "swipe", "540", "1700", "540", "900", "500")
        time.sleep(0.9)
    print(f"!! not found on home: {label} visible={uf.labels()[:10]}", flush=True)
    return False


def back_to_home(max_backs=3):
    for _ in range(max_backs):
        if is_home():
            return True
        if is_launcher_or_shade():
            ensure_app()
            return is_home()
        flow.back()
        time.sleep(2.5)
    if not is_home():
        ensure_app()
    return is_home()


def shot(screen_id):
    cap.capture_screen(screen_id, wait=0.3)


def show_labels(tag):
    print("   ", tag, [n["label"].replace("\n", " / ")[:48] for n in flow.dump() if n["label"]][:8], flush=True)


def simple(screen_id, label, exact=False):
    def fn():
        ensure_app()
        if not open_from_home(label, exact=exact):
            raise RuntimeError(f"cannot open {label}")
        shot(screen_id)
        show_labels(screen_id)
        back_to_home()
    return fn


def home_screen():
    if not is_home():
        for _ in range(4):
            flow.back()
            time.sleep(1.2)
            if is_home():
                break
    home_top()
    shot("employee_home")


def settings_tab():
    # bottom-nav SETTINGS tab
    home_top()
    ns = flow.dump()
    node = None
    for n in ns:
        if (n["label"] or "").strip().lower() == "settings" and n["bounds"][1] > 1900:
            node = n
            break
    if node is None:
        node = flow.find(ns, lambda l: l.strip().lower() == "settings")
    if not node:
        raise RuntimeError("settings tab not found")
    flow.tap(node["cx"], node["cy"])
    time.sleep(2.5)
    shot("employee-settings")
    show_labels("employee-settings")


SCREENS = [
    ("employee_home", home_screen),
    ("employee-settings", settings_tab),
    ("employee-time-clock", simple("employee-time-clock", "TIME CLOCK")),
    ("employee-leave", simple("employee-leave", "LEAVE INSIGHTS")),
    ("employee-training", simple("employee-training", "TRAINING & COMPLIANCE")),
    ("employee-expenses", simple("employee-expenses", "EXPENSE INSIGHTS")),
    ("employee-shift-exchange", simple("employee-shift-exchange", "SHIFT EXCHANGE")),
    ("employee-mileage", simple("employee-mileage", "MILEAGE INSIGHTS")),
    ("employee-earnings", simple("employee-earnings", "EARNINGS")),
    ("employee-payslips", simple("employee-payslips", "MY PAYSLIPS")),
    ("employee-availability", simple("employee-availability", "MY AVAILABILITY")),
    ("employee-superannuation", simple("employee-superannuation", "SUPERANNUATION")),
    ("employee-notifications", simple("employee-notifications", "SMART NOTIFICATIONS")),
    ("employee-offline-sync", simple("employee-offline-sync", "OFFLINE MODE")),
    ("employee-bank-details", simple("employee-bank-details", "ADD YOUR BANK DETAILS")),
]

if __name__ == "__main__":
    only = set(sys.argv[1:])
    for sid, fn in SCREENS:
        if only and sid not in only:
            continue
        print("==", sid, flush=True)
        try:
            fn()
        except Exception as exc:
            print(f"!! {sid}: {exc}", flush=True)
            try:
                back_to_home()
            except Exception:
                pass
    print("done", flush=True)
