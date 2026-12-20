#!/usr/bin/env python3
"""Capture every admin UI screen from the emulator via adb + uiautomator.

Writes raw PNG screenshots to backend/docs/features/admin_flow/raw/.
Usage:
  python3 scripts/capture_admin_flow.py base        # dashboard + command desk
  python3 scripts/capture_admin_flow.py tiles       # all registry tiles
  python3 scripts/capture_admin_flow.py one <title> <id>
"""
import os
import re
import subprocess
import sys
import time
import json

DEVICE = os.environ.get("ANDROID_SERIAL", "emulator-5554")
MOBILE_DEVICE = os.environ.get("MOBILECLI_DEVICE", "Medium_Phone_API_36.1")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "docs", "features", "admin_flow", "raw")

TILES = [
    ("generate-invoices", "Generate Invoices"),
    ("employee-invoice", "Employee Invoice"),
    ("auto-invoices", "Auto Invoices"),
    ("enhanced-invoice", "Enhanced Invoice"),
    ("invoice-list", "Invoice List"),
    ("client-invoice-run", "Client Invoice Run"),
    ("smart-invoicing", "Smart Invoicing"),
    ("ndis-claiming", "NDIS Claiming"),
    ("price-change-consents", "Price Change Consents"),
    ("client-list", "Client List"),
    ("add-client", "Add Client"),
    ("sil-management", "SIL Management"),
    ("client-feedback", "Client Feedback"),
    ("service-expectations", "Service Expectations"),
    ("realtime-portal", "Real-Time Portal"),
    ("client-pricing-review", "Client Pricing Review"),
    ("schedule", "Schedule"),
    ("smart-scheduling", "Smart Scheduling"),
    ("view-assignments", "View Assignments"),
    ("assign-clients", "Assign Clients"),
    ("holidays", "Holidays"),
    ("employee-tracking", "Employee Tracking"),
    ("staff-onboarding", "Staff Onboarding"),
    ("certification-audit", "Certification Audit"),
    ("certification-requirements", "Certification Requirements"),
    ("training-management", "Training Management"),
    ("compliance-management", "Compliance Checklists"),
    ("compliance-automation", "Compliance Automation"),
    ("requests-dashboard", "Requests"),
    ("advanced-payroll", "Advanced Payroll"),
    ("payroll-adjustments", "Payroll Adjustments"),
    ("payroll-export", "Payroll Export"),
    ("payslips", "Payslips"),
    ("employee-availability", "Employee Availability"),
    ("superannuation-admin", "Superannuation"),
    ("employee-pay-rates", "Employee Pay Rates"),
    ("earnings", "Earnings Dashboard"),
    ("mileage", "Mileage"),
    ("team-dashboard", "Team Dashboard"),
    ("expense-management", "Expense Management"),
    ("smart-expenses", "Smart Expenses"),
    ("scan-invoice", "Scan Invoice"),
    ("predictive-analytics", "Predictive Analytics"),
    ("workforce-analytics", "Workforce Analytics"),
    ("workforce-optimization", "Workforce Optimization"),
    ("care-intelligence", "Care Intelligence"),
    ("financial-intelligence", "Financial Intelligence"),
    ("bulk-actions", "Bulk Actions"),
    ("communication-hub", "Communication Hub"),
    ("voice-assistant", "Voice Assistant"),
    ("organisation-details", "Organisation Details"),
    ("bank-details", "Bank Details"),
    ("email-settings", "Email Settings"),
    ("payment-settings", "Payment Settings"),
    ("pricing-management", "Pricing Management"),
    ("businesses", "Businesses"),
    ("add-business", "Add Business"),
    ("note-templates", "Note Templates"),
    ("offline-sync", "Offline Sync"),
    ("notification-settings", "Notification Settings"),
    ("api-usage", "API Usage Dashboard"),
]


MOBILECLI = os.path.expanduser(
    "~/.npm/_npx/3d55143a3497ce4a/node_modules/@mobilenext/mobilecli-darwin-arm64/mobilecli-darwin-arm64"
)


def adb(*args, timeout=30):
    return subprocess.run(
        ["adb", "-s", DEVICE, *args],
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def _flatten(node, out):
    rect = node.get("rect") or {}
    x = int(rect.get("x", 0))
    y = int(rect.get("y", 0))
    w = int(rect.get("width", 0))
    h = int(rect.get("height", 0))
    label = node.get("label") or node.get("text") or node.get("value") or ""
    out.append(
        {
            "label": str(label),
            "class": str(node.get("type", "")),
            "clickable": node.get("clickable", False) in (True, "true"),
            "ref": node.get("ref", ""),
            "cx": x + w // 2,
            "cy": y + h // 2,
            "bounds": (x, y, x + w, y + h),
        }
    )
    for child in node.get("children", []) or []:
        _flatten(child, out)


def dump():
    try:
        res = subprocess.run(
            [MOBILECLI, "dump", "ui", "--device", MOBILE_DEVICE],
            capture_output=True,
            text=True,
            timeout=40,
        )
        payload = json.loads(res.stdout or "{}")
    except Exception:
        return []
    data = payload.get("data") or {}
    nodes = []
    for el in data.get("elements", []) or []:
        _flatten(el, nodes)
    return nodes


def find(nodes, pred):
    for n in nodes:
        if pred(n["label"]):
            return n
    return None


def tap(x, y):
    adb("shell", "input", "tap", str(x), str(y))


def back():
    adb("shell", "input", "keyevent", "4")


def swipe_up(distance=900):
    adb("shell", "input", "swipe", "540", "1900", "540", str(1900 - distance), "400")


def screen_on_command_desk(nodes):
    return find(nodes, lambda l: l.strip().upper() == "COMMAND DESK") is not None


def on_command_desk():
    return screen_on_command_desk(dump())


def go_to_command_desk(max_steps=8):
    for _ in range(max_steps):
        nodes = dump()
        if screen_on_command_desk(nodes):
            return True
        entry = find(nodes, lambda l: l.upper().startswith("COMMAND DESK"))
        if entry:
            tap(entry["cx"], entry["cy"])
            time.sleep(1.5)
            continue
        home = find(nodes, lambda l: l.strip().upper() == "HOME")
        if home:
            tap(home["cx"], home["cy"])
            time.sleep(1.0)
            for _ in range(8):
                nodes = dump()
                entry = find(nodes, lambda l: l.upper().startswith("COMMAND DESK"))
                if entry:
                    tap(entry["cx"], entry["cy"])
                    time.sleep(1.5)
                    break
                swipe_up(700)
                time.sleep(0.6)
            continue
        back_btn = find(nodes, lambda l: l.strip().lower() == "back")
        if back_btn:
            tap(back_btn["cx"], back_btn["cy"])
            time.sleep(1.0)
            continue
        time.sleep(1.0)
    return False


def clear_search():
    nodes = scroll_to_top()
    btn = find(nodes, lambda l: l.strip().lower() == "clear search")
    if btn:
        tap(btn["cx"], btn["cy"])
        time.sleep(0.5)


def screenshot(name):
    os.makedirs(RAW, exist_ok=True)
    path = os.path.join(RAW, name + ".png")
    data = subprocess.run(
        ["adb", "-s", DEVICE, "exec-out", "screencap", "-p"],
        capture_output=True,
        timeout=30,
    ).stdout
    with open(path, "wb") as f:
        f.write(data)
    return path


def scroll_to_top(max_swipes=8):
    for _ in range(max_swipes):
        nodes = dump()
        if any(n["class"].endswith("EditText") for n in nodes):
            return nodes
        adb("shell", "input", "swipe", "540", "900", "540", "2100", "350")
        time.sleep(0.5)
    return dump()


def search_and_open(title):
    nodes = scroll_to_top()
    edit = next((n for n in nodes if n["class"].endswith("EditText")), None)
    if edit is None:
        return False
    tap(edit["cx"], edit["cy"])
    time.sleep(0.5)
    query = re.sub(r"\s+", "%s", title)
    adb("shell", "input", "text", query)
    time.sleep(1.2)
    nodes = dump()
    candidates = [
        n
        for n in nodes
        if not n["class"].endswith("EditText")
        and n["label"].lower().startswith(title.lower())
    ]
    if not candidates:
        return False
    # Prefer the grid tile (largest area) over small chips/rows.
    candidates.sort(
        key=lambda n: (n["bounds"][2] - n["bounds"][0]) * (n["bounds"][3] - n["bounds"][1]),
        reverse=True,
    )
    target = candidates[0]
    tap(target["cx"], target["cy"])
    return True


def capture_tile(tile_id, title, wait=3.0):
    if not on_command_desk():
        if not go_to_command_desk():
            print(f"!! cannot reach Command Desk for {tile_id}", flush=True)
            return False
    clear_search()
    if not search_and_open(title):
        print(f"!! no result for {tile_id} ({title})", flush=True)
        return False
    time.sleep(wait)
    nodes = dump()
    # Dismiss common system permission dialogs after capturing them once.
    perm = find(nodes, lambda l: "While using the app" in l or "Only this time" in l)
    if perm:
        deny = find(nodes, lambda l: l.strip().lower() in ("don't allow", "deny", "cancel"))
        if deny:
            tap(deny["cx"], deny["cy"])
            time.sleep(1.0)
    screenshot(tile_id)
    print(f"ok {tile_id} ({title})", flush=True)
    back()
    time.sleep(1.2)
    # Return to Command Desk root if the destination pushed nested routes.
    for _ in range(3):
        if on_command_desk():
            break
        back()
        time.sleep(1.0)
    return True


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "base"
    if mode == "base":
        go_to_command_desk()
        clear_search()
        # Hide the soft keyboard if it is showing.
        adb("shell", "input", "keyevent", "4")
        time.sleep(0.8)
        clear_search()
        time.sleep(0.5)
        screenshot("command_desk")
        nodes = dump()
        # scroll down for the remaining domains
        swipe_up(1200)
        time.sleep(0.8)
        screenshot("command_desk_2")
        swipe_up(1200)
        time.sleep(0.8)
        screenshot("command_desk_3")
        print("base captured")
    elif mode == "tiles":
        only = set(sys.argv[2:]) if len(sys.argv) > 2 else None
        for tile_id, title in TILES:
            if only and tile_id not in only:
                continue
            try:
                capture_tile(tile_id, title)
            except Exception as exc:  # keep going; report failures
                print(f"!! error {tile_id}: {exc}", flush=True)
                try:
                    back()
                except Exception:
                    pass
    elif mode == "one":
        title = sys.argv[2]
        tile_id = sys.argv[3]
        print(capture_tile(tile_id, title))


if __name__ == "__main__":
    main()
