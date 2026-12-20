#!/usr/bin/env python3
"""Build flow.json, flow.mmd and index.html for a user-role screen flow.

Reads docs/features/user_flows/<role>/flow_config.json (nodes + domains) and
the full-length captures in docs/features/user_flows/<role>/raw/, then writes
the same interactive page as the admin flow (shared renderer in flow_page.py).

Usage: python3 scripts/build_user_flow.py <employee|client|family>
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from flow_page import render_page  # noqa: E402
from build_admin_flow import png_size  # noqa: E402

BASE = os.path.join(ROOT, "docs", "features", "user_flows")


def scroll_files_for(raw, node_id):
    d = os.path.join(raw, "scroll")
    if not os.path.isdir(d):
        return []
    names = [
        n for n in os.listdir(d)
        if n.startswith(node_id + "_s") and n.endswith(".png") and not n.endswith("_s1.png")
    ]

    def num(n):
        try:
            return int(n.rsplit("_s", 1)[1].split(".")[0])
        except Exception:
            return 0

    return ["scroll/" + n for n in sorted(names, key=num)]


def build(role):
    role_dir = os.path.join(BASE, role)
    raw = os.path.join(role_dir, "raw")
    cfg = json.load(open(os.path.join(role_dir, "flow_config.json")))
    nodes = []
    for n in cfg["nodes"]:
        node = {
            "id": n["id"],
            "title": n["title"],
            "subtitle": n.get("subtitle", ""),
            "domain": n["domain"],
            "kind": n.get("kind", "tile"),
            "parents": n.get("parents", [n.get("parent")] if n.get("parent") else []),
            "screens": [f"{n['id']}.png"],
        }
        if n.get("parent"):
            node["parent"] = n["parent"]
        fp = os.path.join(raw, "full", n["id"] + ".png")
        if os.path.exists(fp):
            node["full"] = "full/" + n["id"] + ".png"
            sz = png_size(fp)
            if sz:
                node["fullSize"] = sz
        sc = scroll_files_for(raw, n["id"])
        if sc:
            node["scrolls"] = sc
        nodes.append(node)

    edges = []
    for n in nodes:
        for p in n["parents"]:
            if not p:
                continue
            label = "Open" if n["domain"] == "home" else ("Tile" if n["kind"] == "tile" else "Drill-down")
            edges.append({"from": p, "to": n["id"], "label": label})
    flow = {
        "title": cfg["title"],
        "role": role,
        "domains": cfg["domains"],
        "domainEntry": cfg.get("domainEntry", {}),
        "nodes": nodes,
        "edges": edges,
    }
    json.dump(flow, open(os.path.join(role_dir, "flow.json"), "w"), indent=2)

    # Mermaid
    lines = ["flowchart LR"]
    for d in cfg["domains"]:
        ids = [n["id"] for n in nodes if n["domain"] == d["id"]]
        if not ids:
            continue
        lines.append(f'  subgraph {d["id"]}["{d["title"]}"]')
        for n in nodes:
            if n["domain"] == d["id"]:
                lines.append(f'    {n["id"].replace("-", "_")}["{n["title"].replace(chr(34), chr(39))}"]')
        lines.append("  end")
    for e in edges:
        lines.append(f'  {e["from"].replace("-", "_")} --> {e["to"].replace("-", "_")}')
    open(os.path.join(role_dir, "flow.mmd"), "w").write("\n".join(lines) + "\n")

    shots, fulls, scrolls = {}, {}, {}
    for n in nodes:
        shots[n["id"]] = ["raw/" + s for s in n["screens"] if os.path.exists(os.path.join(raw, s))]
        if n.get("full"):
            fulls[n["id"]] = "raw/" + n["full"]
        sc = ["raw/" + s for s in n.get("scrolls", []) if os.path.exists(os.path.join(raw, s))]
        if sc:
            scrolls[n["id"]] = sc
    colors = {k: tuple(v) for k, v in cfg["colors"].items()}
    html = render_page(
        flow,
        shots,
        fulls,
        scrolls,
        title=cfg["title"],
        meta=cfg["meta"],
        footer=cfg["footer"],
        domain_colors=colors,
    )
    out = os.path.join(role_dir, "index.html")
    open(out, "w").write(html)
    print(f"{role}: nodes={len(nodes)} edges={len(edges)} html={len(html) // 1024}KB -> {out}")


if __name__ == "__main__":
    build(sys.argv[1] if len(sys.argv) > 1 else "employee")
