#!/usr/bin/env python3
"""Build flow.json, flow.mmd and the interactive admin_flow.html from raw screenshots."""
import base64
import json
import os
import subprocess
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FLOW_DIR = os.path.join(ROOT, "docs", "features", "admin_flow")
RAW = os.path.join(FLOW_DIR, "raw")

DOMAINS = [
    ("home", "Entry"),
    ("invoicingClaims", "Invoicing & Claims"),
    ("careClients", "Care & Clients"),
    ("rosteringShifts", "Rostering & Shifts"),
    ("peoplePayroll", "People & Payroll"),
    ("expenses", "Expenses"),
    ("intelligenceAnalytics", "Intelligence & Analytics"),
    ("organisationSetup", "Organisation Setup"),
    ("settings", "Settings"),
]

TILES = [
    ("generate-invoices", "Generate Invoices", "invoicingClaims", "Select employees and generate their invoices"),
    ("employee-invoice", "Employee Invoice", "invoicingClaims", "Individual employee invoicing"),
    ("auto-invoices", "Auto Invoices", "invoicingClaims", "Automatic invoice generation"),
    ("enhanced-invoice", "Enhanced Invoice", "invoicingClaims", "Advanced invoicing features"),
    ("invoice-list", "Invoice List", "invoicingClaims", "View all generated invoices"),
    ("client-invoice-run", "Client Invoice Run", "invoicingClaims", "Time-band NDIS & SIL invoices for a billing period"),
    ("smart-invoicing", "Smart Invoicing", "invoicingClaims", "AI error detection & payment predictions"),
    ("ndis-claiming", "NDIS Claiming", "invoicingClaims", "Create and submit NDIS claim batches"),
    ("price-change-consents", "Price Change Consents", "invoicingClaims", "Participant agreements to price changes"),
    ("client-list", "Client List", "careClients", "Manage clients, activation status, and setup emails"),
    ("add-client", "Add Client", "careClients", "Register a new participant"),
    ("sil-management", "SIL Management", "careClients", "Supported Independent Living properties and rosters"),
    ("client-feedback", "Client Feedback", "careClients", "View service ratings and comments"),
    ("service-expectations", "Service Expectations", "careClients", "Recurring services clients expect to be scheduled"),
    ("realtime-portal", "Real-Time Portal", "careClients", "Live insights & service confirmations"),
    ("client-pricing-review", "Client Pricing Review", "careClients", "Review client-specific rates and agreements"),
    ("schedule", "Schedule", "rosteringShifts", "Manage shifts and assignments"),
    ("smart-scheduling", "Smart Scheduling", "rosteringShifts", "Auto-schedule from client expectations & availability"),
    ("view-assignments", "View Assignments", "rosteringShifts", "All client–employee assignments"),
    ("assign-clients", "Assign Clients", "rosteringShifts", "Assign employees to clients"),
    ("holidays", "Holidays", "rosteringShifts", "Public holidays used in scheduling and payroll"),
    ("employee-tracking", "Employee Tracking", "rosteringShifts", "Live employee status and shift tracking"),
    ("staff-onboarding", "Staff Onboarding", "peoplePayroll", "Review staff onboarding submissions"),
    ("certification-audit", "Certification Audit", "peoplePayroll", "Audit employee certifications"),
    ("certification-requirements", "Certification Requirements", "peoplePayroll", "Required certifications for roles"),
    ("training-management", "Training Management", "peoplePayroll", "Training modules and assignments"),
    ("compliance-management", "Compliance Checklists", "peoplePayroll", "Compliance checklists and status"),
    ("compliance-automation", "Compliance Automation", "peoplePayroll", "Automated compliance monitoring"),
    ("requests-dashboard", "Requests", "peoplePayroll", "Employee leave, shift and availability requests"),
    ("advanced-payroll", "Advanced Payroll", "peoplePayroll", "SCHADS award payroll calculations"),
    ("payroll-adjustments", "Payroll Adjustments", "peoplePayroll", "Adjust employee pay and rates"),
    ("payroll-export", "Payroll Export", "peoplePayroll", "Export timesheets for payroll"),
    ("payslips", "Payslips", "peoplePayroll", "Generate, view and download employee payslips"),
    ("employee-availability", "Employee Availability", "peoplePayroll", "Weekly availability windows and date exceptions"),
    ("superannuation-admin", "Superannuation", "peoplePayroll", "View and update super fund details per employee"),
    ("employee-pay-rates", "Employee Pay Rates", "peoplePayroll", "Base rates, loadings and allowances per employee"),
    ("earnings", "Earnings Dashboard", "peoplePayroll", "Revenue, margins and earnings overview"),
    ("mileage", "Mileage", "peoplePayroll", "Track trips and reimbursable mileage"),
    ("team-dashboard", "Team Dashboard", "peoplePayroll", "Team coordination and broadcasts"),
    ("expense-management", "Expense Management", "expenses", "Employee expenses and reimbursements"),
    ("smart-expenses", "Smart Expenses", "expenses", "Receipt scanning with AI categorization"),
    ("scan-invoice", "Scan Invoice", "expenses", "Scan supplier invoices with the camera"),
    ("predictive-analytics", "Predictive Analytics", "intelligenceAnalytics", "Forecast demand and risk"),
    ("workforce-analytics", "Workforce Analytics", "intelligenceAnalytics", "Workforce performance analytics"),
    ("workforce-optimization", "Workforce Optimization", "intelligenceAnalytics", "Staffing allocation and optimisation"),
    ("care-intelligence", "Care Intelligence", "intelligenceAnalytics", "Client care insights"),
    ("financial-intelligence", "Financial Intelligence", "intelligenceAnalytics", "Financial performance intelligence"),
    ("bulk-actions", "Bulk Actions", "intelligenceAnalytics", "Bulk operations across records"),
    ("communication-hub", "Communication Hub", "intelligenceAnalytics", "Broadcasts and messaging"),
    ("voice-assistant", "Voice Assistant", "intelligenceAnalytics", "Voice-driven actions"),
    ("organisation-details", "Organisation Details", "organisationSetup", "Organisation profile and registration"),
    ("bank-details", "Bank Details", "organisationSetup", "Payout account for invoices"),
    ("email-settings", "Email Settings", "organisationSetup", "Organisation mailbox for sending documents"),
    ("payment-settings", "Payment Settings", "organisationSetup", "Online payment and Stripe settings"),
    ("pricing-management", "Pricing Management", "organisationSetup", "NDIS pricing and custom rates"),
    ("businesses", "Businesses", "organisationSetup", "Businesses your clients use"),
    ("add-business", "Add Business", "organisationSetup", "Register a new business"),
    ("note-templates", "Note Templates", "organisationSetup", "Reusable shift note templates"),
    ("offline-sync", "Offline Sync", "organisationSetup", "Offline data queue and sync status"),
    ("notification-settings", "Notification Settings", "organisationSetup", "Notification preferences"),
    ("api-usage", "API Usage Dashboard", "organisationSetup", "API usage and rate limits"),
]

EXTRA = []  # sub-screens: {id,title,subtitle,domain,parent,screenshot}


def load_extra():
    p = os.path.join(FLOW_DIR, "flow_extra.json")
    if os.path.exists(p):
        return json.load(open(p))
    return []


def exists(name):
    return os.path.exists(os.path.join(RAW, name))


def full_path(node_id):
    p = os.path.join(RAW, "full", node_id + ".png")
    return p if os.path.exists(p) else None


def scroll_files(node_id):
    d = os.path.join(RAW, "scroll")
    if not os.path.isdir(d):
        return []
    names = sorted(
        n for n in os.listdir(d)
        if n.startswith(node_id + "_s") and n.endswith(".png") and not n.endswith("_s1.png")
    )
    def num(n):
        try:
            return int(n.rsplit("_s", 1)[1].split(".")[0])
        except Exception:
            return 0
    return ["scroll/" + n for n in sorted(names, key=num)]


def png_size(path):
    with open(path, "rb") as f:
        head = f.read(24)
    if head[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    w = int.from_bytes(head[16:20], "big")
    h = int.from_bytes(head[20:24], "big")
    return [w, h]


def full_b64(path, width=480, quality=58):
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
        out = tmp.name
    subprocess.run(
        ["sips", "--resampleWidth", str(width), "-s", "format", "jpeg",
         "-s", "formatOptions", str(quality), path, "--out", out],
        capture_output=True,
    )
    data = open(out, "rb").read()
    os.unlink(out)
    return "data:image/jpeg;base64," + base64.b64encode(data).decode()


def build_nodes():
    nodes = []
    nodes.append(
        {
            "id": "admin_dashboard",
            "title": "Admin Dashboard",
            "subtitle": "Admin home: business overview, setup checklist, quick actions and the Command Desk entry",
            "domain": "home",
            "kind": "base",
            "screens": ["admin_dashboard.png"],
            "parents": [],
        }
    )
    nodes.append(
        {
            "id": "command_desk",
            "title": "Command Desk",
            "subtitle": "Launcher for all 61 admin actions: search, recents, domain chips and grouped tiles",
            "domain": "home",
            "kind": "base",
            "screens": ["command_desk.png"],
            "parents": ["admin_dashboard"],
        }
    )
    for tile_id, title, domain, subtitle in TILES:
        screen = f"{tile_id}.png"
        if not exists(screen):
            continue
        nodes.append(
            {
                "id": tile_id,
                "title": title,
                "subtitle": subtitle,
                "domain": domain,
                "kind": "tile",
                "screens": [screen],
                "parents": ["command_desk"],
            }
        )
    for extra in load_extra():
        screen = extra.get("screenshot", f"{extra['id']}.png")
        if not exists(screen):
            continue
        nodes.append(
            {
                "id": extra["id"],
                "title": extra["title"],
                "subtitle": extra.get("subtitle", ""),
                "domain": extra["domain"],
                "kind": "sub",
                "screens": [screen],
                "parents": extra.get("parents", [extra.get("parent")]),
                "parent": extra.get("parent"),
            }
        )
    for n in nodes:
        fp = full_path(n["id"])
        if fp:
            n["full"] = "full/" + n["id"] + ".png"
            sz = png_size(fp)
            if sz:
                n["fullSize"] = sz
        sc = scroll_files(n["id"])
        if sc:
            n["scrolls"] = sc
    return nodes


def build_flow(nodes):
    edges = []
    for n in nodes:
        for p in n["parents"]:
            if not p:
                continue
            label = "Open" if n["domain"] == "home" else ("Tile" if n["kind"] == "tile" else "Drill-down")
            edges.append({"from": p, "to": n["id"], "label": label})
    return {
        "title": "CareNest Admin — Screen Flow",
        "generatedAt": "2026-12-20",
        "domains": [{"id": d, "title": t} for d, t in DOMAINS],
        "nodes": nodes,
        "edges": edges,
    }


def write_mermaid(flow):
    lines = ["flowchart LR"]
    for d, title in DOMAINS:
        ids = [n["id"] for n in flow["nodes"] if n["domain"] == d]
        if not ids:
            continue
        lines.append(f'  subgraph {d}["{title}"]')
        for n in flow["nodes"]:
            if n["domain"] == d:
                label = n["title"].replace('"', "'")
                lines.append(f'    {n["id"].replace("-", "_")}["{label}"]')
        lines.append("  end")
    for e in flow["edges"]:
        lines.append(f'  {e["from"].replace("-", "_")} --> {e["to"].replace("-", "_")}')
    open(os.path.join(FLOW_DIR, "flow.mmd"), "w").write("\n".join(lines) + "\n")


def thumb_b64(filename, width=420):
    src = os.path.join(RAW, filename)
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
        out = tmp.name
    subprocess.run(
        ["sips", "-Z", str(width), "-s", "format", "jpeg", "-s", "formatOptions", "66", src, "--out", out],
        capture_output=True,
    )
    data = open(out, "rb").read()
    os.unlink(out)
    return "data:image/jpeg;base64," + base64.b64encode(data).decode()


ADMIN_COLORS = {
    "home": ("#ffd027", "#ffd027"),
    "invoicingClaims": ("#ffc400", "#ffc400"),
    "careClients": ("#00a5b5", "#12b8c8"),
    "rosteringShifts": ("#1d4ed8", "#3b6ef5"),
    "peoplePayroll": ("#eb3a24", "#ff5a45"),
    "expenses": ("#7c3aed", "#9a6bff"),
    "intelligenceAnalytics": ("#0f766e", "#19a394"),
    "organisationSetup": ("#111827", "#3b465c"),
    "settings": ("#b4236b", "#f06aa0"),
}
ADMIN_META = 'Interactive flow diagram of every CareNest admin screen captured from the app: the Admin Dashboard leads to the Command Desk, which opens 61 admin actions grouped by domain (Invoicing & Claims, Care & Clients, Rostering & Shifts, People & Payroll, Expenses, Intelligence & Analytics, Organisation Setup), plus the Settings area (Change Password, Date Format, Theme, Feedback) reached from the dashboard gear, with full-length scroll-stitched screenshots and drill-down screens hanging off their parent tile. Click a screen to see its screenshot, description and connections.'
ADMIN_FOOTER = 'Captured from the CareNest development build on an Android emulator (logged in as the QA admin, NSW organisation). Screens are grouped by the Command Desk domain that opens them. Click any screen for details and its connections.'


def main():
    from flow_page import render_page

    nodes = build_nodes()
    flow = build_flow(nodes)
    flow["domainEntry"] = {
        "invoicingClaims": "command_desk",
        "careClients": "command_desk",
        "rosteringShifts": "command_desk",
        "peoplePayroll": "command_desk",
        "expenses": "command_desk",
        "intelligenceAnalytics": "command_desk",
        "organisationSetup": "command_desk",
        "settings": "admin_dashboard",
    }
    open(os.path.join(FLOW_DIR, "flow.json"), "w").write(json.dumps(flow, indent=2))
    write_mermaid(flow)

    shots = {}
    fulls = {}
    scrolls = {}
    for n in nodes:
        shots[n["id"]] = ["raw/" + s for s in n["screens"] if exists(s)]
        if n.get("full"):
            # full-length captures and scroll steps are referenced at full resolution
            fulls[n["id"]] = "raw/" + n["full"]
        sc = ["raw/" + s for s in n.get("scrolls", []) if exists(s)]
        if sc:
            scrolls[n["id"]] = sc
    html = render_page(
        flow,
        shots,
        fulls,
        scrolls,
        title="CareNest Admin Screen Flow",
        meta=ADMIN_META,
        footer=ADMIN_FOOTER,
        domain_colors=ADMIN_COLORS,
    )
    out = os.path.join(FLOW_DIR, "admin_flow.html")
    open(out, "w").write(html)
    print(
        f"nodes={len(nodes)} edges={len(flow['edges'])} html={len(html) // 1024}KB -> {out}"
    )


if __name__ == "__main__":
    main()
