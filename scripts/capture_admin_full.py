#!/usr/bin/env python3
"""Full-length (scroll-stitched) captures of admin screens.

Drives the emulator like capture_admin_flow.py, but instead of one viewport
shot per screen it scrolls the screen to the bottom, keeps every scrolled
viewport frame (raw/scroll/<id>_sN.png) and stitches them into one tall image
(raw/full/<id>.png). Fixed chrome (app bar, bottom nav) is detected from the
frames and kept once.

Usage:
  python3 scripts/capture_admin_full.py tiles [id ...]   # Command Desk tiles
  python3 scripts/capture_admin_full.py base             # dashboard + command desk
  python3 scripts/capture_admin_full.py settings         # Settings + its sub-screens
  python3 scripts/capture_admin_full.py one <title> <id>
"""
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture_admin_flow as flow  # noqa: E402

W, H = 1080, 2400
RAW = flow.RAW
FULL = os.path.join(RAW, "full")
SCROLL = os.path.join(RAW, "scroll")
os.makedirs(FULL, exist_ok=True)
os.makedirs(SCROLL, exist_ok=True)


def screencap(path):
    data = subprocess.run(
        ["adb", "-s", flow.DEVICE, "exec-out", "screencap", "-p"],
        capture_output=True,
        timeout=30,
    ).stdout
    with open(path, "wb") as f:
        f.write(data)
    return path


def gray(path, w, h):
    res = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-i", path,
            "-vf", f"scale={w}:{h}:flags=area",
            "-pix_fmt", "gray", "-f", "rawvideo", "-",
        ],
        capture_output=True,
    )
    return res.stdout


def row_sigs(data, w, h, samples=18):
    step = max(1, w // samples)
    return [tuple(data[y * w + x] for x in range(0, w, step)) for y in range(h)]


def _cost(a, b):
    return sum(abs(p - q) for p, q in zip(a, b))


def _best_dy(sa, sb, rows, dy_range, skip_top, skip_bot):
    best = None
    for dy in dy_range:
        total = 0
        n = 0
        for y in range(skip_top, rows - skip_bot):
            if y + dy < rows:
                total += _cost(sa[y + dy], sb[y])
                n += 1
        if n < rows * 0.25:
            continue
        avg = total / n
        if best is None or avg < best[0]:
            best = (avg, dy)
    return best


def _sig_cost(sa, sb, rows, dy, skip_top, skip_bot):
    total = 0
    n = 0
    for y in range(skip_top, rows - skip_bot):
        if y + dy < rows:
            total += _cost(sa[y + dy], sb[y])
            n += 1
    return (total / n, n) if n else (None, 0)


def find_shift(prev_path, next_path):
    """Pixels the content moved up between the two frames (0 if none).

    A full search at 1/8 scale (135 x 300) followed by a 1/4-scale refine.
    Table-like screens repeat similar rows, so a coarse 1/20 pass can lock onto
    the wrong row; 1/8 keeps the signal sharp enough to pick the true offset.
    """
    a8 = row_sigs(gray(prev_path, 135, 300), 135, 300, samples=24)
    b8 = row_sigs(gray(next_path, 135, 300), 135, 300, samples=24)
    coarse = []
    for dy in range(1, 230):
        c, n = _sig_cost(a8, b8, 300, dy, 40, 20)
        if c is not None and n >= 35:
            coarse.append((c, dy))
    if not coarse:
        return 0
    coarse.sort()
    # Refine at 1/4 scale (270 x 600) around the best coarse offset.
    a4 = row_sigs(gray(prev_path, 270, 600), 270, 600, samples=30)
    b4 = row_sigs(gray(next_path, 270, 600), 270, 600, samples=30)
    zero_cost, _ = _sig_cost(a4, b4, 600, 0, 100, 60)
    if zero_cost is not None and zero_cost < 3:
        return 0  # identical frames
    d0 = coarse[0][1] * 8 // 4
    fine = []
    for dy in range(max(1, d0 - 5), d0 + 6):
        c, n = _sig_cost(a4, b4, 600, dy, 100, 60)
        if c is not None and n >= 30:
            fine.append((c, dy))
    if not fine:
        return coarse[0][1] * 8
    fine.sort()
    if zero_cost is not None and fine[0][0] >= zero_cost * 0.85:
        return 0
    return fine[0][1] * 4


def _same_row_prefix(path_a, path_b, from_top=True, scale=270, h=600, tol=1.6, cap=800):
    """Height of the fixed chrome at the top (or bottom): rows that stay put
    across the two frames. Isolated mismatching rows (borders, shadows) are
    tolerated; three mismatching rows in a row end the scan."""
    da = gray(path_a, scale, h)
    db = gray(path_b, scale, h)
    order = range(h) if from_top else range(h - 1, -1, -1)
    scanned = 0
    last_good = 0
    bad_run = 0
    for y in order:
        scanned += 1
        ra = da[y * scale:(y + 1) * scale]
        rb = db[y * scale:(y + 1) * scale]
        diff = sum(abs(p - q) for p, q in zip(ra, rb)) / scale
        if diff <= tol:
            bad_run = 0
            last_good = scanned
        else:
            bad_run += 1
            if bad_run >= 3:
                break
        if last_good * 4 >= cap:
            break
    return last_good * 4


def scroll_capture(screen_id, max_frames=16, swipe_ms=1000, settle=1.8):
    """Screenshot the screen at the top, then after each scroll until the bottom.

    Uses a short, slow swipe (500 px over 1 s) so the list does not fling past
    the next frame — a long swipe keeps scrolling after release and leaves too
    little overlap for reliable stitching on table-heavy screens.
    """
    frames = []
    top = screencap(os.path.join(SCROLL, f"{screen_id}_s1.png"))
    frames.append(top)
    probe = os.path.join(SCROLL, f"_probe_{screen_id}.png")
    for i in range(2, max_frames + 1):
        flow.adb("shell", "input", "swipe", "540", "1600", "540", "1100", str(swipe_ms))
        time.sleep(settle)
        screencap(probe)
        d = find_shift(frames[-1], probe)
        if d <= 0:
            break
        # Keep even a small final scroll: the last rows of the page can sit
        # just past the previous viewport and would otherwise be cut off.
        dest = os.path.join(SCROLL, f"{screen_id}_s{i}.png")
        shutil.move(probe, dest)
        frames.append(dest)
        if d <= 12:
            break
    if os.path.exists(probe):
        os.remove(probe)
    return frames


FAB_ZONE = 300  # px above the footer where floating buttons (FABs) overlay content


def stitch(frames, out_path):
    if len(frames) == 1:
        shutil.copyfile(frames[0], out_path)
        return H
    shifts = [find_shift(frames[i - 1], frames[i]) for i in range(1, len(frames))]
    offsets = [0]
    for d in shifts:
        offsets.append(offsets[-1] + d)
    h0 = _same_row_prefix(frames[0], frames[1], from_top=True)
    hf = _same_row_prefix(frames[0], frames[-1], from_top=False)
    content_view = H - h0 - hf
    if content_view < H * 0.3:  # implausible chrome detection; fall back
        h0, hf = 0, 0
        content_view = H
    content_end = H - hf
    fab_start = max(h0, content_end - FAB_ZONE)
    crops = []  # (frame path, y, height)

    def add_rows(frame_idx, start, end):
        """Content rows [start, end) of frame_idx; rows under a floating
        button are taken from the next frame, where the same content sits
        higher up and is not covered."""
        if end <= start:
            return
        d_next = shifts[frame_idx] if frame_idx < len(frames) - 1 else None
        cut = min(end, max(start, fab_start))
        if cut > start:
            crops.append((frames[frame_idx], start, cut - start))
        if end > cut:
            if (
                d_next is not None
                and cut - d_next >= h0
                and cut - d_next + (end - cut) <= fab_start
            ):
                crops.append((frames[frame_idx + 1], cut - d_next, end - cut))
            else:
                crops.append((frames[frame_idx], cut, end - cut))

    if h0 > 0:
        crops.append((frames[0], 0, h0))  # fixed header, kept once
    add_rows(0, h0, content_end)
    covered = content_view
    for i in range(1, len(frames)):
        start = h0 + (covered - offsets[i])
        if start < content_end:
            add_rows(i, start, content_end)
        covered = offsets[i] + content_view
    if hf > 0:
        crops.append((frames[-1], content_end, hf))
    total_h = sum(c[2] for c in crops)

    cmd = ["ffmpeg", "-v", "error", "-y"]
    for path, _, _ in crops:
        cmd += ["-i", path]
    filters = [
        f"[{i}:v]crop={W}:{h}:0:{y}[v{i}]" for i, (_, y, h) in enumerate(crops)
    ]
    labels = "".join(f"[v{i}]" for i in range(len(crops)))
    graph = ";".join(filters) + f";{labels}vstack=inputs={len(crops)}[out]"
    cmd += ["-filter_complex", graph, "-map", "[out]", "-frames:v", "1", out_path]
    subprocess.run(cmd, check=True, capture_output=True)
    return total_h


def restitch_all():
    """Re-run stitch() from the saved scroll frames (no device needed)."""
    ids = sorted(
        n[: -len("_s1.png")]
        for n in os.listdir(SCROLL)
        if n.endswith("_s1.png") and not n.startswith("_")
    )
    for sid in ids:
        frames = []
        i = 1
        while os.path.exists(os.path.join(SCROLL, f"{sid}_s{i}.png")):
            frames.append(os.path.join(SCROLL, f"{sid}_s{i}.png"))
            i += 1
        out = os.path.join(FULL, sid + ".png")
        h = stitch(frames, out)
        print(f"restitched {sid} frames={len(frames)} full={W}x{h}", flush=True)


def scroll_to_top(max_swipes=10):
    """Swipe down until the screen stops moving."""
    prev = screencap(os.path.join(SCROLL, "_top_probe.png"))
    for _ in range(max_swipes):
        flow.adb("shell", "input", "swipe", "540", "900", "540", "2100", "300")
        time.sleep(0.8)
        cur = screencap(os.path.join(SCROLL, "_top_probe2.png"))
        moved = find_shift(cur, prev)  # content moved down => prev is "up" of cur
        os.replace(cur, prev)
        if moved <= 8:
            break
    os.remove(prev)


def capture_screen(screen_id, wait=0.6):
    """Capture the currently shown screen as a full-length image."""
    time.sleep(wait)
    scroll_to_top()
    nodes = flow.dump()
    perm = flow.find(nodes, lambda l: "While using the app" in l or "Only this time" in l)
    if perm:
        deny = flow.find(nodes, lambda l: l.strip().lower() in ("don't allow", "deny", "cancel"))
        if deny:
            flow.tap(deny["cx"], deny["cy"])
            time.sleep(1.0)
    frames = scroll_capture(screen_id)
    out = os.path.join(FULL, screen_id + ".png")
    total_h = stitch(frames, out)
    # top viewport shot stays the card thumbnail source
    shutil.copyfile(frames[0], os.path.join(RAW, screen_id + ".png"))
    print(f"ok {screen_id} frames={len(frames)} full={W}x{total_h}", flush=True)
    return out


def capture_tile_full(tile_id, title, wait=3.0):
    if not flow.on_command_desk():
        if not flow.go_to_command_desk():
            print(f"!! cannot reach Command Desk for {tile_id}", flush=True)
            return False
    flow.clear_search()
    if not flow.search_and_open(title):
        print(f"!! no result for {tile_id} ({title})", flush=True)
        return False
    time.sleep(wait)
    capture_screen(tile_id)
    flow.back()
    time.sleep(1.2)
    for _ in range(3):
        if flow.on_command_desk():
            break
        flow.back()
        time.sleep(1.0)
    return True


def open_settings():
    """From the admin home dashboard, open Settings via the header gear."""
    nodes = flow.dump()
    gear = flow.find(
        nodes,
        lambda l: l.strip().lower() in ("settings", "open settings", "settings menu"),
    )
    if gear:
        flow.tap(gear["cx"], gear["cy"])
        time.sleep(1.5)
        return True
    # fall back: dashboard header gear (top-right)
    flow.tap(967, 173)
    time.sleep(1.5)
    return True


def back_to_settings_top(max_swipes=8):
    for _ in range(max_swipes):
        nodes = flow.dump()
        if flow.find(nodes, lambda l: "change password" in l.lower()):
            return nodes
        flow.adb("shell", "input", "swipe", "540", "900", "540", "2100", "350")
        time.sleep(0.5)
    return flow.dump()


def open_settings_item(title, max_swipes=6):
    for _ in range(max_swipes + 1):
        nodes = flow.dump()
        item = flow.find(
            nodes,
            lambda l: l.strip().lower() == title.lower()
            or l.strip().lower().startswith(title.lower() + "\n"),
        )
        if item is None:
            item = flow.find(nodes, lambda l: title.lower() in l.lower())
        if item and item["bounds"][1] > 250 and item["bounds"][3] < H - 120:
            flow.tap(item["cx"], item["cy"])
            time.sleep(1.8)
            return True
        flow.adb("shell", "input", "swipe", "540", "1700", "540", "900", "500")
        time.sleep(0.8)
    return False


def capture_settings():
    if not flow.go_to_command_desk():
        print("!! cannot reach Command Desk", flush=True)
        return
    # Command Desk -> Home tab -> dashboard header gear
    nodes = flow.dump()
    home = flow.find(nodes, lambda l: l.strip().upper() == "HOME")
    if home is None:
        flow.back()
        time.sleep(1.0)
        for _ in range(4):
            nodes = flow.dump()
            if flow.find(nodes, lambda l: l.strip().upper() == "HOME"):
                break
            flow.back()
            time.sleep(1.0)
    nodes = flow.dump()
    home = flow.find(nodes, lambda l: l.strip().upper() == "HOME")
    if home:
        flow.tap(home["cx"], home["cy"])
        time.sleep(2.0)
    open_settings()
    capture_screen("settings")
    subs = [
        ("Change Password", "settings-change-password"),
        ("Date Format", "settings-date-format"),
        ("Theme", "settings-theme"),
        ("Submit Feedback", "settings-feedback"),
        ("Payment Settings", "payment-settings"),
    ]
    for title, sid in subs:
        back_to_settings_top()
        if not open_settings_item(title):
            print(f"!! settings item not found: {title}", flush=True)
            continue
        capture_screen(sid)
        flow.back()
        time.sleep(1.2)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "base"
    if mode == "base":
        # Dashboard home
        nodes = flow.dump()
        home = flow.find(nodes, lambda l: l.strip().upper() == "HOME")
        if home:
            flow.tap(home["cx"], home["cy"])
            time.sleep(2.0)
        capture_screen("admin_dashboard")
        if not flow.go_to_command_desk():
            print("!! cannot reach Command Desk", flush=True)
            return
        flow.clear_search()
        flow.adb("shell", "input", "keyevent", "4")
        time.sleep(0.8)
        flow.clear_search()
        time.sleep(0.5)
        capture_screen("command_desk")
    elif mode == "tiles":
        only = set(sys.argv[2:]) if len(sys.argv) > 2 else None
        for tile_id, title in flow.TILES:
            if only and tile_id not in only:
                continue
            try:
                capture_tile_full(tile_id, title)
            except Exception as exc:  # keep going; report failures
                print(f"!! error {tile_id}: {exc}", flush=True)
                try:
                    flow.back()
                except Exception:
                    pass
    elif mode == "settings":
        capture_settings()
    elif mode == "one":
        title = sys.argv[2]
        tile_id = sys.argv[3]
        print(capture_tile_full(tile_id, title))
    elif mode == "restitch":
        restitch_all()


if __name__ == "__main__":
    main()
