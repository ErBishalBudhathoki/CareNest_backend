#!/usr/bin/env python3
"""Full-length captures for the client portal screens.

Drives the client dashboard (logged in as the QA client, Nia Ndia) and
captures the dashboard tabs, family access, messaging, service confirmation
and appointment/invoice drill-downs into docs/features/user_flows/client/raw/.

Usage: python3 scripts/capture_client_flow.py [screen-id ...]
"""
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_admin_flow as flow  # noqa: E402
import capture_admin_full as cap  # noqa: E402
import user_flow as uf  # noqa: E402

ROLE = "client"
HEADER = "CLIENT DASHBOARD"
BASE = os.path.abspath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "features", "user_flows", ROLE, "raw")
)
cap.RAW = BASE
cap.FULL = os.path.join(BASE, "full")
cap.SCROLL = os.path.join(BASE, "scroll")
os.makedirs(cap.FULL, exist_ok=True)
os.makedirs(cap.SCROLL, exist_ok=True)


def is_dashboard():
    for n in flow.dump():
        if HEADER in (n["label"] or "").upper():
            return True
    return False


def is_launcher_or_shade():
    for n in flow.dump():
        l = n["label"] or ""
        if any(k in l for k in ("At a glance", "Clear all silent notifications", "Play Store", "Google search")):
            return True
    return False


def dismiss_dialogs():
    ns = flow.dump()
    if flow.find(ns, lambda l: "Enable Notifications" in l):
        c = flow.find(ns, lambda l: l.strip().lower() in ("cancel", "dismiss"))
        if c:
            flow.tap(c["cx"], c["cy"])
            time.sleep(1.5)


def ensure_app():
    for _ in range(4):
        if is_dashboard():
            return True
        ns = flow.dump()
        if flow.find(ns, lambda l: l.strip().lower() == "sign in"):
            email, pw = uf.creds("CLIENT")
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
            flow.tap(540, 2100)
            time.sleep(1.5)
            flow.tap(950, 170)
            time.sleep(2.5)
            continue
        flow.back()
        time.sleep(2.0)
    return is_dashboard()


def scroll_top():
    for _ in range(8):
        flow.adb("shell", "input", "swipe", "540", "900", "540", "2100", "300")
        time.sleep(0.35)
    time.sleep(1.0)


def tap_bottom_tab(label):
    ns = flow.dump()
    for n in ns:
        if (n["label"] or "").strip().lower() == label.lower() and n["bounds"][1] > 1900:
            flow.tap(n["cx"], n["cy"])
            time.sleep(3.0)
            return True
    return False


def find_scrolled(label, max_swipes=14):
    for _ in range(max_swipes + 1):
        n = uf.find_label(label)
        if n and 250 < n["bounds"][1] and n["bounds"][3] < 2330:
            return n
        flow.adb("shell", "input", "swipe", "540", "1700", "540", "900", "500")
        time.sleep(0.9)
    return None


def tap_scrolled(label, wait=3.0):
    n = find_scrolled(label)
    if not n:
        return False
    flow.tap(n["cx"], n["cy"])
    time.sleep(wait)
    return True


def shot(screen_id):
    cap.capture_screen(screen_id, wait=0.3)
    print("   ", screen_id, [l[:48] for l in uf.labels()][:6], flush=True)


def back_to_dashboard(max_backs=3):
    for _ in range(max_backs):
        if is_dashboard():
            return True
        if is_launcher_or_shade():
            ensure_app()
            return is_dashboard()
        flow.back()
        time.sleep(2.2)
    return is_dashboard()


def s_home():
    ensure_app()
    tap_bottom_tab("Dashboard")
    scroll_top()
    shot("client_home")


def s_tab(tab, screen_id):
    def fn():
        ensure_app()
        if not tap_bottom_tab(tab):
            raise RuntimeError(f"tab not found: {tab}")
        scroll_top()
        shot(screen_id)
    return fn


def s_open(label, screen_id):
    def fn():
        ensure_app()
        tap_bottom_tab("Dashboard")
        scroll_top()
        if not tap_scrolled(label):
            raise RuntimeError(f"not found: {label}")
        shot(screen_id)
        back_to_dashboard()
    return fn


def s_appointment_detail():
    ensure_app()
    if not tap_bottom_tab("Appointments"):
        raise RuntimeError("appointments tab missing")
    time.sleep(2)
    ns = flow.dump()
    # tap the first appointment-like card (label containing a time range or date)
    target = None
    for n in ns:
        l = n["label"] or ""
        if ("SCHEDULED" in l.upper() or "COMPLETED" in l.upper() or " - " in l) and 250 < n["bounds"][1] < 2100:
            target = n
            break
    if target is None:
        print("!! no appointment card found", [l[:40] for l in uf.labels()][:10], flush=True)
        return
    flow.tap(target["cx"], target["cy"])
    time.sleep(3.0)
    shot("client-appointment-detail")
    back_to_dashboard()


def s_invoice_detail():
    ensure_app()
    if not tap_bottom_tab("Invoices"):
        raise RuntimeError("invoices tab missing")
    time.sleep(2)
    ns = flow.dump()
    labels = [l[:50] for l in uf.labels()]
    if any("no invoices" in l.lower() for l in labels):
        print("    no invoices for this client; capturing list only", flush=True)
        shot("client-invoices")
        return
    target = None
    for n in ns:
        l = n["label"] or ""
        if ("INV" in l.upper() or "$" in l) and 250 < n["bounds"][1] < 2100:
            target = n
            break
    if target is None:
        print("!! no invoice card found", labels[:10], flush=True)
        return
    flow.tap(target["cx"], target["cy"])
    time.sleep(3.0)
    shot("client-invoice-detail")
    back_to_dashboard()


def s_family_invite():
    ensure_app()
    tap_bottom_tab("Dashboard")
    scroll_top()
    if not tap_scrolled("MANAGE FAMILY ACCESS"):
        raise RuntimeError("cannot open family management")
    time.sleep(2)
    if not tap_scrolled("Invite", wait=2.5) and not tap_scrolled("ADD", wait=2.5):
        raise RuntimeError("invite button not found")
    shot("client-family-invite")
    back_to_dashboard()


SCREENS = [
    ("client_home", s_home),
    ("client-invoices", s_tab("Invoices", "client-invoices")),
    ("client-appointments", s_tab("Appointments", "client-appointments")),
    ("client-family-management", s_open("MANAGE FAMILY ACCESS", "client-family-management")),
    ("client-messaging", s_open("OPEN CHAT", "client-messaging")),
    ("client-service-confirmation", s_open("SUBMIT FEEDBACK", "client-service-confirmation")),
    ("client-appointment-detail", s_appointment_detail),
    ("client-invoice-detail", s_invoice_detail),
    ("client-family-invite", s_family_invite),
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
                ensure_app()
            except Exception:
                pass
    print("done", flush=True)
