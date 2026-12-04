#!/usr/bin/env python3
# Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
# Unified Python Vision & PDF Vector Kernel for `deck_cli.mjs` (zero inline code duplication).

import json
import math
import os
import re
import sys


def load_cfg():
    if len(sys.argv) < 3:
        raise SystemExit("Usage: vision_kernel.py <subcommand> <json_or_->")
    raw = sys.stdin.read() if sys.argv[2] == "-" else sys.argv[2]
    return sys.argv[1], json.loads(raw)


def to_hex(c):
    if isinstance(c, (list, tuple)) and len(c) >= 3:
        return "#{:02X}{:02X}{:02X}".format(
            max(0, min(255, int(round(c[0] * 255)))),
            max(0, min(255, int(round(c[1] * 255)))),
            max(0, min(255, int(round(c[2] * 255)))),
        )
    return None


def rgb_to_hex(rgb):
    return "#{:02X}{:02X}{:02X}".format(int(rgb[0]), int(rgb[1]), int(rgb[2]))


def median_rgb(pixels):
    if not pixels:
        return (255, 255, 255)
    rs = sorted(p[0] for p in pixels)
    gs = sorted(p[1] for p in pixels)
    bs = sorted(p[2] for p in pixels)
    m = len(pixels) // 2
    return (rs[m], gs[m], bs[m])


def open_fitz():
    try:
        import pymupdf as fitz
        return fitz
    except Exception:
        try:
            import fitz
            return fitz
        except Exception:
            return None


def items_to_svg(items, sx, sy, close_path=True):
    parts = []
    cur = None
    for it in items:
        k = it[0]
        if k == "l":
            p1 = (round(it[1].x * sx, 1), round(it[1].y * sy, 1))
            p2 = (round(it[2].x * sx, 1), round(it[2].y * sy, 1))
            if cur != p1:
                parts.append(f"M {p1[0]} {p1[1]}")
            parts.append(f"L {p2[0]} {p2[1]}")
            cur = p2
        elif k == "c":
            p1 = (round(it[1].x * sx, 1), round(it[1].y * sy, 1))
            p2 = (round(it[2].x * sx, 1), round(it[2].y * sy, 1))
            p3 = (round(it[3].x * sx, 1), round(it[3].y * sy, 1))
            p4 = (round(it[4].x * sx, 1), round(it[4].y * sy, 1))
            if cur != p1:
                parts.append(f"M {p1[0]} {p1[1]}")
            parts.append(f"C {p2[0]} {p2[1]} {p3[0]} {p3[1]} {p4[0]} {p4[1]}")
            cur = p4
        elif k == "re" and len(it) >= 2:
            r = it[1]
            x0, y0 = round(r.x0 * sx, 1), round(r.y0 * sy, 1)
            x1, y1 = round(r.x1 * sx, 1), round(r.y1 * sy, 1)
            parts.append(f"M {x0} {y0} L {x1} {y0} L {x1} {y1} L {x0} {y1} Z")
            cur = (x0, y0)
        elif k == "qu" and len(it) >= 2:
            q = it[1]
            pts = [
                (round(q.ul.x * sx, 1), round(q.ul.y * sy, 1)),
                (round(q.ur.x * sx, 1), round(q.ur.y * sy, 1)),
                (round(q.lr.x * sx, 1), round(q.lr.y * sy, 1)),
                (round(q.ll.x * sx, 1), round(q.ll.y * sy, 1)),
            ]
            parts.append(f"M {pts[0][0]} {pts[0][1]} L {pts[1][0]} {pts[1][1]} L {pts[2][0]} {pts[2][1]} L {pts[3][0]} {pts[3][1]} Z")
            cur = pts[0]
    if parts and close_path and not parts[-1].endswith("Z"):
        parts.append("Z")
    return " ".join(parts)


def compute_items_bbox(items, sx, sy):
    xs = []
    ys = []
    for it in items:
        k = it[0]
        if k == "l":
            xs.extend((it[1].x * sx, it[2].x * sx))
            ys.extend((it[1].y * sy, it[2].y * sy))
        elif k == "c":
            xs.extend((it[1].x * sx, it[2].x * sx, it[3].x * sx, it[4].x * sx))
            ys.extend((it[1].y * sy, it[2].y * sy, it[3].y * sy, it[4].y * sy))
        elif k == "re" and len(it) >= 2:
            r = it[1]
            xs.extend((r.x0 * sx, r.x1 * sx))
            ys.extend((r.y0 * sy, r.y1 * sy))
        elif k == "qu" and len(it) >= 2:
            q = it[1]
            for pt in (q.ul, q.ur, q.lr, q.ll):
                xs.append(pt.x * sx)
                ys.append(pt.y * sy)
    if not xs or not ys:
        return None
    x0, x1 = round(min(xs), 1), round(max(xs), 1)
    y0, y1 = round(min(ys), 1), round(max(ys), 1)
    return [x0, y0, round(max(1.0, x1 - x0), 1), round(max(1.0, y1 - y0), 1)]


def _extract_raw_item_segments(raw_items, sx, sy):
    pts = []
    jumps = 0
    prev_end = None
    for it in raw_items:
        k = it[0]
        if k == "l":
            p1 = (it[1].x * sx, it[1].y * sy)
            p2 = (it[2].x * sx, it[2].y * sy)
            if prev_end is not None and math.hypot(p1[0] - prev_end[0], p1[1] - prev_end[1]) > 2.5:
                jumps += 1
            pts.append(p1)
            pts.append(p2)
            prev_end = p2
        elif k == "c":
            p1 = (it[1].x * sx, it[1].y * sy)
            p4 = (it[4].x * sx, it[4].y * sy)
            if prev_end is not None and math.hypot(p1[0] - prev_end[0], p1[1] - prev_end[1]) > 2.5:
                jumps += 1
            pts.append(p1)
            pts.append(p4)
            prev_end = p4
        elif k == "re" and len(it) >= 2:
            r = it[1]
            x0, y0, x1, y1 = r.x0 * sx, r.y0 * sy, r.x1 * sx, r.y1 * sy
            if prev_end is not None:
                jumps += 1
            pts.extend([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])
            prev_end = (x0, y0)
        elif k == "qu" and len(it) >= 2:
            q = it[1]
            if prev_end is not None:
                jumps += 1
            pts.extend([
                (q.ul.x * sx, q.ul.y * sy),
                (q.ur.x * sx, q.ur.y * sy),
                (q.lr.x * sx, q.lr.y * sy),
                (q.ll.x * sx, q.ll.y * sy),
            ])
            prev_end = (q.ul.x * sx, q.ul.y * sy)
    return pts, jumps


def detect_hollow_frame_path(raw_items, sx, sy, bx, by, bw, bh):
    """
    Detects PPT/WPS-exported dashed or thin solid rounded/rectangular outlines baked into PDF
    as filled paths (either high-segment dashed outlines `opCount >= 20` or 2-subpath concentric
    rectangular border rings `opCount >= 8` with `jumps >= 1`), preventing them from collapsing
    into opaque solid-colored rectangles that bury inner cards & text!
    """
    if len(raw_items) < 8 or bw < 36.0 or bh < 18.0:
        return None
    pts, jumps = _extract_raw_item_segments(raw_items, sx, sy)
    if len(pts) < 8:
        return None
    if len(raw_items) < 20 and jumps < 1:
        return None

    band = min(14.0, max(4.5, min(bw, bh) * 0.24))
    x_max = bx + bw
    y_max = by + bh
    perim_cnt = 0
    top_cnt = bot_cnt = left_cnt = right_cnt = 0
    insets = []
    corner_tol = min(5.0, bw * 0.04, bh * 0.14)
    corner_hits = 0

    for px, py in pts:
        d_left = px - bx
        d_right = x_max - px
        d_top = py - by
        d_bot = y_max - py
        d_edge = min(d_left, d_right, d_top, d_bot)
        if d_edge <= band:
            perim_cnt += 1
            insets.append(max(0.0, d_edge))
            if d_top <= band:
                top_cnt += 1
            if d_bot <= band:
                bot_cnt += 1
            if d_left <= band:
                left_cnt += 1
            if d_right <= band:
                right_cnt += 1
        if (d_left <= corner_tol or d_right <= corner_tol) and (d_top <= corner_tol or d_bot <= corner_tol):
            corner_hits += 1

    n = float(len(pts))
    if perim_cnt / n < 0.90:
        return None
    # Require all 4 sides to have perimeter presence (avoids misclassifying single lines or L-brackets)
    min_side = max(2, int(n * 0.03))
    if top_cnt < min_side or bot_cnt < min_side or left_cnt < min_side or right_cnt < min_side:
        return None

    insets.sort()
    p90_inset = insets[min(len(insets) - 1, int(len(insets) * 0.90))]
    stroke_w = round(max(1.2, min(3.5, p90_inset if p90_inset >= 0.8 else 1.5)), 1)
    is_dashed = jumps >= 6
    is_rounded = (corner_hits / n) < 0.04
    return {
        "isHollowFrame": True,
        "frameStyle": "dashed" if is_dashed else "solid",
        "isRounded": is_rounded,
        "strokeW": stroke_w,
    }


def simplify_complex_path_to_svg(raw_items, sx, sy, bx, by, bw, bh, close_path=True):
    """Simplifies >48-op vector silhouettes via RDP into lightweight <=44-vertex <a:custGeom> SVG paths."""
    if bw < 16.0 and bh < 16.0:
        return None
    pts, _ = _extract_raw_item_segments(raw_items, sx, sy)
    if len(pts) < 4:
        return None
    # Deduplicate consecutive near-identical points before RDP
    dedup = [pts[0]]
    for pt in pts[1:]:
        if math.hypot(pt[0] - dedup[-1][0], pt[1] - dedup[-1][1]) >= 0.8:
            dedup.append(pt)
    if len(dedup) < 3:
        return None
    eps = 1.6
    simp = rdp_simplify(dedup, epsilon=eps)
    while len(simp) > 44 and eps < 16.0:
        eps *= 1.5
        simp = rdp_simplify(dedup, epsilon=eps)
    if len(simp) < 2:
        return None
    parts = [f"M {round(simp[0][0], 1)} {round(simp[0][1], 1)}"] + [
        f"L {round(p[0], 1)} {round(p[1], 1)}" for p in simp[1:]
    ]
    if close_path and len(simp) >= 3:
        parts.append("Z")
    return {
        "svgPath": " ".join(parts),
        "viewBox": [bx, by, bw, bh],
    }


def _point_line_dist(pt, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    if dx == 0.0 and dy == 0.0:
        return math.hypot(pt[0] - a[0], pt[1] - a[1])
    t = max(0.0, min(1.0, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    px, py = a[0] + t * dx, a[1] + t * dy
    return math.hypot(pt[0] - px, pt[1] - py)


def rdp_simplify(points, epsilon=1.8):
    if len(points) <= 2:
        return list(points)
    start, end = points[0], points[-1]
    max_d = -1.0
    idx = 0
    for i in range(1, len(points) - 1):
        d = _point_line_dist(points[i], start, end)
        if d > max_d:
            max_d = d
            idx = i
    if max_d > epsilon:
        left = rdp_simplify(points[: idx + 1], epsilon)
        right = rdp_simplify(points[idx:], epsilon)
        return left[:-1] + right
    return [start, end]


def extract_elongated_stroke_path(raw_items, sx, sy, bx, by, bw, bh):
    """Skeletonizes high-segment elongated filled marker/underline/strikethrough paths into clean RDP polylines."""
    if bw < 12 or bh < 4:
        return None
    ratio = max(bw / max(1.0, bh), bh / max(1.0, bw))
    if ratio < 2.2:
        return None
    pts = []
    for it in raw_items:
        k = it[0]
        if k == "l":
            pts.append((it[1].x * sx, it[1].y * sy))
            pts.append((it[2].x * sx, it[2].y * sy))
        elif k == "c":
            pts.append((it[1].x * sx, it[1].y * sy))
            pts.append((it[4].x * sx, it[4].y * sy))
    if len(pts) < 6:
        return None

    bins = 10
    center_pts = []
    thicks = []
    if bw >= bh:
        xmin = min(p[0] for p in pts)
        xmax = max(p[0] for p in pts)
        span = max(1.0, xmax - xmin)
        for k in range(bins):
            lo = xmin + span * k / bins
            hi = xmin + span * (k + 1) / bins + (0.01 if k == bins - 1 else 0.0)
            ys = [p[1] for p in pts if lo <= p[0] <= hi]
            if ys:
                center_pts.append((round((lo + hi) * 0.5, 1), round((min(ys) + max(ys)) * 0.5, 1)))
                thicks.append(max(ys) - min(ys))
    else:
        ymin = min(p[1] for p in pts)
        ymax = max(p[1] for p in pts)
        span = max(1.0, ymax - ymin)
        for k in range(bins):
            lo = ymin + span * k / bins
            hi = ymin + span * (k + 1) / bins + (0.01 if k == bins - 1 else 0.0)
            xs = [p[0] for p in pts if lo <= p[1] <= hi]
            if xs:
                center_pts.append((round((min(xs) + max(xs)) * 0.5, 1), round((lo + hi) * 0.5, 1)))
                thicks.append(max(xs) - min(xs))

    if len(center_pts) < 2 or not thicks:
        return None
    thicks.sort()
    med_thick = thicks[len(thicks) // 2]
    # Reject solid filled bars that occupy nearly the whole thickness without diagonal slant
    if med_thick > max(26.0, min(bw, bh) * 0.88):
        return None

    simplified = rdp_simplify(center_pts, epsilon=1.8)
    if len(simplified) > 16:
        simplified = rdp_simplify(center_pts, epsilon=3.5)
    parts = [f"M {simplified[0][0]} {simplified[0][1]}"] + [f"L {p[0]} {p[1]}" for p in simplified[1:]]
    stroke_w = round(max(2.0, min(16.0, med_thick * 0.68)), 1)
    return {
        "svgPath": " ".join(parts),
        "viewBox": [bx, by, bw, bh],
        "strokeW": stroke_w,
    }


def _bbox_iou_and_overlap(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    area_a = max(1e-3, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-3, (b[2] - b[0]) * (b[3] - b[1]))
    iou = inter / max(1e-3, area_a + area_b - inter)
    ov_min = inter / min(area_a, area_b)
    return iou, ov_min


def measure_tilt(sub_rgb, min_angle=3, min_share=0.09, min_val=28000.0, max_side=440.0, mag_thresh=140.0, square_size=None):
    """Unified Sobel angle-histogram tilt detector (OOXML convention: +deg = CW right-lean \\, -deg = CCW left-lean /)."""
    from PIL import Image

    if square_size:
        gw, gh = square_size, square_size
    else:
        w, h = sub_rgb.size
        scale = min(1.0, max_side / max(1, max(w, h)))
        gw, gh = max(24, int(w * scale)), max(24, int(h * scale))

    gray = sub_rgb.resize((gw, gh), Image.Resampling.BILINEAR).convert("L")
    px = gray.load()
    bins = {}
    total_mag = 0.0
    for y in range(2, gh - 2):
        for x in range(2, gw - 2):
            gx = (px[x + 1, y - 1] + 2 * px[x + 1, y] + px[x + 1, y + 1]) - (
                px[x - 1, y - 1] + 2 * px[x - 1, y] + px[x - 1, y + 1]
            )
            gy = (px[x - 1, y + 1] + 2 * px[x, y + 1] + px[x + 1, y + 1]) - (
                px[x - 1, y - 1] + 2 * px[x, y - 1] + px[x + 1, y - 1]
            )
            mag = math.hypot(gx, gy)
            if mag < mag_thresh:
                continue
            rel = ((math.degrees(math.atan2(gy, gx)) + 45.0) % 90.0) - 45.0
            b = int(round(rel))
            bins[b] = bins.get(b, 0.0) + mag
            total_mag += mag

    if total_mag < 1e-3:
        return {"dominantTiltDeg": 0, "tiltDirection": "upright", "tiltConfidence": 0.0, "share": 0.0}

    non_ortho = [
        (ang, sum(bins.get(ang + d, 0.0) for d in (-1, 0, 1)))
        for ang in range(-40, 41)
        if abs(ang) >= min_angle
    ]
    best_ang, best_val = max(non_ortho, key=lambda kv: kv[1])
    share = best_val / max(1.0, total_mag)
    if share >= min_share and best_val >= min_val:
        return {
            "dominantTiltDeg": int(best_ang),
            "tiltDirection": "clockwise" if best_ang > 0 else "counterclockwise",
            "tiltConfidence": round(min(1.0, share * 2.5), 2),
            "share": round(share, 3),
        }
    return {
        "dominantTiltDeg": 0,
        "tiltDirection": "upright",
        "tiltConfidence": round(share, 2),
        "share": round(share, 3),
    }


def calc_edge_similarity(ri, gi):
    from PIL import Image, ImageFilter

    # Mild 3x3 MaxFilter dilation absorbs 1–2px cross-font baseline jitter so real 1:1 structural layouts
    # are not penalized down to zero while flattened cookie-cutter grids still score low.
    # Strip the 2px FIND_EDGES outer frame + 1px MaxFilter border so blank/abandoned slides cannot get
    # ~45% free fake intersection energy from identical image-frame border artifacts!
    re = (
        ri.resize((320, 180), Image.Resampling.BILINEAR)
        .convert("L")
        .filter(ImageFilter.FIND_EDGES)
        .crop((2, 2, 318, 178))
        .filter(ImageFilter.MaxFilter(3))
        .crop((1, 1, 315, 175))
    )
    ge = (
        gi.resize((320, 180), Image.Resampling.BILINEAR)
        .convert("L")
        .filter(ImageFilter.FIND_EDGES)
        .crop((2, 2, 318, 178))
        .filter(ImageFilter.MaxFilter(3))
        .crop((1, 1, 315, 175))
    )
    rdata = re.get_flattened_data() if hasattr(re, "get_flattened_data") else re.getdata()
    gdata = ge.get_flattened_data() if hasattr(ge, "get_flattened_data") else ge.getdata()
    inter = 0.0
    union = 0.0
    for a, b in zip(rdata, gdata):
        if a > 32 or b > 32:
            inter += min(a, b)
            union += max(a, b)
    if union < 1e-3:
        return 100.0
    return round(min(100.0, 100.0 * inter / union), 1)


def measure_non_ortho_contour_share(im_rgb):
    """Returns the fraction of strong Sobel edge magnitude oriented >8 deg away from horizontal/vertical."""
    from PIL import Image

    gw, gh = 220, 124
    # Crop body region (skip top/bottom chrome bars)
    w, h = im_rgb.size
    body = im_rgb.crop((0, int(h * 0.14), w, int(h * 0.93))).resize((gw, gh), Image.Resampling.BILINEAR).convert("L")
    px = body.load()
    total_mag = 0.0
    non_ortho_mag = 0.0
    for y in range(2, gh - 2):
        for x in range(2, gw - 2):
            gx = (px[x + 1, y - 1] + 2 * px[x + 1, y] + px[x + 1, y + 1]) - (
                px[x - 1, y - 1] + 2 * px[x - 1, y] + px[x - 1, y + 1]
            )
            gy = (px[x - 1, y + 1] + 2 * px[x, y + 1] + px[x + 1, y + 1]) - (
                px[x - 1, y - 1] + 2 * px[x, y - 1] + px[x + 1, y - 1]
            )
            mag = math.hypot(gx, gy)
            if mag < 110.0:
                continue
            total_mag += mag
            rel = abs(((math.degrees(math.atan2(gy, gx)) + 45.0) % 90.0) - 45.0)
            if rel >= 10.0:
                non_ortho_mag += mag
    if total_mag < 1e-3:
        return 0.0
    return round(non_ortho_mag / total_mag, 3)


def cmd_ref_diversity(cfg):
    """
    Reference-set visual diversity & non-orthogonal diagram contour analyzer (Pillow-only; works without LibreOffice).
    Used by `verify-master` to enforce the 4-guardrail `template_collapse_detected` gate cleanly without misfiring
    on uniform corporate templates or short pilot batches.
    """
    from PIL import Image, ImageFilter

    refs = cfg.get("refs") or []
    n = len(refs)
    if n == 0:
        return {
            "refCount": 0,
            "avgPairwiseEdgeSimPct": 100.0,
            "diverseRefs": False,
            "nonOrthoRefCount": 0,
            "nonOrthoShares": [],
        }

    edge_vecs = []
    non_ortho_shares = []
    non_ortho_count = 0
    for rp in refs:
        im = Image.open(rp).convert("RGB")
        w, h = im.size
        body = im.crop((0, int(h * 0.14), w, int(h * 0.93)))
        ed = (
            body.resize((160, 74), Image.Resampling.BILINEAR)
            .convert("L")
            .filter(ImageFilter.FIND_EDGES)
            .crop((2, 2, 158, 72))
            .filter(ImageFilter.MaxFilter(3))
            .crop((1, 1, 155, 69))
        )
        edge_vecs.append(list(ed.get_flattened_data() if hasattr(ed, "get_flattened_data") else ed.getdata()))
        no_share = measure_non_ortho_contour_share(im)
        non_ortho_shares.append(no_share)
        if no_share >= 0.24:
            non_ortho_count += 1

    # Compute pairwise body edge IoU across reference slides (sample evenly when n > 18)
    step = max(1, n // 16) if n > 18 else 1
    sim_sum = 0.0
    pair_cnt = 0
    for i in range(0, n, step):
        va = edge_vecs[i]
        for j in range(i + step, n, step):
            vb = edge_vecs[j]
            inter = 0.0
            union = 0.0
            for a, b in zip(va, vb):
                if a > 32 or b > 32:
                    inter += min(a, b)
                    union += max(a, b)
            sim_sum += (100.0 * inter / union) if union > 1e-3 else 100.0
            pair_cnt += 1

    avg_pair_sim = round(sim_sum / max(1, pair_cnt), 1) if pair_cnt > 0 else 100.0
    return {
        "refCount": n,
        "avgPairwiseEdgeSimPct": avg_pair_sim,
        "diverseRefs": bool(n >= 2 and avg_pair_sim < 55.0),
        "nonOrthoRefCount": non_ortho_count,
        "nonOrthoShares": non_ortho_shares[:40],
    }


def measure_photo_tile_pct(im_rgb):
    from PIL import Image, ImageStat

    tw, th = 40, 38
    w, h = im_rgb.size
    q_whole = im_rgb.quantize(colors=8, method=Image.Quantize.MEDIANCUT).convert("RGB")
    bg = sorted(q_whole.getcolors(maxcolors=32) or [], reverse=True)[0][1]
    photo_tiles = 0
    total_tiles = 0
    for y in range(0, h - th + 1, th):
        for x in range(0, w - tw + 1, tw):
            total_tiles += 1
            tile = im_rgb.crop((x, y, x + tw, y + th))
            st = ImageStat.Stat(tile)
            if sum(st.stddev) / 3.0 < 16.0:
                continue
            raw = tile.tobytes()
            n_px = max(1, len(raw) // 3)
            non_bg = 0
            uniq_all = set()
            uniq_chroma = set()
            for j in range(0, len(raw), 3):
                r, g, b = raw[j], raw[j + 1], raw[j + 2]
                if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) >= 45:
                    non_bg += 1
                    q = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
                    uniq_all.add(q)
                    if max(r, g, b) - min(r, g, b) >= 24:
                        uniq_chroma.add(q)
            if non_bg / float(n_px) >= 0.45 and len(uniq_all) >= 24 and len(uniq_chroma) >= 10:
                photo_tiles += 1
    return round(100.0 * photo_tiles / max(1, total_tiles), 1)


def cmd_render_pdf_page(cfg):
    pdf_path = cfg["pdfPath"]
    out_png = cfg["outPng"]
    page_no = int(cfg.get("pageNo", 1))
    dpi = int(cfg.get("dpi", 220))
    os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
    try:
        import pypdfium2 as pdfium
        doc = pdfium.PdfDocument(pdf_path)
        doc[page_no - 1].render(scale=float(dpi) / 72.0).to_pil().save(out_png)
        return {"ok": True, "outPng": out_png, "engine": "pypdfium2"}
    except Exception:
        fitz = open_fitz()
        if not fitz:
            raise RuntimeError("Neither pypdfium2 nor PyMuPDF is installed")
        doc = fitz.open(pdf_path)
        doc[page_no - 1].get_pixmap(dpi=dpi).save(out_png)
        return {"ok": True, "outPng": out_png, "engine": "pymupdf"}


def cmd_pdf_probe(cfg):
    fitz = open_fitz()
    if not fitz:
        return {"available": False, "pdfKind": "unknown", "reason": "PyMuPDF not installed"}
    pdf_path = cfg["pdfPath"]
    page_no = int(cfg.get("pageNo", 1))
    doc = fitz.open(pdf_path)
    if page_no < 1 or page_no > len(doc):
        return {"available": True, "pageCount": len(doc), "error": f"Page {page_no} out of range 1..{len(doc)}"}

    page = doc[page_no - 1]
    pw, ph = float(page.rect.width) or 1280.0, float(page.rect.height) or 720.0
    sx, sy = 1280.0 / pw, 720.0 / ph

    text_dict = page.get_text("dict")
    text_items = []
    for blk in text_dict.get("blocks", []):
        if blk.get("type") != 0:
            continue
        lines_txt = []
        max_sz = 0.0
        font_name = ""
        color_hex = None
        for ln in blk.get("lines", []):
            spans = []
            for sp in ln.get("spans", []):
                t = sp.get("text", "").strip()
                if not t:
                    continue
                spans.append(t)
                sz = float(sp.get("size", 0))
                if sz > max_sz:
                    max_sz = sz
                    font_name = sp.get("font", "")
                    c_int = sp.get("color", 0)
                    if isinstance(c_int, int):
                        color_hex = "#{:06X}".format(c_int & 0xFFFFFF)
            if spans:
                lines_txt.append("".join(spans))
        joined = "\n".join(lines_txt).strip()
        if not joined:
            continue
        x0, y0, x1, y1 = blk["bbox"]
        text_items.append({
            "bbox": [round(x0 * sx, 1), round(y0 * sy, 1), round((x1 - x0) * sx, 1), round((y1 - y0) * sy, 1)],
            "fontSizePt": round(max_sz * sy * 0.75, 1),
            "font": font_name,
            "color": color_hex,
            "text": joined[:140],
        })

    drawings = page.get_drawings()
    drawing_items = []
    for dr in drawings[:80]:
        r = dr.get("rect")
        if not r:
            continue
        w, h = (r.x1 - r.x0) * sx, (r.y1 - r.y0) * sy
        if w < 4 and h < 4:
            continue
        item_rec = {
            "bbox": [round(r.x0 * sx, 1), round(r.y0 * sy, 1), round(w, 1), round(h, 1)],
            "fill": to_hex(dr.get("fill")),
            "stroke": to_hex(dr.get("color")),
        }
        raw_items = dr.get("items") or []
        if 2 <= len(raw_items) <= 24 and any(it[0] in ("l", "c") for it in raw_items):
            sp = items_to_svg(raw_items, sx, sy)
            if sp:
                item_rec["svgPath"] = sp
                item_rec["viewBox"] = compute_items_bbox(raw_items, sx, sy) or item_rec["bbox"]
        drawing_items.append(item_rec)

    clip_items = []
    try:
        for ext_d in page.get_drawings(extended=True):
            if ext_d.get("type") != "clip":
                continue
            c_items = ext_d.get("items") or []
            if len(c_items) < 2 or len(c_items) > 40 or not any(it[0] in ("l", "c") for it in c_items):
                continue
            bbox = compute_items_bbox(c_items, sx, sy)
            if not bbox:
                continue
            sp = items_to_svg(c_items, sx, sy)
            if sp:
                clip_items.append({"bbox": bbox, "viewBox": bbox, "svgPath": sp})
    except Exception:
        pass

    img_infos = page.get_image_info(xrefs=True)
    image_items = []
    for im in img_infos[:40]:
        x0, y0, x1, y1 = im["bbox"]
        image_items.append({
            "bbox": [round(x0 * sx, 1), round(y0 * sy, 1), round((x1 - x0) * sx, 1), round((y1 - y0) * sy, 1)],
            "pixelSize": [im.get("width", 0), im.get("height", 0)],
        })

    if len(text_items) > 0 and len(drawing_items) >= 3:
        kind = "vector"
    elif len(text_items) > 0 or len(drawing_items) >= 3:
        kind = "hybrid"
    else:
        kind = "raster"

    return {
        "available": True,
        "pageCount": len(doc),
        "pageNo": page_no,
        "pdfSize": [round(pw, 1), round(ph, 1)],
        "pdfKind": kind,
        "textBlockCount": len(text_items),
        "drawingCount": len(drawings),
        "clipCount": len(clip_items),
        "imageCount": len(img_infos),
        "vectorObjects": {
            "texts": text_items[:60],
            "drawings": drawing_items[:60],
            "clips": clip_items[:16],
            "images": image_items[:30],
        }
        if kind != "raster"
        else None,
    }


def cmd_pdf_extract_master(cfg):
    fitz = open_fitz()
    if not fitz:
        return {"available": False, "error": "PyMuPDF (pymupdf) is required for pdf-to-master"}

    try:
        from PIL import Image
        has_pil = True
    except Exception:
        has_pil = False

    pdf_path = cfg["pdfPath"]
    page_list = cfg.get("pages") or []
    refs_dir = cfg["refsDir"]
    os.makedirs(refs_dir, exist_ok=True)

    doc = fitz.open(pdf_path)
    total_pages = len(doc)
    if not page_list:
        page_list = list(range(1, total_pages + 1))

    out_pages = []
    for idx, pno in enumerate(page_list, start=1):
        if pno < 1 or pno > total_pages:
            continue
        page = doc[pno - 1]
        pw, ph = float(page.rect.width) or 1280.0, float(page.rect.height) or 720.0
        sx, sy = 1280.0 / pw, 720.0 / ph

        ref_name = f"m{idx:02d}_p{pno:02d}.png"
        ref_path = os.path.join(refs_dir, ref_name)
        page.get_pixmap(dpi=200).save(ref_path)
        ref_pil = Image.open(ref_path).convert("RGB").resize((1280, 720), Image.Resampling.LANCZOS) if has_pil else None

        # True PDF painter's content-stream z-order log
        bboxlog = page.get_bboxlog() or []
        img_log = [(z, bb) for z, (kind, bb) in enumerate(bboxlog) if kind == "fill-image"]
        txt_log = [(z, bb) for z, (kind, bb) in enumerate(bboxlog) if kind in ("fill-text", "stroke-text")]
        used_img_z = set()

        # 1) Text lines (with true zOrder + typographic baseline normalization + intra-block paragraph line clustering!)
        texts = []
        td = page.get_text("dict")
        t_seq = 0
        for blk in td.get("blocks", []):
            if blk.get("type") != 0:
                continue
            blk_lines = []
            for ln in blk.get("lines", []):
                dv = ln.get("dir", (1, 0))
                spans = [sp for sp in ln.get("spans", []) if sp.get("text", "").strip()]
                if not spans:
                    continue
                x0 = min(sp["bbox"][0] for sp in spans)
                y0 = min(sp["bbox"][1] for sp in spans)
                x1 = max(sp["bbox"][2] for sp in spans)
                y1 = max(sp["bbox"][3] for sp in spans)
                dom_sp = max(spans, key=lambda sp: len(sp.get("text", "")))
                raw_text = "".join(sp.get("text", "") for sp in spans).strip()
                c_int = dom_sp.get("color", 0)
                hexc = "#{:06X}".format(c_int & 0xFFFFFF) if isinstance(c_int, int) else "#111827"
                font_px = float(dom_sp.get("size", 14)) * sy
                font_pt = round(font_px * 0.75, 1)

                # Match content-stream zOrder from bboxlog
                raw_bb = (x0, y0, x1, y1)
                best_z = len(bboxlog) + t_seq
                best_score = -1.0
                for z_idx, lbb in txt_log:
                    iou, ov_min = _bbox_iou_and_overlap(raw_bb, lbb)
                    score = iou * 0.7 + ov_min * 0.3
                    if ov_min >= 0.40 and score > best_score:
                        best_score = score
                        best_z = z_idx
                if best_score < 0 and txt_log:
                    cx, cy = (x0 + x1) * 0.5, (y0 + y1) * 0.5
                    best_z = min(
                        txt_log,
                        key=lambda kv: abs((kv[1][0] + kv[1][2]) * 0.5 - cx) + abs((kv[1][1] + kv[1][3]) * 0.5 - cy),
                    )[0]

                # Normalize oversized PDF font-descriptor ascent/descent bboxes on horizontal lines using exact baseline `origin`
                cx0, cy0, cx1, cy1 = x0 * sx, y0 * sy, x1 * sx, y1 * sy
                # Skip completely off-canvas hidden PDF master/pasteboard text (prevents clamping onto visible titles)
                if cx1 <= 2.0 or cx0 >= 1278.0 or cy1 <= 2.0 or cy0 >= 718.0:
                    continue
                is_horiz = abs(float(dv[0])) >= 0.85 and abs(float(dv[1])) <= 0.25
                if is_horiz and font_px > 8.0 and (cy1 - cy0) > font_px * 1.42 and dom_sp.get("origin"):
                    origin_y = float(dom_sp["origin"][1]) * sy
                    asc = float(dom_sp.get("ascender", 0.90) or 0.90)
                    desc = abs(float(dom_sp.get("descender", -0.22) or -0.22))
                    is_caps_or_digits = all((("A" <= ch <= "Z") or ("0" <= ch <= "9") or ch in " .,-:/+!?&%") for ch in raw_text)
                    eff_asc = min(max(asc, 0.80), 1.02)
                    eff_desc = 0.14 if is_caps_or_digits else min(desc, 0.24)
                    tight_y0 = max(cy0, origin_y - font_px * eff_asc)
                    tight_y1 = min(cy1, origin_y + font_px * eff_desc)
                    if tight_y1 - tight_y0 >= font_px * 0.80:
                        cy0, cy1 = tight_y0, tight_y1

                sp_font = str(dom_sp.get("font", "") or "")
                sp_flags = int(dom_sp.get("flags", 0) or 0)
                is_bold = bool(
                    (sp_flags & 16)
                    or re.search(r"bold|heavy|black|semibold|demi|w[6-9]|zch|chjw|dhjw|cuhei|dahei|zhongcu", sp_font, re.I)
                )
                is_italic = bool(
                    (sp_flags & 2)
                    or re.search(r"italic|oblique|slant", sp_font, re.I)
                )

                blk_lines.append({
                    "text": raw_text,
                    "x": round(cx0, 1),
                    "y": round(cy0, 1),
                    "w": round(max(4.0, cx1 - cx0), 1),
                    "h": round(max(4.0, cy1 - cy0), 1),
                    "fontPt": font_pt,
                    "fontPx": font_px,
                    "font": sp_font,
                    "bold": is_bold,
                    "italic": is_italic,
                    "color": hexc,
                    "alpha": round(max(0.0, min(1.0, float(dom_sp.get("alpha", 255)) / 255.0)), 2),
                    "dir": [round(float(dv[0]), 2), round(float(dv[1]), 2)],
                    "zOrder": int(best_z),
                    "isHoriz": is_horiz,
                })
                t_seq += 1

            # Merge wrapped consecutive horizontal lines within the same block into editable multi-line paragraphs
            merged_blk = []
            for item in blk_lines:
                if merged_blk and item["isHoriz"] and merged_blk[-1]["isHoriz"]:
                    prev = merged_blk[-1]
                    y_gap = item["y"] - (prev["y"] + prev["h"])
                    same_style = (
                        prev["color"] == item["color"]
                        and abs(prev["fontPt"] - item["fontPt"]) <= 1.2
                        and abs(prev["alpha"] - item["alpha"]) <= 0.05
                    )
                    aligned = (
                        abs(prev["x"] - item["x"]) <= 16.0
                        or abs((prev["x"] + prev["w"] * 0.5) - (item["x"] + item["w"] * 0.5)) <= 16.0
                    )
                    horiz_overlap = min(prev["x"] + prev["w"], item["x"] + item["w"]) - max(prev["x"], item["x"]) > 8.0
                    close_z = abs(item["zOrder"] - prev["zOrder"]) <= 4
                    not_bullet_split = not item["text"].startswith(("•", "·", "1.", "2.", "3.", "4.", "5."))
                    if (
                        same_style
                        and aligned
                        and horiz_overlap
                        and close_z
                        and not_bullet_split
                        and -3.0 <= y_gap <= max(10.0, prev["fontPx"] * 0.85)
                    ):
                        nx0 = min(prev["x"], item["x"])
                        ny0 = min(prev["y"], item["y"])
                        nx1 = max(prev["x"] + prev["w"], item["x"] + item["w"])
                        ny1 = max(prev["y"] + prev["h"], item["y"] + item["h"])
                        prev["text"] = prev["text"] + "\n" + item["text"]
                        prev["x"] = round(nx0, 1)
                        prev["y"] = round(ny0, 1)
                        prev["w"] = round(nx1 - nx0, 1)
                        prev["h"] = round(ny1 - ny0, 1)
                        prev["zOrder"] = max(prev["zOrder"], item["zOrder"])
                        continue
                merged_blk.append(item)

            for item in merged_blk:
                item.pop("fontPx", None)
                item.pop("isHoriz", None)
                texts.append(item)

        # 2) Vector drawings (up to 400 prioritized drawings; hollow dashed/solid border detection; open-path fidelity; RDP silhouette preservation)
        slide_bg = "#FFFFFF"
        drawings = []
        raw_drawings_all = page.get_drawings()
        if len(raw_drawings_all) > 400:
            indexed_dr = []
            for d_idx, d in enumerate(raw_drawings_all):
                r = d.get("rect")
                if not r:
                    continue
                dw, dh = (r.x1 - r.x0) * sx, (r.y1 - r.y0) * sy
                if dw < 1.5 and dh < 1.5:
                    continue
                indexed_dr.append((max(dw * dh, max(dw, dh) * 4.0), d_idx, d))
            indexed_dr.sort(key=lambda t: t[0], reverse=True)
            selected_drawings = sorted([(d_idx, d) for _, d_idx, d in indexed_dr[:400]], key=lambda t: t[0])
        else:
            selected_drawings = list(enumerate(raw_drawings_all))

        for d_idx, d in selected_drawings:
            r = d.get("rect")
            if not r:
                continue
            x, y = round(r.x0 * sx, 1), round(r.y0 * sy, 1)
            w, h = round((r.x1 - r.x0) * sx, 1), round((r.y1 - r.y0) * sy, 1)
            if w < 1.5 and h < 1.5:
                continue
            if x + w <= 2.0 or x >= 1278.0 or y + h <= 2.0 or y >= 718.0:
                continue
            fill = to_hex(d.get("fill"))
            stroke = to_hex(d.get("color"))
            op = round(float(d.get("fill_opacity", 1.0) if d.get("fill_opacity") is not None else 1.0), 2)
            seqno = d.get("seqno")
            z_ord = int(seqno) if isinstance(seqno, int) else d_idx
            if d_idx == 0 and x <= 2 and y <= 2 and w >= 1270 and h >= 712 and fill and op >= 0.98:
                slide_bg = fill
                continue
            raw_items = d.get("items") or []
            is_capsule = (
                len(raw_items) == 6
                and sum(1 for it in raw_items if it[0] == "c") == 4
                and sum(1 for it in raw_items if it[0] == "l") == 2
            )
            dashes_raw = str(d.get("dashes") or "").strip()
            line_style = "dashed" if (dashes_raw and "[" in dashes_raw and "[]" not in dashes_raw) else "solid"
            is_open_stroke = (fill is None and stroke is not None and not bool(d.get("closePath")))

            rec = {
                "x": x,
                "y": y,
                "w": w,
                "h": h,
                "fill": fill,
                "fillOpacity": op,
                "stroke": stroke,
                "strokeW": round(float(d.get("width") or 0) * sx, 2),
                "lineStyle": line_style,
                "opCount": len(raw_items),
                "isCapsule": is_capsule,
                "zOrder": z_ord,
            }

            # Detect PPT/WPS-baked hollow dashed or thin rounded/rectangular frames BEFORE >48-op solid-rect fallback!
            hollow = detect_hollow_frame_path(raw_items, sx, sy, x, y, w, h) if (fill and not stroke and len(raw_items) >= 8) else None
            if hollow:
                rec["isHollowFrame"] = True
                rec["frameStyle"] = hollow["frameStyle"]
                rec["isRounded"] = hollow["isRounded"]
                rec["frameStroke"] = fill
                rec["frameStrokeW"] = hollow["strokeW"]
                rec["fill"] = None
                drawings.append(rec)
                continue

            if not is_capsule and 2 <= len(raw_items) <= 48 and any(it[0] in ("l", "c", "qu") for it in raw_items):
                sp = items_to_svg(raw_items, sx, sy, close_path=not is_open_stroke)
                if sp:
                    vb = compute_items_bbox(raw_items, sx, sy) or [x, y, w, h]
                    rec["svgPath"] = sp
                    rec["viewBox"] = vb
                    rec["x"], rec["y"], rec["w"], rec["h"] = vb[0], vb[1], vb[2], vb[3]
            elif len(raw_items) > 48:
                # Skip tiny outlined glyph/logo dust (<18x18px with >48 ops) so it never turns into bogus rectangles
                if w < 18.0 and h < 18.0:
                    continue
                stroke_skel = extract_elongated_stroke_path(raw_items, sx, sy, x, y, w, h)
                if stroke_skel:
                    rec["isStrokePath"] = True
                    rec["svgPath"] = stroke_skel["svgPath"]
                    rec["viewBox"] = stroke_skel["viewBox"]
                    rec["strokeW"] = stroke_skel["strokeW"]
                elif not (w >= 40 and h >= 40 and abs(w / max(1.0, h) - 1.0) <= 0.25):
                    simp_svg = simplify_complex_path_to_svg(raw_items, sx, sy, x, y, w, h, close_path=not is_open_stroke)
                    if simp_svg:
                        rec["svgPath"] = simp_svg["svgPath"]
                        rec["viewBox"] = simp_svg["viewBox"]
            drawings.append(rec)

        # 3) Non-rectangular vector clipping paths (TRUE unclamped bbox matching svgPath coordinates!)
        clips = []
        try:
            for ext_d in page.get_drawings(extended=True):
                if ext_d.get("type") != "clip":
                    continue
                c_items = ext_d.get("items") or []
                if len(c_items) < 2 or len(c_items) > 40 or not any(it[0] in ("l", "c") for it in c_items):
                    continue
                true_vb = compute_items_bbox(c_items, sx, sy)
                if not true_vb or true_vb[2] < 40 or true_vb[3] < 40:
                    continue
                sp = items_to_svg(c_items, sx, sy)
                if sp:
                    clips.append({"bbox": true_vb, "svgPath": sp})
        except Exception:
            pass

        # 4) Embedded images (dedup stacked identical bboxes, filter tiny decorative icon dust, detect flat full-bg PNGs & `png_heavy_diagram`)
        img_infos = page.get_image_info(xrefs=True)
        raw_images_count = len(img_infos)
        images = []
        seen_img_boxes = []
        ref_photo_pct = measure_photo_tile_pct(ref_pil) if ref_pil is not None else 0.0
        for i_seq, im in enumerate(img_infos[:120]):
            x0, y0, x1, y1 = im["bbox"]
            ix, iy = round(x0 * sx, 1), round(y0 * sy, 1)
            iw, ih = round((x1 - x0) * sx, 1), round((y1 - y0) * sy, 1)
            if iw < 12 or ih < 12:
                continue
            if ix + iw <= 2.0 or ix >= 1278.0 or iy + ih <= 2.0 or iy >= 718.0:
                continue
            # Filter tiny decorative icon/bullet bitmaps when page has native vector text —
            # EXCEPT when a vector text sits directly inside the tiny bitmap (e.g. WPS scatter-plot gradient
            # bubbles with white labels!): recover those as native vector ellipse/roundRect shapes sampled from ref_pil!
            if len(texts) > 0 and iw < 44.0 and ih < 44.0:
                if ref_pil is not None and iw >= 14.0 and ih >= 14.0:
                    has_centered_text = any(
                        (ix - 6.0) <= (t["x"] + t["w"] * 0.5) <= (ix + iw + 6.0)
                        and (iy - 6.0) <= (t["y"] + t["h"] * 0.5) <= (iy + ih + 6.0)
                        for t in texts
                    )
                    if has_centered_text:
                        bx0, by0 = max(0, int(ix)), max(0, int(iy))
                        bx1, by1 = min(1280, int(ix + iw)), min(720, int(iy + ih))
                        if bx1 - bx0 >= 8 and by1 - by0 >= 8:
                            # Sample chromatic pixels around perimeter/interior (avoiding white text pixels in the dead center)
                            crop = ref_pil.crop((bx0, by0, bx1, by1))
                            cw_c, ch_c = crop.size
                            samples = []
                            for sy_i in range(max(1, ch_c)):
                                for sx_i in range(max(1, cw_c)):
                                    dx_n = (sx_i - cw_c * 0.5) / max(1.0, cw_c * 0.5)
                                    dy_n = (sy_i - ch_c * 0.5) / max(1.0, ch_c * 0.5)
                                    r2 = dx_n * dx_n + dy_n * dy_n
                                    if 0.20 <= r2 <= 0.82:
                                        pr, pg_c, pb = crop.getpixel((sx_i, sy_i))
                                        # Skip near-white pixels (white text or white page corners)
                                        if pr + pg_c + pb < 710:
                                            samples.append((pr, pg_c, pb))
                            if samples:
                                # Pick the most saturated quartile median so pale pink halos don't wash out red/blue bubbles
                                samples.sort(key=lambda c: max(c) - min(c), reverse=True)
                                top_q = samples[: max(1, len(samples) // 3)]
                                bub_hex = rgb_to_hex(median_rgb(top_q))
                                im_z = i_seq + 1
                                for z_idx, lbb in img_log:
                                    if z_idx not in used_img_z and abs(x0 - lbb[0]) + abs(y0 - lbb[1]) < 12.0:
                                        im_z = z_idx
                                        used_img_z.add(z_idx)
                                        break
                                drawings.append({
                                    "x": ix,
                                    "y": iy,
                                    "w": iw,
                                    "h": ih,
                                    "fill": bub_hex,
                                    "fillOpacity": 1.0,
                                    "stroke": None,
                                    "strokeW": 0.0,
                                    "lineStyle": "solid",
                                    "opCount": 4,
                                    "isCapsule": True,
                                    "isEllipse": abs(iw - ih) <= max(6.0, max(iw, ih) * 0.25),
                                    "zOrder": int(im_z),
                                })
                if iw < 36.0 and ih < 36.0:
                    continue
            # Deduplicate stacked near-identical image bboxes (PPT/WPS shadow & gradient layer duplicates)
            is_dup_box = any(
                abs(ix - px0) <= 6.0 and abs(iy - py0) <= 6.0 and abs((ix + iw) - px1) <= 6.0 and abs((iy + ih) - py1) <= 6.0
                for (px0, py0, px1, py1) in seen_img_boxes
            )
            if is_dup_box:
                continue
            seen_img_boxes.append((ix, iy, ix + iw, iy + ih))

            # Full-canvas flat/subtle-gradient background PNG on vector slides -> absorb corner color into slideBgHex instead of a giant gray photo placeholder
            is_full_canvas = iw >= 1240.0 and ih >= 690.0
            if is_full_canvas and len(texts) >= 4 and ref_pil is not None and ref_photo_pct < 12.0:
                corner_px = [ref_pil.getpixel((8, 8)), ref_pil.getpixel((1271, 8)), ref_pil.getpixel((8, 711)), ref_pil.getpixel((1271, 711))]
                slide_bg = rgb_to_hex(median_rgb(corner_px))
                continue

            # Match exact `fill-image` zOrder in bboxlog
            im_z = i_seq + 1
            best_dist = float("inf")
            best_iz = None
            for z_idx, lbb in img_log:
                if z_idx in used_img_z:
                    continue
                dist = abs(x0 - lbb[0]) + abs(y0 - lbb[1]) + abs(x1 - lbb[2]) + abs(y1 - lbb[3])
                if dist < best_dist:
                    best_dist = dist
                    best_iz = z_idx
            if best_iz is not None:
                used_img_z.add(best_iz)
                im_z = best_iz

            top_rgb, bot_rgb = [138, 146, 156], [74, 82, 92]
            if ref_pil is not None:
                bx0, by0 = max(0, int(ix)), max(0, int(iy))
                bx1, by1 = min(1280, int(ix + iw)), min(720, int(iy + ih))
                if bx1 - bx0 >= 8 and by1 - by0 >= 8:
                    crop = ref_pil.crop((bx0, by0, bx1, by1))
                    cw, ch = crop.size
                    t_im = crop.crop((0, 0, cw, max(1, ch // 3))).resize((1, 1)).getpixel((0, 0))
                    b_im = crop.crop((0, max(0, (2 * ch) // 3), cw, ch)).resize((1, 1)).getpixel((0, 0))
                    top_rgb = [int(t_im[0]), int(t_im[1]), int(t_im[2])]
                    bot_rgb = [int(b_im[0]), int(b_im[1]), int(b_im[2])]

            matched_clip = None
            im_area = max(1.0, iw * ih)
            for cl in clips:
                cb = cl["bbox"]
                ov_x = max(0.0, min(ix + iw, cb[0] + cb[2]) - max(ix, cb[0]))
                ov_y = max(0.0, min(iy + ih, cb[1] + cb[3]) - max(iy, cb[1]))
                if (ov_x * ov_y) / min(im_area, max(1.0, cb[2] * cb[3])) >= 0.55:
                    matched_clip = cl
                    break
            im_rec = {
                "x": ix,
                "y": iy,
                "w": iw,
                "h": ih,
                "srcW": im.get("width", 0),
                "srcH": im.get("height", 0),
                "topRgb": top_rgb,
                "botRgb": bot_rgb,
                "zOrder": int(im_z),
            }
            if matched_clip:
                im_rec["clipSvgPath"] = matched_clip["svgPath"]
                im_rec["clipViewBox"] = matched_clip["bbox"]
            images.append(im_rec)

        # Detect pseudo-vector `png_heavy_diagram` pages (PPT/WPS exports gradient wings/steps/shadows as overlapping decorative PNG layers)
        mid_imgs = [im for im in images if not (im["w"] >= 1220 and im["h"] >= 660)]
        overlapping_img_pairs = 0
        for ii in range(len(mid_imgs)):
            a = mid_imgs[ii]
            ab = (a["x"], a["y"], a["x"] + a["w"], a["y"] + a["h"])
            for jj in range(ii + 1, len(mid_imgs)):
                b = mid_imgs[jj]
                bb = (b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"])
                _, ov_min = _bbox_iou_and_overlap(ab, bb)
                if ov_min >= 0.25:
                    overlapping_img_pairs += 1
        text_covered_imgs = 0
        for im in mid_imgs:
            ib = (im["x"], im["y"], im["x"] + im["w"], im["y"] + im["h"])
            if any(_bbox_iou_and_overlap(ib, (t["x"], t["y"], t["x"] + t["w"], t["y"] + t["h"]))[1] >= 0.50 for t in texts):
                text_covered_imgs += 1

        is_png_heavy_diagram = (
            len(texts) > 0
            and (
                (len(mid_imgs) >= 6 and overlapping_img_pairs >= 4)
                or (len(mid_imgs) >= 5 and overlapping_img_pairs >= 2 and text_covered_imgs >= 3)
                or (raw_images_count >= 24 and len(mid_imgs) >= 8 and overlapping_img_pairs >= 2)
            )
        )

        if is_png_heavy_diagram:
            pdf_kind = "png_heavy_diagram"
        elif len(texts) > 0 and len(drawings) >= 2:
            pdf_kind = "vector"
        elif len(texts) > 0 or len(drawings) >= 2:
            pdf_kind = "hybrid"
        else:
            pdf_kind = "raster"

        out_pages.append({
            "page": pno,
            "refName": ref_name,
            "refPath": ref_path,
            "pdfKind": pdf_kind,
            "slideBgHex": slide_bg,
            "expectedImageCount": len(images),
            "rawImageCount": raw_images_count,
            "overlappingImagePairs": overlapping_img_pairs,
            "texts": texts,
            "drawings": drawings,
            "images": images,
        })

    return {"available": True, "pageCount": total_pages, "pages": out_pages}


def render_grid_1280x720(im_rgb, grid_out):
    from PIL import Image, ImageDraw

    im = im_rgb.resize((1280, 720), Image.Resampling.LANCZOS) if im_rgb.size != (1280, 720) else im_rgb
    grid_im = im.convert("RGBA")
    overlay = Image.new("RGBA", (1280, 720), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    for gx in range(100, 1280, 100):
        draw.line([(gx, 0), (gx, 720)], fill=(37, 99, 235, 110), width=1)
        draw.rectangle([gx + 2, 2, gx + 36, 16], fill=(15, 23, 42, 185))
        draw.text((gx + 4, 3), str(gx), fill=(255, 255, 255, 240))
    for gy in range(100, 720, 100):
        draw.line([(0, gy), (1280, gy)], fill=(37, 99, 235, 110), width=1)
        draw.rectangle([2, gy + 2, 34, gy + 16], fill=(15, 23, 42, 185))
        draw.text((4, gy + 3), str(gy), fill=(255, 255, 255, 240))
    draw.rectangle([0, 694, 540, 720], fill=(15, 23, 42, 200))
    draw.text(
        (10, 700),
        "1280x720 GRID | OOXML rotation: +deg = CW right-lean (\\), -deg = CCW left-lean (/)",
        fill=(250, 204, 21, 255),
    )
    os.makedirs(os.path.dirname(os.path.abspath(grid_out)), exist_ok=True)
    Image.alpha_composite(grid_im, overlay).convert("RGB").save(grid_out, quality=92)
    return grid_out


def cmd_render_grids(cfg):
    from PIL import Image

    items = cfg.get("items") or []
    grids = []
    for item in items:
        ref_path = item.get("refPath")
        grid_out = item.get("gridOut")
        if not ref_path or not grid_out or not os.path.exists(ref_path):
            continue
        im = Image.open(ref_path).convert("RGB")
        render_grid_1280x720(im, grid_out)
        grids.append({"refPath": ref_path, "gridPath": grid_out})
    return {"count": len(grids), "grids": grids}


def cmd_inspect_ref(cfg):
    from PIL import Image

    ref_path = cfg["refPath"]
    out_dir = cfg["outDir"]
    crops = cfg["crops"]
    pdf_probe = cfg.get("pdfProbe")
    os.makedirs(out_dir, exist_ok=True)

    im_raw = Image.open(ref_path).convert("RGB")
    im = im_raw.resize((1280, 720), Image.Resampling.LANCZOS)

    if not crops:
        crops = [
            {"name": "top_header", "x": 0, "y": 0, "w": 1280, "h": 180},
            {"name": "left_zone", "x": 0, "y": 140, "w": 520, "h": 580},
            {"name": "center_zone", "x": 420, "y": 140, "w": 440, "h": 580},
            {"name": "right_zone", "x": 760, "y": 140, "w": 520, "h": 580},
        ]

    def measure_content_bbox(sub_rgb, bg_rgb, x0, y0):
        sw, sh = sub_rgb.size
        px = sub_rgb.load()
        min_x, min_y, max_x, max_y = sw, sh, -1, -1
        step = 2
        for y in range(0, sh, step):
            for x in range(0, sw, step):
                r, g, b = px[x, y]
                if abs(r - bg_rgb[0]) + abs(g - bg_rgb[1]) + abs(b - bg_rgb[2]) > 42:
                    if x < min_x:
                        min_x = x
                    if y < min_y:
                        min_y = y
                    if x > max_x:
                        max_x = x
                    if y > max_y:
                        max_y = y
        if max_x < min_x or max_y < min_y:
            return None
        return [x0 + min_x, y0 + min_y, max_x - min_x + step, max_y - min_y + step]

    def measure_crop_gradient(sub_rgb, bg_rgb):
        sw, sh = sub_rgb.size
        if sw < 12 or sh < 12:
            return None
        px_a = sub_rgb.load()
        step = max(1, min(sw, sh) // 60)
        fg = []
        min_x, min_y, max_x, max_y = sw, sh, -1, -1
        for y in range(0, sh, step):
            for x in range(0, sw, step):
                r, g, b = px_a[x, y]
                dist_bg = abs(r - bg_rgb[0]) + abs(g - bg_rgb[1]) + abs(b - bg_rgb[2])
                sat = max(r, g, b) - min(r, g, b)
                # Keep chromatic fill pixels while ignoring canvas background & pure white/black text strokes
                if dist_bg >= 28 and sat >= 18:
                    fg.append((x, y, (r, g, b)))
                    if x < min_x: min_x = x
                    if y < min_y: min_y = y
                    if x > max_x: max_x = x
                    if y > max_y: max_y = y
        if len(fg) < 24 or (max_x - min_x) < 12 or (max_y - min_y) < 12:
            return None
        fw = float(max(1, max_x - min_x))
        fh = float(max(1, max_y - min_y))
        l_c, r_c, t_c, b_c, mh_c, mv_c = [], [], [], [], [], []
        tl_c, br_c = [], []
        for x, y, rgb in fg:
            nx = (x - min_x) / fw
            ny = (y - min_y) / fh
            if 0.04 <= nx <= 0.22: l_c.append(rgb)
            if 0.40 <= nx <= 0.60: mh_c.append(rgb)
            if 0.78 <= nx <= 0.96: r_c.append(rgb)
            if 0.04 <= ny <= 0.22: t_c.append(rgb)
            if 0.40 <= ny <= 0.60: mv_c.append(rgb)
            if 0.78 <= ny <= 0.96: b_c.append(rgb)
            if nx + ny <= 0.65: tl_c.append(rgb)
            if nx + ny >= 1.35: br_c.append(rgb)
        if not (l_c and r_c and t_c and b_c):
            return None
        ml, mr, mt, mb = median_rgb(l_c), median_rgb(r_c), median_rgb(t_c), median_rgb(b_c)
        mmh = median_rgb(mh_c) if mh_c else ((ml[0] + mr[0]) // 2, (ml[1] + mr[1]) // 2, (ml[2] + mr[2]) // 2)
        mmv = median_rgb(mv_c) if mv_c else ((mt[0] + mb[0]) // 2, (mt[1] + mb[1]) // 2, (mt[2] + mb[2]) // 2)
        dh = math.hypot(ml[0] - mr[0], ml[1] - mr[1], ml[2] - mr[2])
        dv = math.hypot(mt[0] - mb[0], mt[1] - mb[1], mt[2] - mb[2])
        dh_mid = math.hypot(mmh[0] - (ml[0] + mr[0]) * 0.5, mmh[1] - (ml[1] + mr[1]) * 0.5, mmh[2] - (ml[2] + mr[2]) * 0.5)
        dv_mid = math.hypot(mmv[0] - (mt[0] + mb[0]) * 0.5, mmv[1] - (mt[1] + mb[1]) * 0.5, mmv[2] - (mt[2] + mb[2]) * 0.5)
        if max(dh, dv, dh_mid, dv_mid) < 16.0:
            return None
        if max(dh, dh_mid) >= max(dv, dv_mid) * 1.35:
            shx, mhx, ehx = rgb_to_hex(ml), rgb_to_hex(mmh), rgb_to_hex(mr)
            css = f"linear(90deg, {shx} 0%, {mhx} 50%, {ehx} 100%)" if dh_mid >= 18.0 else f"linear(90deg, {shx}, {ehx})"
            return {"axis": "left-to-right", "cssAngleDeg": 90, "startHex": shx, "midHex": mhx, "endHex": ehx, "css": css, "delta": round(max(dh, dh_mid), 1)}
        if max(dv, dv_mid) >= max(dh, dh_mid) * 1.35:
            shx, mhx, ehx = rgb_to_hex(mt), rgb_to_hex(mmv), rgb_to_hex(mb)
            css = f"linear(180deg, {shx} 0%, {mhx} 50%, {ehx} 100%)" if dv_mid >= 18.0 else f"linear(180deg, {shx}, {ehx})"
            return {"axis": "top-to-bottom", "cssAngleDeg": 180, "startHex": shx, "midHex": mhx, "endHex": ehx, "css": css, "delta": round(max(dv, dv_mid), 1)}
        mtl = median_rgb(tl_c) if tl_c else mt
        mbr = median_rgb(br_c) if br_c else mb
        shx, ehx = rgb_to_hex(mtl), rgb_to_hex(mbr)
        return {"axis": "top-left-to-bottom-right", "cssAngleDeg": 135, "startHex": shx, "endHex": ehx, "css": f"linear(135deg, {shx}, {ehx})", "delta": round(max(dh, dv), 1)}

    grid_out = render_grid_1280x720(im, os.path.join(out_dir, "ref_grid_1280x720.png"))

    corner_px = [im.getpixel((8, 8)), im.getpixel((1271, 8)), im.getpixel((8, 711)), im.getpixel((1271, 711))]
    slide_bg = median_rgb(corner_px)

    results = []
    for c in crops:
        x0 = max(0, min(1279, c["x"]))
        y0 = max(0, min(719, c["y"]))
        x1 = max(x0 + 1, min(1280, c["x"] + c["w"]))
        y1 = max(y0 + 1, min(720, c["y"] + c["h"]))
        sub = im.crop((x0, y0, x1, y1))
        sw, sh = sub.size
        out_png = os.path.join(out_dir, f"ref_{c['name']}_2x.png")
        sub.resize((sw * 2, sh * 2), Image.Resampling.LANCZOS).save(out_png)

        px = list(sub.getdata())
        top_px = list(sub.crop((0, 0, sw, max(1, int(sh * 0.18)))).getdata())
        mid_px = list(sub.crop((0, int(sh * 0.4), sw, max(int(sh * 0.4) + 1, int(sh * 0.6)))).getdata())
        bot_px = list(sub.crop((0, int(sh * 0.82), sw, sh)).getdata())

        non_white = [p for p in px if (p[0] + p[1] + p[2]) < 700]
        non_white.sort(key=lambda p: 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2])
        darkest = non_white[min(len(non_white) - 1, max(0, int(len(non_white) * 0.05)))] if non_white else (30, 30, 30)

        q = sub.quantize(colors=6, method=Image.Quantize.MEDIANCUT).convert("RGB")
        counts = sorted(q.getcolors(maxcolors=32) or [], reverse=True)[:5]
        total = float(sw * sh)
        dom = [{"hex": rgb_to_hex(col), "pct": round(cnt * 100.0 / total, 1)} for cnt, col in counts]
        tilt = measure_tilt(sub, min_angle=3, min_share=0.09, min_val=28000.0, max_side=440.0, mag_thresh=140.0)
        cbbox = measure_content_bbox(sub, slide_bg, x0, y0)
        grad_hint = measure_crop_gradient(sub, slide_bg)

        results.append({
            "name": c["name"],
            "box": [x0, y0, x1 - x0, y1 - y0],
            "contentBbox": cbbox,
            "dominantTiltDeg": tilt["dominantTiltDeg"],
            "tiltDirection": tilt["tiltDirection"],
            "tiltConfidence": tilt["tiltConfidence"],
            "cropPng2x": out_png,
            "topHex": rgb_to_hex(median_rgb(top_px)),
            "midHex": rgb_to_hex(median_rgb(mid_px)),
            "bottomHex": rgb_to_hex(median_rgb(bot_px)),
            "darkestInkHex": rgb_to_hex(darkest),
            "dominantColors": dom,
            "gradientHint": grad_hint,
        })

    spec = {
        "refPng": ref_path,
        "gridOverlayPng": grid_out,
        "sourceSize": list(im_raw.size),
        "normalizedCanvas": [1280, 720],
        "estimatedBackgroundHex": rgb_to_hex(slide_bg),
        "rotationConvention": "+deg = clockwise (top leans right), -deg = counter-clockwise (top leans left)",
        "pdfProbe": pdf_probe,
        "crops": results,
    }
    spec_path = os.path.join(out_dir, "ref_layout_spec.json")
    with open(spec_path, "w", encoding="utf-8") as f:
        json.dump(spec, f, ensure_ascii=False, indent=2)
    spec["layoutSpecJson"] = spec_path
    return spec


def cmd_diff(cfg):
    from PIL import Image, ImageChops

    ref_path = cfg["refPath"]
    gen_path = cfg["genPath"]
    out_dir = cfg["outDir"]
    crops = list(cfg["crops"] or [])
    auto_crops = cfg.get("autoCrops", True)
    os.makedirs(out_dir, exist_ok=True)

    ref = Image.open(ref_path).convert("RGB").resize((1280, 720), Image.Resampling.LANCZOS)
    gen = Image.open(gen_path).convert("RGB").resize((1280, 720), Image.Resampling.LANCZOS)

    def calc_similarity(a, b):
        diff = ImageChops.difference(a, b)
        hist = diff.histogram()
        total_px = a.size[0] * a.size[1] * 3
        err_sum = 0
        for ch in range(3):
            base = ch * 256
            for v in range(256):
                err_sum += v * hist[base + v]
        mae = err_sum / float(total_px)
        return round(mae, 2), round(max(0.0, 100.0 - mae / 2.55), 2)

    full_mae, full_sim = calc_similarity(ref, gen)

    if not crops and auto_crops:
        diff_gray = ImageChops.difference(ref, gen).convert("L")
        grid_w, grid_h = 320, 240
        cells = []
        for gy in range(0, 720, grid_h):
            for gx in range(0, 1280, grid_w):
                sub = diff_gray.crop((gx, gy, min(1280, gx + grid_w), min(720, gy + grid_h)))
                h = sub.histogram()
                tot = max(1, sub.size[0] * sub.size[1])
                mean_err = sum(i * h[i] for i in range(256)) / float(tot)
                cells.append((mean_err, gx, gy, sub.size[0], sub.size[1]))
        cells.sort(reverse=True)
        for idx, (err, gx, gy, gw, gh) in enumerate(cells[:2]):
            if err >= 2.0:
                crops.append({"name": f"hotspot_{idx + 1}", "x": gx, "y": gy, "w": gw, "h": gh})

    tw, th = 1000, 562
    sbs = Image.new("RGB", (tw * 2 + 64, th + 40), (241, 245, 249))
    sbs.paste(ref.resize((tw, th), Image.Resampling.LANCZOS), (20, 20))
    sbs.paste(gen.resize((tw, th), Image.Resampling.LANCZOS), (tw + 44, 20))
    sbs_path = os.path.join(out_dir, "side_by_side.png")
    sbs.save(sbs_path, quality=92)

    w3, h3 = 800, 450
    r3 = ref.resize((w3, h3), Image.Resampling.LANCZOS)
    g3 = gen.resize((w3, h3), Image.Resampling.LANCZOS)
    ov3 = Image.blend(r3, g3, alpha=0.5)
    p3 = Image.new("RGB", (w3 * 3 + 48, h3 + 32), (241, 245, 249))
    p3.paste(r3, (12, 16))
    p3.paste(ov3, (w3 + 24, 16))
    p3.paste(g3, (w3 * 2 + 36, 16))
    ov_path = os.path.join(out_dir, "overlay_3panel.png")
    p3.save(ov_path, quality=92)

    zoom_out = []
    for c in crops:
        x0 = max(0, min(1279, c["x"]))
        y0 = max(0, min(719, c["y"]))
        x1 = max(x0 + 1, min(1280, c["x"] + c["w"]))
        y1 = max(y0 + 1, min(720, c["y"] + c["h"]))
        rc = ref.crop((x0, y0, x1, y1))
        gc = gen.crop((x0, y0, x1, y1))
        c_mae, c_sim = calc_similarity(rc, gc)
        zw, zh = rc.size[0] * 2, rc.size[1] * 2
        pair = Image.new("RGB", (zw * 2 + 36, zh + 24), (241, 245, 249))
        pair.paste(rc.resize((zw, zh), Image.Resampling.LANCZOS), (12, 12))
        pair.paste(gc.resize((zw, zh), Image.Resampling.LANCZOS), (zw + 24, 12))
        zp = os.path.join(out_dir, f"zoom_{c['name']}_2x.png")
        pair.save(zp, quality=92)
        zoom_out.append({
            "name": c["name"],
            "box": [x0, y0, x1 - x0, y1 - y0],
            "mae": c_mae,
            "similarityPct": c_sim,
            "zoomPng2x": zp,
        })

    return {
        "fullMae": full_mae,
        "fullSimilarityPct": full_sim,
        "sideBySidePng": sbs_path,
        "overlay3PanelPng": ov_path,
        "zoomCrops": zoom_out,
    }


def cmd_contact_sheet(cfg):
    from PIL import Image

    pngs = cfg["pngs"]
    out_png = cfg["outPng"]
    os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
    n = len(pngs)
    cols = 1 if n == 1 else (2 if n <= 4 else 3)
    rows = max(1, math.ceil(n / cols))
    tw, th = (1280, 720) if n == 1 else (800, 450)
    gap = 20
    canvas = Image.new("RGB", (cols * tw + (cols + 1) * gap, rows * th + (rows + 1) * gap), (15, 23, 42))
    for idx, p in enumerate(pngs):
        r, c = divmod(idx, cols)
        im = Image.open(p).convert("RGB").resize((tw, th), Image.Resampling.LANCZOS)
        canvas.paste(im, (gap + c * (tw + gap), gap + r * (th + gap)))
    canvas.save(out_png, quality=92)
    return {"qaSheetPng": out_png, "slideCount": n, "grid": [rows, cols]}


def cmd_multi_compare(cfg):
    from PIL import Image, ImageChops, ImageStat

    refs = cfg["refs"]
    gens = cfg["gens"]
    out_dir = cfg["outDir"]
    batch_size = int(cfg.get("batchSize", 4))
    xray_mode = cfg.get("xrayMode", "none")
    pairs_dir = os.path.join(out_dir, "compare_pairs")
    os.makedirs(pairs_dir, exist_ok=True)

    pair_items = []
    angle_mismatches = []
    n = min(len(refs), len(gens))
    pw, ph = 960, 540
    gap = 14

    for i in range(n):
        ri = Image.open(refs[i]).convert("RGB").resize((pw, ph), Image.Resampling.LANCZOS)
        gi = Image.open(gens[i]).convert("RGB").resize((pw, ph), Image.Resampling.LANCZOS)
        diff = ImageChops.difference(ri, gi)
        mae = sum(ImageStat.Stat(diff).mean) / 3.0
        sim = round(max(0.0, 100.0 * (1.0 - mae / 255.0)), 1)
        edge_sim = calc_edge_similarity(ri, gi)
        ref_photo_pct = measure_photo_tile_pct(ri)

        slide_angle_issues = []
        for zname, zbox in [("left_zone", (0, 70, pw // 2, ph)), ("right_zone", (pw // 2, 70, pw, ph))]:
            ref_t = measure_tilt(ri.crop(zbox), min_angle=4, min_share=0.10, min_val=22000.0, mag_thresh=150.0, square_size=260)
            ref_deg = ref_t["dominantTiltDeg"]
            if abs(ref_deg) >= 4:
                # Schmitt hysteresis threshold (0.06) prevents knife-edge cliff snap-to-zero when gen matches ref angle
                gen_t = measure_tilt(gi.crop(zbox), min_angle=4, min_share=0.06, min_val=18000.0, mag_thresh=150.0, square_size=260)
                gen_deg = gen_t["dominantTiltDeg"]
                delta = abs(ref_deg - gen_deg)
                if delta >= 5:
                    rec = {
                        "slide": i + 1,
                        "refName": os.path.basename(refs[i]),
                        "zone": zname,
                        "refDeg": ref_deg,
                        "genDeg": gen_deg,
                        "deltaDeg": delta,
                        "signFlipped": (ref_deg * gen_deg) < 0,
                    }
                    slide_angle_issues.append(rec)
                    angle_mismatches.append(rec)

        pair = Image.new("RGB", (pw * 2 + gap * 3, ph + gap * 2), (15, 23, 42))
        pair.paste(ri, (gap, gap))
        pair.paste(gi, (pw + gap * 2, gap))
        out_jpg = os.path.join(pairs_dir, f"pair_{i + 1:02d}.jpg")
        pair.save(out_jpg, format="JPEG", quality=88, optimize=True)

        xray_jpg = None
        if xray_mode == "all":
            xw, xh = 640, 360
            rx = ri.resize((xw, xh), Image.Resampling.LANCZOS)
            gx = gi.resize((xw, xh), Image.Resampling.LANCZOS)
            ov = Image.blend(rx, gx, alpha=0.5)
            xp = Image.new("RGB", (xw * 3 + 32, xh + 20), (15, 23, 42))
            xp.paste(rx, (8, 10))
            xp.paste(ov, (xw + 16, 10))
            xp.paste(gx, (xw * 2 + 24, 10))
            xray_jpg = os.path.join(pairs_dir, f"xray_{i + 1:02d}.jpg")
            xp.save(xray_jpg, format="JPEG", quality=90, optimize=True)

        pair_items.append({
            "slide": i + 1,
            "refName": os.path.basename(refs[i]),
            "genName": os.path.basename(gens[i]),
            "similarityPct": sim,
            "edgeSimilarityPct": edge_sim,
            "refPhotoTilePct": ref_photo_pct,
            "mae": round(mae, 2),
            "angleIssues": slide_angle_issues if slide_angle_issues else None,
            "pairJpg": out_jpg,
            "xrayJpg": xray_jpg,
        })

    batches = []
    bw, bh = 960, 540
    for b_idx in range(0, n, batch_size):
        chunk = pair_items[b_idx : b_idx + batch_size]
        sheet = Image.new("RGB", (bw * 2 + 24, len(chunk) * (bh + 12) + 12), (15, 23, 42))
        for r, item in enumerate(chunk):
            ri = Image.open(refs[item["slide"] - 1]).convert("RGB").resize((bw, bh), Image.Resampling.LANCZOS)
            gi = Image.open(gens[item["slide"] - 1]).convert("RGB").resize((bw, bh), Image.Resampling.LANCZOS)
            y = 12 + r * (bh + 12)
            sheet.paste(ri, (8, y))
            sheet.paste(gi, (bw + 16, y))
        bp = os.path.join(out_dir, f"compare_batch_{len(batches) + 1}.jpg")
        sheet.save(bp, format="JPEG", quality=90, optimize=True)
        batches.append({
            "batch": len(batches) + 1,
            "slides": f"P{chunk[0]['slide']}-P{chunk[-1]['slide']}",
            "path": bp,
        })

    xray_batches = []
    if xray_mode == "all":
        xray_targets = pair_items
    elif xray_mode == "flagged":
        flagged_slides = {m["slide"] for m in angle_mismatches}
        for it in sorted(pair_items, key=lambda x: x["edgeSimilarityPct"])[:4]:
            flagged_slides.add(it["slide"])
        xray_targets = [it for it in pair_items if it["slide"] in flagged_slides]
    else:
        xray_targets = []

    xw, xh = 640, 360
    for xb_idx in range(0, len(xray_targets), batch_size):
        chunk = xray_targets[xb_idx : xb_idx + batch_size]
        xsheet = Image.new("RGB", (xw * 3 + 32, len(chunk) * (xh + 12) + 12), (15, 23, 42))
        for r, item in enumerate(chunk):
            ri = Image.open(refs[item["slide"] - 1]).convert("RGB").resize((xw, xh), Image.Resampling.LANCZOS)
            gi = Image.open(gens[item["slide"] - 1]).convert("RGB").resize((xw, xh), Image.Resampling.LANCZOS)
            ov = Image.blend(ri, gi, alpha=0.5)
            y = 12 + r * (xh + 12)
            xsheet.paste(ri, (8, y))
            xsheet.paste(ov, (xw + 16, y))
            xsheet.paste(gi, (xw * 2 + 24, y))
        xbp = os.path.join(out_dir, f"xray_batch_{len(xray_batches) + 1}.jpg")
        xsheet.save(xbp, format="JPEG", quality=90, optimize=True)
        xray_batches.append({
            "batch": len(xray_batches) + 1,
            "slides": [c["slide"] for c in chunk],
            "path": xbp,
        })

    return {
        "pairs": pair_items,
        "compareBatches": batches,
        "xrayBatches": xray_batches,
        "angleMismatches": angle_mismatches,
    }


def cmd_build_pdf(cfg):
    from PIL import Image, ImageDraw, ImageFont

    pages = cfg["pages"]
    out_pdf = cfg["outPdf"]
    os.makedirs(os.path.dirname(os.path.abspath(out_pdf)), exist_ok=True)

    def load_font(size):
        for fp in [
            "/System/Library/Fonts/PingFang.ttc",
            "/System/Library/Fonts/STHeiti Medium.ttc",
            "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
            r"C:\Windows\Fonts\msyh.ttc",
            r"C:\Windows\Fonts\msyh.ttf",
            r"C:\Windows\Fonts\simhei.ttf",
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]:
            if os.path.exists(fp):
                try:
                    return ImageFont.truetype(fp, size)
                except Exception:
                    pass
        return ImageFont.load_default()

    font = load_font(22)
    pdf_imgs = []
    for item in pages:
        im = Image.open(item["imgPath"]).convert("RGB")
        target_w = 1600
        if im.width != target_w:
            im = im.resize((target_w, max(1, int(im.height * target_w / im.width))), Image.Resampling.LANCZOS)
        header_h = 54
        pad = 16
        page = Image.new("RGB", (target_w + pad * 2, im.height + header_h + pad), (15, 23, 42))
        draw = ImageDraw.Draw(page)
        draw.text((pad + 6, 14), item.get("label", ""), fill=(248, 250, 252), font=font)
        page.paste(im, (pad, header_h))
        pdf_imgs.append(page)

    if pdf_imgs:
        pdf_imgs[0].save(
            out_pdf,
            format="PDF",
            resolution=144.0,
            save_all=True,
            append_images=pdf_imgs[1:],
        )
    return {
        "comparePdf": out_pdf,
        "pages": len(pdf_imgs),
        "kb": round(os.path.getsize(out_pdf) / 1024, 1) if os.path.exists(out_pdf) else 0,
    }


def cmd_render_ooxml_preview(cfg):
    """
    Lightweight zero-LibreOffice native OOXML slide preview renderer (Pillow + stdlib XML/zipfile).
    Renders flat 1280x720 OOXML slides (shapes, gradients, custGeom, embedded images, tables, native charts,
    and real system-font CJK/Latin wrapped text) in ~0.15s/slide so sandboxes without LibreOffice still get
    real compare_batch_*.jpg visual feedback and full structural fidelity / photo-slot / angle gates.
    """
    import io
    import posixpath
    import re
    import zipfile
    import xml.etree.ElementTree as ET
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

    pptx_path = cfg["pptxPath"]
    out_dir = cfg["outDir"]
    out_w = int(cfg.get("width", 1280))
    out_h = int(cfg.get("height", 720))
    os.makedirs(out_dir, exist_ok=True)

    NS = {
        "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
    }
    A_NS = "{" + NS["a"] + "}"
    P_NS = "{" + NS["p"] + "}"
    R_NS = "{" + NS["r"] + "}"
    C_NS = "{" + NS["c"] + "}"

    # (path, ttc_index_or_None) — ordered so macOS/Windows/Linux ALL get true W6/Bold vs W3/Regular contrast!
    FONT_CANDIDATES_REG = [
        ("/System/Library/Fonts/Hiragino Sans GB.ttc", 0),   # Hiragino Sans GB W3 (clean crisp Regular on all macOS)
        ("/System/Library/Fonts/PingFang.ttc", 0),
        ("/System/Library/Fonts/STHeiti Medium.ttc", 1),
        ("/System/Library/Fonts/STHeiti Light.ttc", 1),
        ("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", None),
        (r"C:\Windows\Fonts\msyh.ttc", 0),
        (r"C:\Windows\Fonts\msyh.ttf", None),
        (r"C:\Windows\Fonts\simhei.ttf", None),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", 0),
        ("/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc", 0),
        ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", 0),
        ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", None),
    ]
    FONT_CANDIDATES_BOLD = [
        ("/System/Library/Fonts/Hiragino Sans GB.ttc", 2),   # Hiragino Sans GB W6 (true Heavy Bold on all macOS!)
        ("/System/Library/Fonts/PingFang.ttc", 3),           # PingFang Semibold
        ("/System/Library/Fonts/PingFang.ttc", 2),           # PingFang Medium
        (r"C:\Windows\Fonts\msyhbd.ttc", 0),
        (r"C:\Windows\Fonts\msyhbd.ttf", None),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 0),
        ("/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc", 0),
        ("/System/Library/Fonts/STHeiti Medium.ttc", 1),
        (r"C:\Windows\Fonts\msyh.ttc", 0),
        ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", None),
    ]
    font_cache = {}
    font_is_true_bold = {}

    def get_font(px_size, bold=False):
        sz = max(7, min(220, int(round(px_size))))
        key = (sz, bool(bold))
        if key in font_cache:
            return font_cache[key]
        cands = FONT_CANDIDATES_BOLD if bold else FONT_CANDIDATES_REG
        for fp, ttc_idx in cands:
            if os.path.exists(fp):
                try:
                    f = ImageFont.truetype(fp, sz, index=ttc_idx) if ttc_idx is not None else ImageFont.truetype(fp, sz)
                    font_cache[key] = f
                    try:
                        style_name = " ".join(str(x or "") for x in f.getname())
                    except Exception:
                        style_name = os.path.basename(fp)
                    font_is_true_bold[key] = bool(re.search(r"bold|heavy|black|semibold|demi|w[6-9]", style_name, re.I))
                    return f
                except Exception:
                    pass
        f = ImageFont.load_default()
        font_cache[key] = f
        font_is_true_bold[key] = False
        return f

    def hex_to_rgb(hx, default=(15, 23, 42)):
        if not hx:
            return default
        s = hx.strip().lstrip("#")
        if len(s) == 6:
            try:
                return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
            except Exception:
                pass
        return default

    def apply_color_mods(rgb, node):
        r, g, b = rgb
        alpha = 255
        if node is None:
            return (r, g, b, alpha)
        for ch in list(node):
            tag = ch.tag.split("}")[-1]
            val = ch.attrib.get("val")
            if val is None:
                continue
            try:
                v = int(val) / 100000.0
            except Exception:
                continue
            if tag == "alpha":
                alpha = max(0, min(255, int(round(255 * v))))
            elif tag == "tint":
                r = int(round(r * v + 255 * (1.0 - v)))
                g = int(round(g * v + 255 * (1.0 - v)))
                b = int(round(b * v + 255 * (1.0 - v)))
            elif tag == "shade":
                r = int(round(r * v))
                g = int(round(g * v))
                b = int(round(b * v))
            elif tag == "lumMod":
                r = max(0, min(255, int(round(r * v))))
                g = max(0, min(255, int(round(g * v))))
                b = max(0, min(255, int(round(b * v))))
            elif tag == "lumOff":
                off = int(round(255 * v))
                r = max(0, min(255, r + off))
                g = max(0, min(255, g + off))
                b = max(0, min(255, b + off))
        return (max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)), alpha)

    def resolve_clr(parent, theme_map, default=None):
        if parent is None:
            return default
        srgb = parent.find(f"{A_NS}srgbClr")
        if srgb is not None:
            return apply_color_mods(hex_to_rgb(srgb.attrib.get("val")), srgb)
        sch = parent.find(f"{A_NS}schemeClr")
        if sch is not None:
            k = sch.attrib.get("val", "")
            alias = {"bg1": "lt1", "tx1": "dk1", "bg2": "lt2", "tx2": "dk2"}.get(k, k)
            base = theme_map.get(alias, (15, 23, 42))
            return apply_color_mods(base, sch)
        sys_c = parent.find(f"{A_NS}sysClr")
        if sys_c is not None:
            return apply_color_mods(hex_to_rgb(sys_c.attrib.get("lastClr")), sys_c)
        return default

    def make_gradient_img(w, h, grad_node, theme_map):
        gs_lst = grad_node.find(f"{A_NS}gsLst")
        stops = []
        if gs_lst is not None:
            for gs in gs_lst.findall(f"{A_NS}gs"):
                pos = int(gs.attrib.get("pos", "0")) / 100000.0
                col = resolve_clr(gs, theme_map, (200, 200, 200, 255))
                if col:
                    stops.append((max(0.0, min(1.0, pos)), col))
        if not stops:
            return Image.new("RGBA", (max(1, w), max(1, h)), (220, 220, 220, 255))
        stops.sort(key=lambda x: x[0])

        def sample_stop(t):
            if t <= stops[0][0]:
                return stops[0][1]
            if t >= stops[-1][0]:
                return stops[-1][1]
            for i in range(len(stops) - 1):
                p0, c0 = stops[i]
                p1, c1 = stops[i + 1]
                if p0 <= t <= p1:
                    f = (t - p0) / max(1e-6, p1 - p0)
                    return tuple(int(round(c0[k] + (c1[k] - c0[k]) * f)) for k in range(4))
            return stops[-1][1]

        lin = grad_node.find(f"{A_NS}lin")
        path_el = grad_node.find(f"{A_NS}path")
        gw, gh = 48, 48
        small = Image.new("RGBA", (gw, gh))
        px = small.load()
        if path_el is not None:
            ftr = path_el.find(f"{A_NS}fillToRect")
            fcx, fcy = 0.5, 0.5
            if ftr is not None:
                l_f = int(ftr.attrib.get("l", "50000")) / 100000.0
                r_f = 1.0 - int(ftr.attrib.get("r", "50000")) / 100000.0
                t_f = int(ftr.attrib.get("t", "50000")) / 100000.0
                b_f = 1.0 - int(ftr.attrib.get("b", "50000")) / 100000.0
                fcx = max(0.0, min(1.0, (l_f + r_f) * 0.5))
                fcy = max(0.0, min(1.0, (t_f + b_f) * 0.5))
            rmax = max(0.5, math.hypot(max(fcx, 1.0 - fcx), max(fcy, 1.0 - fcy)))
            for y in range(gh):
                dy = (y / max(1, gh - 1)) - fcy
                for x in range(gw):
                    dx = (x / max(1, gw - 1)) - fcx
                    t = min(1.0, math.hypot(dx, dy) / rmax)
                    px[x, y] = sample_stop(t)
        else:
            ang_deg = (int(lin.attrib.get("ang", "5400000")) / 60000.0) if lin is not None else 90.0
            rad = math.radians(ang_deg)
            vx, vy = math.cos(rad), math.sin(rad)
            span = max(1e-6, abs(vx) + abs(vy))
            for y in range(gh):
                ny = (y / max(1, gh - 1)) - 0.5
                for x in range(gw):
                    nx = (x / max(1, gw - 1)) - 0.5
                    t = max(0.0, min(1.0, 0.5 + (nx * vx + ny * vy) / span))
                    px[x, y] = sample_stop(t)
        return small.resize((max(1, w), max(1, h)), Image.Resampling.BILINEAR)

    def build_prst_polygon(prst, w, h, av_map):
        if prst == "triangle":
            adj = av_map.get("adj", 50000) / 100000.0
            return [(w * adj, 0), (w, h), (0, h)]
        if prst == "rtTriangle":
            return [(0, 0), (w, h), (0, h)]
        if prst == "diamond":
            return [(w * 0.5, 0), (w, h * 0.5), (w * 0.5, h), (0, h * 0.5)]
        if prst == "trapezoid":
            adj = min(0.48, max(0.0, av_map.get("adj", 25000) / 100000.0))
            dx = min(w, h) * adj
            return [(dx, 0), (w - dx, 0), (w, h), (0, h)]
        if prst == "parallelogram":
            adj = min(0.48, max(0.0, av_map.get("adj", 25000) / 100000.0))
            dx = min(w, h) * adj
            return [(dx, 0), (w, 0), (w - dx, h), (0, h)]
        if prst in ("chevron", "homePlate"):
            tip = min(w * 0.45, h * (av_map.get("adj", 50000) / 100000.0))
            if prst == "homePlate":
                return [(0, 0), (w - tip, 0), (w, h * 0.5), (w - tip, h), (0, h)]
            return [(0, 0), (w - tip, 0), (w, h * 0.5), (w - tip, h), (0, h), (tip, h * 0.5)]
        if prst == "rightArrow":
            head = min(w * 0.45, h * 0.5)
            shaft = h * 0.25
            return [(0, shaft), (w - head, shaft), (w - head, 0), (w, h * 0.5), (w - head, h), (w - head, h - shaft), (0, h - shaft)]
        if prst == "leftArrow":
            head = min(w * 0.45, h * 0.5)
            shaft = h * 0.25
            return [(w, shaft), (head, shaft), (head, 0), (0, h * 0.5), (head, h), (head, h - shaft), (w, h - shaft)]
        if prst == "upArrow":
            head = min(h * 0.45, w * 0.5)
            shaft = w * 0.25
            return [(shaft, h), (shaft, head), (0, head), (w * 0.5, 0), (w, head), (w - shaft, head), (w - shaft, h)]
        if prst == "downArrow":
            head = min(h * 0.45, w * 0.5)
            shaft = w * 0.25
            return [(shaft, 0), (shaft, h - head), (0, h - head), (w * 0.5, h), (w, h - head), (w - shaft, h - head), (w - shaft, 0)]
        if prst == "pentagon":
            return [(w * 0.5, 0), (w, h * 0.38), (w * 0.81, h), (w * 0.19, h), (0, h * 0.38)]
        if prst == "hexagon":
            dx = w * 0.22
            return [(dx, 0), (w - dx, 0), (w, h * 0.5), (w - dx, h), (dx, h), (0, h * 0.5)]
        return None

    def extract_cust_geom_paths(cust_el, w, h):
        subpaths = []
        path_lst = cust_el.find(f"{A_NS}pathLst")
        if path_lst is None:
            return subpaths
        for p_el in path_lst.findall(f"{A_NS}path"):
            pw = float(p_el.attrib.get("w") or w or 1)
            ph = float(p_el.attrib.get("h") or h or 1)
            sx, sy = w / max(1e-6, pw), h / max(1e-6, ph)
            cur = []
            closed = False
            last_pt = (0.0, 0.0)
            for cmd in list(p_el):
                ctag = cmd.tag.split("}")[-1]
                if ctag == "moveTo":
                    if len(cur) >= 2:
                        subpaths.append((cur, closed))
                    pt = cmd.find(f"{A_NS}pt")
                    if pt is not None:
                        last_pt = (float(pt.attrib.get("x", 0)) * sx, float(pt.attrib.get("y", 0)) * sy)
                        cur = [last_pt]
                        closed = False
                elif ctag == "lnTo":
                    pt = cmd.find(f"{A_NS}pt")
                    if pt is not None:
                        last_pt = (float(pt.attrib.get("x", 0)) * sx, float(pt.attrib.get("y", 0)) * sy)
                        cur.append(last_pt)
                elif ctag == "cubicBezTo":
                    pts = cmd.findall(f"{A_NS}pt")
                    if len(pts) == 3:
                        p0 = last_pt
                        p1 = (float(pts[0].attrib.get("x", 0)) * sx, float(pts[0].attrib.get("y", 0)) * sy)
                        p2 = (float(pts[1].attrib.get("x", 0)) * sx, float(pts[1].attrib.get("y", 0)) * sy)
                        p3 = (float(pts[2].attrib.get("x", 0)) * sx, float(pts[2].attrib.get("y", 0)) * sy)
                        for s_i in range(1, 9):
                            t = s_i / 8.0
                            mt = 1.0 - t
                            bx = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
                            by = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
                            cur.append((bx, by))
                        last_pt = p3
                elif ctag == "quadBezTo":
                    pts = cmd.findall(f"{A_NS}pt")
                    if len(pts) == 2:
                        p0 = last_pt
                        p1 = (float(pts[0].attrib.get("x", 0)) * sx, float(pts[0].attrib.get("y", 0)) * sy)
                        p2 = (float(pts[1].attrib.get("x", 0)) * sx, float(pts[1].attrib.get("y", 0)) * sy)
                        for s_i in range(1, 7):
                            t = s_i / 6.0
                            mt = 1.0 - t
                            cur.append((mt**2 * p0[0] + 2 * mt * t * p1[0] + t**2 * p2[0], mt**2 * p0[1] + 2 * mt * t * p1[1] + t**2 * p2[1]))
                        last_pt = p2
                elif ctag == "close":
                    closed = True
            if len(cur) >= 2:
                subpaths.append((cur, closed))
        return subpaths

    def draw_dashed_polyline(draw_obj, pts, color, width, closed=False, dashed=False):
        if len(pts) < 2:
            return
        segs = list(zip(pts, pts[1:])) + ([(pts[-1], pts[0])] if closed else [])
        if not dashed:
            for a, b in segs:
                draw_obj.line([a, b], fill=color, width=width)
            return
        dash_len = max(4.0, width * 3.5)
        gap_len = max(3.0, width * 2.2)
        for a, b in segs:
            dist = math.hypot(b[0] - a[0], b[1] - a[1])
            if dist < 1e-3:
                continue
            ux, uy = (b[0] - a[0]) / dist, (b[1] - a[1]) / dist
            pos = 0.0
            while pos < dist:
                end = min(dist, pos + dash_len)
                draw_obj.line([(a[0] + ux * pos, a[1] + uy * pos), (a[0] + ux * end, a[1] + uy * end)], fill=color, width=width)
                pos += dash_len + gap_len

    def wrap_paragraph(text, font, max_w):
        if not text:
            return [""]
        lines = []
        for raw_ln in text.split("\n"):
            if not raw_ln:
                lines.append("")
                continue
            if font.getlength(raw_ln) <= max_w:
                lines.append(raw_ln)
                continue
            cur = ""
            # Tokenize keeping Latin words intact while splitting CJK chars individually
            tokens = re.findall(r"[A-Za-z0-9_./:+%\-']+|\s+|.", raw_ln)
            for tok in tokens:
                cand = cur + tok
                if not cur or font.getlength(cand) <= max_w:
                    cur = cand
                else:
                    lines.append(cur.rstrip())
                    cur = tok.lstrip() if tok.isspace() else tok
                    # Break extra-long single Latin token if wider than box
                    while len(cur) > 1 and font.getlength(cur) > max_w:
                        cut = max(1, int(len(cur) * max_w / max(1.0, font.getlength(cur))))
                        lines.append(cur[:cut])
                        cur = cur[cut:]
            if cur:
                lines.append(cur.rstrip())
        return lines or [""]

    def draw_txbody(canvas, txbody, box_x, box_y, box_w, box_h, theme_map, rot_deg=0.0):
        if txbody is None or box_w < 4 or box_h < 4:
            return
        bpr = txbody.find(f"{A_NS}bodyPr")
        l_ins = int(bpr.attrib.get("lIns", "91440")) / 9525.0 if bpr is not None else 9.6
        r_ins = int(bpr.attrib.get("rIns", "91440")) / 9525.0 if bpr is not None else 9.6
        t_ins = int(bpr.attrib.get("tIns", "45720")) / 9525.0 if bpr is not None else 4.8
        b_ins = int(bpr.attrib.get("bIns", "45720")) / 9525.0 if bpr is not None else 4.8
        anchor = bpr.attrib.get("anchor", "t") if bpr is not None else "t"
        no_wrap = (bpr is not None and bpr.attrib.get("wrap") == "none")

        inner_w = max(8.0, box_w - l_ins - r_ins)
        inner_h = max(8.0, box_h - t_ins - b_ins)

        rendered_lines = []
        total_h = 0.0
        for p_el in txbody.findall(f"{A_NS}p"):
            ppr = p_el.find(f"{A_NS}pPr")
            algn = ppr.attrib.get("algn", "l") if ppr is not None else "l"
            line_mult = 1.22
            spc_aft_px = 0.0
            if ppr is not None:
                ln_spc = ppr.find(f"{A_NS}lnSpc")
                if ln_spc is not None:
                    sp = ln_spc.find(f"{A_NS}spcPct")
                    if sp is not None:
                        line_mult = max(0.95, min(2.4, int(sp.attrib.get("val", "120000")) / 100000.0))
                sa = ppr.find(f"{A_NS}spcAft")
                if sa is not None:
                    sp_pt = sa.find(f"{A_NS}spcPts")
                    if sp_pt is not None:
                        spc_aft_px = (int(sp_pt.attrib.get("val", "0")) / 100.0) / 0.75

            def_sz_pt = 14.0
            def_bold = False
            def_italic = False
            def_clr = (15, 23, 42, 255)
            def_rpr = ppr.find(f"{A_NS}defRPr") if ppr is not None else None
            if def_rpr is not None:
                if "sz" in def_rpr.attrib:
                    def_sz_pt = int(def_rpr.attrib["sz"]) / 100.0
                if def_rpr.attrib.get("b") in ("1", "true"):
                    def_bold = True
                if def_rpr.attrib.get("i") in ("1", "true"):
                    def_italic = True
                sf_def = def_rpr.find(f"{A_NS}solidFill")
                c_def = resolve_clr(sf_def, theme_map)
                if c_def:
                    def_clr = c_def

            styled_runs = []
            for child in list(p_el):
                ctag = child.tag.split("}")[-1]
                if ctag == "br":
                    styled_runs.append(("\n", def_sz_pt, def_bold, def_italic, def_clr))
                elif ctag in ("r", "fld"):
                    t_el = child.find(f"{A_NS}t")
                    if t_el is not None and t_el.text:
                        r_sz = def_sz_pt
                        r_bold = def_bold
                        r_ital = def_italic
                        r_clr = def_clr
                        rpr = child.find(f"{A_NS}rPr")
                        if rpr is not None:
                            if "sz" in rpr.attrib:
                                r_sz = int(rpr.attrib["sz"]) / 100.0
                            if "b" in rpr.attrib:
                                r_bold = rpr.attrib.get("b") in ("1", "true")
                            else:
                                ea_el = rpr.find(f"{A_NS}ea")
                                lat_el = rpr.find(f"{A_NS}latin")
                                tf_name = (ea_el.attrib.get("typeface", "") if ea_el is not None else "") + " " + (lat_el.attrib.get("typeface", "") if lat_el is not None else "")
                                if re.search(r"bold|heavy|black|semibold|demi|w[6-9]|中粗|粗黑|大黑|特粗", tf_name, re.I):
                                    r_bold = True
                            if "i" in rpr.attrib:
                                r_ital = rpr.attrib.get("i") in ("1", "true")
                            sf = rpr.find(f"{A_NS}solidFill")
                            c = resolve_clr(sf, theme_map)
                            if c:
                                r_clr = c
                        styled_runs.append((t_el.text, r_sz, r_bold, r_ital, r_clr))
            if not styled_runs:
                continue

            # Wrap rich styled runs into lines while preserving per-run color, bold, italic, and size
            p_lines = []
            cur_spans = []
            cur_w = 0.0
            for r_txt, r_sz, r_bold, r_ital, r_clr in styled_runs:
                f_px = r_sz / 0.75
                r_font = get_font(f_px, bold=r_bold)
                f_key = (max(7, min(220, int(round(f_px)))), bool(r_bold))
                faux_sw = max(1, int(round(f_px * 0.028))) if (r_bold and not font_is_true_bold.get(f_key, False)) else 0
                parts = r_txt.split("\n")
                for pi, part in enumerate(parts):
                    if pi > 0:
                        p_lines.append(cur_spans)
                        cur_spans = []
                        cur_w = 0.0
                    if not part:
                        continue
                    if no_wrap:
                        cur_spans.append((part, r_font, r_clr, r_ital, faux_sw, f_px))
                        cur_w += r_font.getlength(part)
                        continue
                    tokens = re.findall(r"[A-Za-z0-9_./:+%\-']+|\s+|.", part)
                    seg = ""
                    for tok in tokens:
                        tw = r_font.getlength(seg + tok)
                        if cur_w + tw <= inner_w or (not cur_spans and not seg):
                            seg += tok
                        else:
                            if seg:
                                cur_spans.append((seg, r_font, r_clr, r_ital, faux_sw, f_px))
                            p_lines.append(cur_spans)
                            cur_spans = []
                            cur_w = 0.0
                            seg = tok.lstrip() if tok.isspace() else tok
                            while len(seg) > 1 and r_font.getlength(seg) > inner_w:
                                cut = max(1, int(len(seg) * inner_w / max(1.0, r_font.getlength(seg))))
                                p_lines.append([(seg[:cut], r_font, r_clr, r_ital, faux_sw, f_px)])
                                seg = seg[cut:]
                    if seg:
                        cur_spans.append((seg, r_font, r_clr, r_ital, faux_sw, f_px))
                        cur_w += r_font.getlength(seg)
            p_lines.append(cur_spans)

            for spans in p_lines:
                max_fpx = max((sp_it[5] for sp_it in spans), default=(def_sz_pt / 0.75))
                lh = max_fpx * line_mult
                rendered_lines.append((spans, algn, lh, max_fpx, 0.0))
                total_h += lh
            if spc_aft_px > 0 and rendered_lines:
                total_h += spc_aft_px
                prev_it = rendered_lines[-1]
                rendered_lines[-1] = prev_it[:-1] + (spc_aft_px,)

        if not rendered_lines:
            return

        if anchor == "ctr":
            start_y = box_y + t_ins + (inner_h - total_h) * 0.5
        elif anchor == "b":
            start_y = box_y + box_h - b_ins - total_h
        else:
            start_y = box_y + t_ins

        draw = ImageDraw.Draw(canvas)
        cur_y = start_y
        for spans, algn, lh, max_fpx, extra in rendered_lines:
            lw = sum(sp_it[1].getlength(sp_it[0]) for sp_it in spans if sp_it[0])
            if algn == "ctr":
                tx = box_x + l_ins + (inner_w - lw) * 0.5
            elif algn == "r":
                tx = box_x + box_w - r_ins - lw
            else:
                tx = box_x + l_ins
            cx = tx
            for ln, font, clr, is_ital, faux_sw, f_px in spans:
                if not ln:
                    continue
                sw_px = font.getlength(ln)
                # Align mixed-size inline spans optically to the line's baseline
                y_off = max(0.0, (max_fpx - f_px) * 0.78)
                if is_ital:
                    shear_k = 0.22
                    strip_h = max(12, int(math.ceil(max(lh, f_px * 1.35))) + 6)
                    shear_pad = int(math.ceil(shear_k * strip_h)) + 6
                    strip_w = max(16, int(math.ceil(sw_px)) + shear_pad * 2)
                    strip = Image.new("RGBA", (strip_w, strip_h), (0, 0, 0, 0))
                    sdraw = ImageDraw.Draw(strip)
                    sdraw.text(
                        (shear_pad, 2),
                        ln,
                        fill=clr,
                        font=font,
                        stroke_width=faux_sw,
                        stroke_fill=clr if faux_sw else None,
                    )
                    base_h = max(8.0, f_px * 1.05)
                    sheared = strip.transform(
                        (strip_w, strip_h),
                        Image.Transform.AFFINE,
                        (1.0, shear_k, -shear_k * base_h, 0.0, 1.0, 0.0),
                        resample=Image.Resampling.BICUBIC,
                    )
                    ox = int(round(cx - shear_pad - shear_k * base_h * 0.35))
                    oy = int(round(cur_y + y_off - 2))
                    canvas.alpha_composite(sheared, (ox, oy))
                else:
                    draw.text(
                        (cx, cur_y + y_off),
                        ln,
                        fill=clr,
                        font=font,
                        stroke_width=faux_sw,
                        stroke_fill=clr if faux_sw else None,
                    )
                cx += sw_px
            cur_y += lh + extra

    def render_chart_to_canvas(canvas, zf, chart_part, bx, by, bw, bh, theme_map):
        if chart_part not in zf.namelist() or bw < 24 or bh < 24:
            return
        try:
            root = ET.fromstring(zf.read(chart_part))
        except Exception:
            return

        def paint_rgba_rect(x0, y0, x1, y1, fill_rgba=None, stroke_rgba=None, stroke_w=1):
            rx0, ry0 = int(round(x0)), int(round(y0))
            rx1, ry1 = int(round(x1)), int(round(y1))
            rw_i, rh_i = max(1, rx1 - rx0), max(1, ry1 - ry0)
            if fill_rgba and fill_rgba[3] > 0:
                ov = Image.new("RGBA", (rw_i, rh_i), fill_rgba)
                canvas.alpha_composite(ov, (rx0, ry0))
            if stroke_rgba and stroke_rgba[3] > 0 and stroke_w > 0:
                d_loc = ImageDraw.Draw(canvas)
                d_loc.rectangle([rx0, ry0, rx1, ry1], outline=stroke_rgba, width=stroke_w)

        # Respect explicit chartSpace <c:spPr> fill/border (<a:noFill/> = 100% transparent!)
        cs_sp = root.find(f"{C_NS}spPr")
        cs_fill = None
        cs_stroke = None
        cs_sw = 1
        if cs_sp is not None:
            if cs_sp.find(f"{A_NS}noFill") is None:
                cs_fill = resolve_clr(cs_sp.find(f"{A_NS}solidFill"), theme_map)
            ln_cs = cs_sp.find(f"{A_NS}ln")
            if ln_cs is not None and ln_cs.find(f"{A_NS}noFill") is None:
                cs_stroke = resolve_clr(ln_cs.find(f"{A_NS}solidFill"), theme_map)
                cs_sw = max(1, int(round(int(ln_cs.attrib.get("w", "12700")) / 9525.0)))
        if cs_fill or cs_stroke:
            paint_rgba_rect(bx, by, bx + bw, by + bh, fill_rgba=cs_fill, stroke_rgba=cs_stroke, stroke_w=cs_sw)

        draw = ImageDraw.Draw(canvas)
        # Extract title
        title_txts = [t.text for t in root.findall(f".//{C_NS}title//{A_NS}t") if t.text]
        top_pad = 14
        if title_txts:
            tf = get_font(14, bold=True)
            tstr = "".join(title_txts)[:40]
            draw.text((bx + (bw - tf.getlength(tstr)) * 0.5, by + 4), tstr, fill=(15, 23, 42, 255), font=tf)
            top_pad = 28

        # Collect series & categories
        series = []
        cats = []
        default_palette = [(225, 29, 72, 255), (37, 99, 235, 255), (245, 158, 11, 255), (16, 185, 129, 255), (99, 102, 241, 255)]
        plot_kind = "bar"
        if root.find(f".//{C_NS}doughnutChart") is not None:
            plot_kind = "doughnut"
        elif root.find(f".//{C_NS}pieChart") is not None:
            plot_kind = "pie"
        elif root.find(f".//{C_NS}lineChart") is not None and root.find(f".//{C_NS}barChart") is None:
            plot_kind = "line"

        for si, ser in enumerate(root.findall(f".//{C_NS}ser")):
            if not cats:
                for pt in ser.findall(f".//{C_NS}cat//{C_NS}pt"):
                    v_el = pt.find(f"{C_NS}v")
                    cats.append(v_el.text if (v_el is not None and v_el.text) else "")
            vals = []
            for pt in ser.findall(f".//{C_NS}val//{C_NS}pt"):
                v_el = pt.find(f"{C_NS}v")
                if v_el is not None and v_el.text:
                    try:
                        vals.append(float(v_el.text))
                    except Exception:
                        vals.append(0.0)
            sf = ser.find(f"{C_NS}spPr/{A_NS}solidFill")
            ln_sf = ser.find(f"{C_NS}spPr/{A_NS}ln/{A_NS}solidFill")
            clr = resolve_clr(sf, theme_map) or resolve_clr(ln_sf, theme_map) or default_palette[si % len(default_palette)]
            if vals:
                series.append((clr, vals))
        if not series:
            return

        # Check data-label visibility, format, and axis visibility
        dlbls = root.find(f".//{C_NS}dLbls")
        show_val = False
        dl_is_pct = False
        dl_clr = (51, 65, 85, 255)
        dl_sz = 10.5
        if dlbls is not None:
            sv_el = dlbls.find(f"{C_NS}showVal")
            show_val = sv_el is not None and sv_el.attrib.get("val") in ("1", "true")
            nf_el = dlbls.find(f"{C_NS}numFmt")
            if nf_el is not None and "%" in nf_el.attrib.get("formatCode", ""):
                dl_is_pct = True
            dl_rpr = dlbls.find(f".//{A_NS}defRPr")
            if dl_rpr is not None:
                if "sz" in dl_rpr.attrib:
                    dl_sz = max(8.0, min(14.0, int(dl_rpr.attrib["sz"]) / 100.0))
                dc = resolve_clr(dl_rpr.find(f"{A_NS}solidFill"), theme_map)
                if dc:
                    dl_clr = dc

        val_ax = root.find(f".//{C_NS}valAx")
        cat_ax = root.find(f".//{C_NS}catAx")
        val_hidden = val_ax is not None and (
            (val_ax.find(f"{C_NS}delete") is not None and val_ax.find(f"{C_NS}delete").attrib.get("val") == "1")
            or (val_ax.find(f"{C_NS}tickLblPos") is not None and val_ax.find(f"{C_NS}tickLblPos").attrib.get("val") == "none")
        )
        cat_hidden = cat_ax is not None and (
            (cat_ax.find(f"{C_NS}delete") is not None and cat_ax.find(f"{C_NS}delete").attrib.get("val") == "1")
            or (cat_ax.find(f"{C_NS}tickLblPos") is not None and cat_ax.find(f"{C_NS}tickLblPos").attrib.get("val") == "none")
        )
        cat_clr = (71, 85, 105, 255)
        cat_sz = 10.0
        if cat_ax is not None:
            crpr = cat_ax.find(f".//{A_NS}defRPr")
            if crpr is not None:
                if "sz" in crpr.attrib:
                    cat_sz = max(8.0, min(13.0, int(crpr.attrib["sz"]) / 100.0))
                cc = resolve_clr(crpr.find(f"{A_NS}solidFill"), theme_map)
                if cc:
                    cat_clr = cc

        left_pad = 12 if (val_hidden or plot_kind in ("pie", "doughnut")) else 34
        bot_pad = 8 if (cat_hidden or not cats or plot_kind in ("pie", "doughnut")) else 24
        px0, py0 = bx + left_pad, by + top_pad + (10 if show_val else 4)
        px1, py1 = bx + bw - 10, by + bh - bot_pad
        pw_c, ph_c = max(10, px1 - px0), max(10, py1 - py0)

        # Optional explicit <c:plotArea>/<c:spPr> background (<a:noFill/> = 100% transparent!)
        pa_sp = root.find(f".//{C_NS}plotArea/{C_NS}spPr")
        if pa_sp is not None and pa_sp.find(f"{A_NS}noFill") is None:
            pa_fill = resolve_clr(pa_sp.find(f"{A_NS}solidFill"), theme_map)
            if pa_fill:
                paint_rgba_rect(px0, py0, px1, py1, fill_rgba=pa_fill)

        if plot_kind in ("pie", "doughnut"):
            vals = series[0][1]
            tot = sum(max(0.0, v) for v in vals) or 1.0
            rad = int(round(min(pw_c, ph_c) * 0.44))
            cx, cy = int(round((px0 + px1) * 0.5)), int(round((py0 + py1) * 0.5))
            pw_p = max(4, rad * 2 + 4)
            patch = Image.new("RGBA", (pw_p, pw_p), (0, 0, 0, 0))
            pd_p = ImageDraw.Draw(patch)
            ang = -90.0
            for vi, v in enumerate(vals):
                sweep = 360.0 * max(0.0, v) / tot
                pd_p.pieslice([2, 2, 2 + rad * 2, 2 + rad * 2], start=ang, end=ang + sweep, fill=default_palette[vi % len(default_palette)])
                ang += sweep
            if plot_kind == "doughnut":
                ir = int(round(rad * 0.54))
                c_mid = rad + 2
                mask = Image.new("L", (pw_p, pw_p), 255)
                ImageDraw.Draw(mask).ellipse([c_mid - ir, c_mid - ir, c_mid + ir, c_mid + ir], fill=0)
                patch.putalpha(ImageChops.multiply(patch.getchannel("A"), mask))
            canvas.alpha_composite(patch, (cx - rad - 2, cy - rad - 2))
            return

        # Optional subtle gridlines + axis baseline
        vmax = max(max(v for _, vs in series for v in vs), 1e-6)
        if val_ax is not None and val_ax.find(f"{C_NS}majorGridlines") is not None:
            gl_clr = resolve_clr(val_ax.find(f"{C_NS}majorGridlines/{C_NS}spPr/{A_NS}ln/{A_NS}solidFill"), theme_map) or (203, 213, 225, 130)
            for gi in range(1, 4):
                gy = py1 - ph_c * (gi / 4.0)
                draw.line([(px0, gy), (px1, gy)], fill=gl_clr, width=1)
        ax_ln_clr = None
        if cat_ax is not None:
            cln = cat_ax.find(f"{C_NS}spPr/{A_NS}ln")
            if cln is not None and cln.find(f"{A_NS}noFill") is None:
                ax_ln_clr = resolve_clr(cln.find(f"{A_NS}solidFill"), theme_map)
        draw.line([(px0, py1), (px1, py1)], fill=ax_ln_clr or (148, 163, 184, 180), width=1)
        if not val_hidden:
            draw.line([(px0, py0), (px0, py1)], fill=(148, 163, 184, 160), width=1)
            vf = get_font(10.0, bold=False)
            for gi in (0, 2, 4):
                vy = py1 - ph_c * (gi / 4.0)
                vstr = f"{int(round(vmax * gi / 4.0))}"
                draw.text((px0 - vf.getlength(vstr) - 4, vy - 6), vstr, fill=cat_clr, font=vf)

        n_cats = max(len(vs) for _, vs in series)
        slot_w = pw_c / max(1, n_cats)
        dl_font = get_font(dl_sz / 0.75 * 0.85, bold=True)
        cat_font = get_font(cat_sz / 0.75 * 0.82, bold=False)

        if plot_kind == "bar":
            n_ser = len(series)
            bar_w = max(4.0, (slot_w * 0.62) / max(1, n_ser))
            group_w = bar_w * n_ser
            for si, (clr, vs) in enumerate(series):
                for ci, v in enumerate(vs):
                    bh_v = max(2.0, (max(0.0, v) / vmax) * (ph_c * 0.88))
                    x0 = px0 + ci * slot_w + (slot_w - group_w) * 0.5 + si * bar_w
                    draw.rectangle([x0, py1 - bh_v, x0 + bar_w - 1, py1], fill=clr)
                    if show_val:
                        lbl = f"{v:.1f}%" if dl_is_pct else (f"{int(v)}" if abs(v - round(v)) < 0.05 else f"{v:.1f}")
                        lw = dl_font.getlength(lbl)
                        draw.text((x0 + (bar_w - lw) * 0.5, max(by + 2, py1 - bh_v - dl_sz - 4)), lbl, fill=dl_clr, font=dl_font)
        else:
            for si, (clr, vs) in enumerate(series):
                pts = []
                for ci, v in enumerate(vs):
                    cx_p = px0 + (ci + 0.5) * slot_w
                    cy_p = py1 - (max(0.0, v) / vmax) * (ph_c * 0.88)
                    pts.append((cx_p, cy_p))
                if len(pts) >= 2:
                    draw.line(pts, fill=clr, width=3)
                for cx_p, cy_p in pts:
                    draw.ellipse([cx_p - 3.5, cy_p - 3.5, cx_p + 3.5, cy_p + 3.5], fill=clr)

        if not cat_hidden and cats:
            used_cats = [str(cats[ci] or "") for ci in range(min(n_cats, len(cats)))]
            max_cat_w = max((cat_font.getlength(t) for t in used_cats if t), default=0.0)
            if max_cat_w > slot_w * 0.92 and max_cat_w > 0:
                shrink_px = max(7.0, (cat_sz / 0.75 * 0.82) * (slot_w * 0.90 / max_cat_w))
                cat_font = get_font(shrink_px, bold=False)
            for ci, c_txt in enumerate(used_cats):
                if not c_txt:
                    continue
                cw_t = cat_font.getlength(c_txt)
                cx_t = px0 + (ci + 0.5) * slot_w - cw_t * 0.5
                draw.text((cx_t, py1 + 4), c_txt, fill=cat_clr, font=cat_font)

    def render_shape(canvas, sp, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off=(0.0, 0.0, 1.0, 1.0)):
        sp_pr = sp.find(f"{P_NS}spPr")
        if sp_pr is None:
            return
        xfrm = sp_pr.find(f"{A_NS}xfrm")
        if xfrm is None:
            return
        off = xfrm.find(f"{A_NS}off")
        ext = xfrm.find(f"{A_NS}ext")
        if off is None or ext is None:
            return
        ox, oy, gsx, gsy = tx_off
        x = ox + (float(off.attrib.get("x", 0)) / 9525.0) * sx * gsx
        y = oy + (float(off.attrib.get("y", 0)) / 9525.0) * sy * gsy
        w = max(1.0, (float(ext.attrib.get("cx", 0)) / 9525.0) * sx * gsx)
        h = max(1.0, (float(ext.attrib.get("cy", 0)) / 9525.0) * sy * gsy)
        rot_deg = int(xfrm.attrib.get("rot", "0")) / 60000.0
        flip_h = xfrm.attrib.get("flipH") in ("1", "true")
        flip_v = xfrm.attrib.get("flipV") in ("1", "true")

        # Determine fill & stroke
        no_fill = sp_pr.find(f"{A_NS}noFill") is not None
        solid_el = sp_pr.find(f"{A_NS}solidFill")
        grad_el = sp_pr.find(f"{A_NS}gradFill")
        fill_rgba = None if no_fill else resolve_clr(solid_el, theme_map)
        ln_el = sp_pr.find(f"{A_NS}ln")
        stroke_rgba = None
        stroke_w = 0
        stroke_dashed = False
        head_end = None
        tail_end = None
        if ln_el is not None and ln_el.find(f"{A_NS}noFill") is None:
            stroke_rgba = resolve_clr(ln_el.find(f"{A_NS}solidFill"), theme_map)
            if stroke_rgba:
                stroke_w = max(1, int(round((int(ln_el.attrib.get("w", "12700")) / 9525.0) * sx)))
                pd = ln_el.find(f"{A_NS}prstDash")
                if pd is not None and pd.attrib.get("val", "solid") != "solid":
                    stroke_dashed = True
                he = ln_el.find(f"{A_NS}headEnd")
                if he is not None and he.attrib.get("type", "none") != "none":
                    head_end = he.attrib
                te = ln_el.find(f"{A_NS}tailEnd")
                if te is not None and te.attrib.get("type", "none") != "none":
                    tail_end = te.attrib

        def draw_arrowhead(d_obj, p_from, p_tip, end_attr, color, sw):
            if not end_attr or not color:
                return
            dx, dy = p_tip[0] - p_from[0], p_tip[1] - p_from[1]
            dist = math.hypot(dx, dy)
            if dist < 1e-3:
                return
            ux, uy = dx / dist, dy / dist
            px_v, py_v = -uy, ux
            sz_map = {"sm": 3.2, "med": 4.4, "lg": 6.0}
            alen = max(6.0, sw * sz_map.get(end_attr.get("len", "med"), 4.4))
            awid = max(4.5, sw * sz_map.get(end_attr.get("w", "med"), 4.4) * 0.72)
            base = (p_tip[0] - ux * alen, p_tip[1] - uy * alen)
            p_l = (base[0] + px_v * awid, base[1] + py_v * awid)
            p_r = (base[0] - px_v * awid, base[1] - py_v * awid)
            d_obj.polygon([p_tip, p_l, p_r], fill=color)

        def build_round_rect_pts(x0, y0, rw, rh, rad):
            r = max(0.0, min(float(rad), rw * 0.5, rh * 0.5))
            if r < 2.0:
                return [(x0, y0), (x0 + rw, y0), (x0 + rw, y0 + rh), (x0, y0 + rh)]
            pts = []
            corners = [
                (x0 + rw - r, y0 + r, -math.pi * 0.5, 0.0),
                (x0 + rw - r, y0 + rh - r, 0.0, math.pi * 0.5),
                (x0 + r, y0 + rh - r, math.pi * 0.5, math.pi),
                (x0 + r, y0 + r, math.pi, math.pi * 1.5),
            ]
            for cx_c, cy_c, a0, a1 in corners:
                for step in range(5):
                    ang = a0 + (a1 - a0) * (step / 4.0)
                    pts.append((cx_c + math.cos(ang) * r, cy_c + math.sin(ang) * r))
            return pts

        prst_el = sp_pr.find(f"{A_NS}prstGeom")
        cust_el = sp_pr.find(f"{A_NS}custGeom")
        prst = prst_el.attrib.get("prst", "rect") if prst_el is not None else ("custGeom" if cust_el is not None else "rect")
        av_map = {}
        if prst_el is not None:
            for gd in prst_el.findall(f"{A_NS}avLst/{A_NS}gd"):
                fmla = gd.attrib.get("fmla", "")
                m_v = re.search(r"val\s+(-?\d+)", fmla)
                if m_v:
                    av_map[gd.attrib.get("name", "")] = int(m_v.group(1))

        iw, ih = max(2, int(round(w))), max(2, int(round(h)))
        is_line = prst in ("line", "straightConnector1", "bentConnector3") or sp.tag.endswith("cxnSp")

        if fill_rgba or grad_el is not None or stroke_rgba:
            pad = max(12 if (head_end or tail_end) else 4, stroke_w + 4)
            patch = Image.new("RGBA", (iw + pad * 2, ih + pad * 2), (0, 0, 0, 0))
            pdraw = ImageDraw.Draw(patch)
            if is_line:
                p0 = (pad + (iw if flip_h else 0), pad + (ih if flip_v else 0))
                p1 = (pad + (0 if flip_h else iw), pad + (0 if flip_v else ih))
                if stroke_rgba:
                    draw_dashed_polyline(pdraw, [p0, p1], stroke_rgba, max(1, stroke_w), closed=False, dashed=stroke_dashed)
                    if head_end:
                        draw_arrowhead(pdraw, p1, p0, head_end, stroke_rgba, stroke_w)
                    if tail_end:
                        draw_arrowhead(pdraw, p0, p1, tail_end, stroke_rgba, stroke_w)
            else:
                # Build alpha mask for geometry
                mask = Image.new("L", (iw + pad * 2, ih + pad * 2), 0)
                mdraw = ImageDraw.Draw(mask)
                poly = None
                cust_paths = None
                if prst == "custGeom" and cust_el is not None:
                    cust_paths = extract_cust_geom_paths(cust_el, iw, ih)
                    for pts, _ in cust_paths:
                        shifted = [(px_i + pad, py_i + pad) for px_i, py_i in pts]
                        if len(shifted) >= 3:
                            mdraw.polygon(shifted, fill=255)
                elif prst == "ellipse":
                    mdraw.ellipse([pad, pad, pad + iw, pad + ih], fill=255)
                elif prst == "donut":
                    mdraw.ellipse([pad, pad, pad + iw, pad + ih], fill=255)
                    adj = min(0.48, max(0.05, av_map.get("adj", 25000) / 100000.0))
                    ins = min(iw, ih) * adj
                    mdraw.ellipse([pad + ins, pad + ins, pad + iw - ins, pad + ih - ins], fill=0)
                elif prst == "roundRect":
                    adj = min(0.5, max(0.0, av_map.get("adj", 16667) / 100000.0))
                    rad = int(round(min(iw, ih) * adj))
                    mdraw.rounded_rectangle([pad, pad, pad + iw, pad + ih], radius=rad, fill=255)
                else:
                    poly = build_prst_polygon(prst, iw, ih, av_map)
                    if poly:
                        mdraw.polygon([(px_i + pad, py_i + pad) for px_i, py_i in poly], fill=255)
                    else:
                        mdraw.rectangle([pad, pad, pad + iw, pad + ih], fill=255)

                if grad_el is not None:
                    g_img = make_gradient_img(iw, ih, grad_el, theme_map)
                    g_full = Image.new("RGBA", patch.size, (0, 0, 0, 0))
                    g_full.paste(g_img, (pad, pad))
                    patch = Image.composite(g_full, patch, mask)
                    pdraw = ImageDraw.Draw(patch)
                elif fill_rgba:
                    solid_img = Image.new("RGBA", patch.size, fill_rgba)
                    patch = Image.composite(solid_img, patch, mask)
                    pdraw = ImageDraw.Draw(patch)

                if stroke_rgba and stroke_w > 0:
                    if cust_paths:
                        for pts, cl in cust_paths:
                            sh_pts = [(px_i + pad, py_i + pad) for px_i, py_i in pts]
                            draw_dashed_polyline(pdraw, sh_pts, stroke_rgba, stroke_w, closed=cl, dashed=stroke_dashed)
                            if not cl and len(sh_pts) >= 2:
                                if head_end:
                                    draw_arrowhead(pdraw, sh_pts[1], sh_pts[0], head_end, stroke_rgba, stroke_w)
                                if tail_end:
                                    draw_arrowhead(pdraw, sh_pts[-2], sh_pts[-1], tail_end, stroke_rgba, stroke_w)
                    elif prst == "ellipse":
                        pdraw.ellipse([pad, pad, pad + iw, pad + ih], outline=stroke_rgba, width=stroke_w)
                    elif prst == "roundRect":
                        adj = min(0.5, max(0.0, av_map.get("adj", 16667) / 100000.0))
                        rad = int(round(min(iw, ih) * adj))
                        if stroke_dashed:
                            if ih <= 3:
                                draw_dashed_polyline(pdraw, [(pad, pad + ih * 0.5), (pad + iw, pad + ih * 0.5)], stroke_rgba, stroke_w, closed=False, dashed=True)
                            elif iw <= 3:
                                draw_dashed_polyline(pdraw, [(pad + iw * 0.5, pad), (pad + iw * 0.5, pad + ih)], stroke_rgba, stroke_w, closed=False, dashed=True)
                            else:
                                rr_pts = build_round_rect_pts(pad, pad, iw, ih, rad)
                                draw_dashed_polyline(pdraw, rr_pts, stroke_rgba, stroke_w, closed=True, dashed=True)
                        else:
                            pdraw.rounded_rectangle([pad, pad, pad + iw, pad + ih], radius=rad, outline=stroke_rgba, width=stroke_w)
                    elif poly:
                        draw_dashed_polyline(pdraw, [(px_i + pad, py_i + pad) for px_i, py_i in poly], stroke_rgba, stroke_w, closed=True, dashed=stroke_dashed)
                    else:
                        if stroke_dashed:
                            if ih <= 3:
                                draw_dashed_polyline(pdraw, [(pad, pad + ih * 0.5), (pad + iw, pad + ih * 0.5)], stroke_rgba, stroke_w, closed=False, dashed=True)
                            elif iw <= 3:
                                draw_dashed_polyline(pdraw, [(pad + iw * 0.5, pad), (pad + iw * 0.5, pad + ih)], stroke_rgba, stroke_w, closed=False, dashed=True)
                            else:
                                rect_pts = [(pad, pad), (pad + iw, pad), (pad + iw, pad + ih), (pad, pad + ih)]
                                draw_dashed_polyline(pdraw, rect_pts, stroke_rgba, stroke_w, closed=True, dashed=True)
                        else:
                            pdraw.rectangle([pad, pad, pad + iw, pad + ih], outline=stroke_rgba, width=stroke_w)

            # Optional <a:effectLst><a:outerShdw> Gaussian-blurred drop shadow
            shdw_el = sp_pr.find(f"{A_NS}effectLst/{A_NS}outerShdw")
            if shdw_el is not None and not is_line:
                sh_blur = max(1.0, (int(shdw_el.attrib.get("blurRad", "76200")) / 9525.0) * sx)
                sh_dist = (int(shdw_el.attrib.get("dist", "38100")) / 9525.0) * sx
                sh_dir_rad = math.radians(int(shdw_el.attrib.get("dir", "5400000")) / 60000.0)
                sh_dx = int(round(math.cos(sh_dir_rad) * sh_dist))
                sh_dy = int(round(math.sin(sh_dir_rad) * sh_dist))
                sh_clr = resolve_clr(shdw_el, theme_map, (0, 0, 0, 38))
                if sh_clr and sh_clr[3] > 0:
                    spad = int(math.ceil(sh_blur * 1.4)) + 4
                    smask = Image.new("L", (patch.width + spad * 2, patch.height + spad * 2), 0)
                    smask.paste(patch.getchannel("A"), (spad, spad))
                    if abs(rot_deg) > 0.2:
                        smask = smask.rotate(-rot_deg, resample=Image.Resampling.BICUBIC, expand=True)
                    smask = smask.filter(ImageFilter.GaussianBlur(radius=max(1.0, sh_blur * 0.45)))
                    s_alpha = smask.point(lambda a: int(a * (sh_clr[3] / 255.0)))
                    s_img = Image.new("RGBA", smask.size, (sh_clr[0], sh_clr[1], sh_clr[2], 255))
                    s_img.putalpha(s_alpha)
                    if abs(rot_deg) > 0.2:
                        cx_s, cy_s = x + w * 0.5 + sh_dx, y + h * 0.5 + sh_dy
                        canvas.alpha_composite(s_img, (int(round(cx_s - s_img.width * 0.5)), int(round(cy_s - s_img.height * 0.5))))
                    else:
                        canvas.alpha_composite(s_img, (int(round(x - pad - spad + sh_dx)), int(round(y - pad - spad + sh_dy))))

            if abs(rot_deg) > 0.2:
                patch = patch.rotate(-rot_deg, resample=Image.Resampling.BICUBIC, expand=True)
                cx_t, cy_t = x + w * 0.5, y + h * 0.5
                canvas.alpha_composite(patch, (int(round(cx_t - patch.width * 0.5)), int(round(cy_t - patch.height * 0.5))))
            else:
                canvas.alpha_composite(patch, (int(round(x - pad)), int(round(y - pad))))

        txbody = sp.find(f"{P_NS}txBody")
        if txbody is not None:
            draw_txbody(canvas, txbody, x, y, w, h, theme_map, rot_deg=rot_deg)

    def render_pic(canvas, pic, sx, sy, zf, rels, slide_part_dir, tx_off=(0.0, 0.0, 1.0, 1.0)):
        sp_pr = pic.find(f"{P_NS}spPr")
        blip_fill = pic.find(f"{P_NS}blipFill")
        if sp_pr is None or blip_fill is None:
            return
        xfrm = sp_pr.find(f"{A_NS}xfrm")
        blip = blip_fill.find(f"{A_NS}blip")
        if xfrm is None or blip is None:
            return
        rid = blip.attrib.get(f"{R_NS}embed")
        if not rid or rid not in rels:
            return
        target = posixpath.normpath(posixpath.join(slide_part_dir, rels[rid]))
        if target not in zf.namelist():
            return
        off = xfrm.find(f"{A_NS}off")
        ext = xfrm.find(f"{A_NS}ext")
        if off is None or ext is None:
            return
        ox, oy, gsx, gsy = tx_off
        x = ox + (float(off.attrib.get("x", 0)) / 9525.0) * sx * gsx
        y = oy + (float(off.attrib.get("y", 0)) / 9525.0) * sy * gsy
        w = max(2, int(round((float(ext.attrib.get("cx", 0)) / 9525.0) * sx * gsx)))
        h = max(2, int(round((float(ext.attrib.get("cy", 0)) / 9525.0) * sy * gsy)))
        rot_deg = int(xfrm.attrib.get("rot", "0")) / 60000.0
        try:
            im = Image.open(io.BytesIO(zf.read(target))).convert("RGBA")
        except Exception:
            return
        src_rect = blip_fill.find(f"{A_NS}srcRect")
        if src_rect is not None:
            l_c = max(0.0, int(src_rect.attrib.get("l", "0")) / 100000.0)
            t_c = max(0.0, int(src_rect.attrib.get("t", "0")) / 100000.0)
            r_c = max(0.0, int(src_rect.attrib.get("r", "0")) / 100000.0)
            b_c = max(0.0, int(src_rect.attrib.get("b", "0")) / 100000.0)
            cx0, cy0 = int(im.width * l_c), int(im.height * t_c)
            cx1, cy1 = max(cx0 + 1, int(im.width * (1.0 - r_c))), max(cy0 + 1, int(im.height * (1.0 - b_c)))
            im = im.crop((cx0, cy0, cx1, cy1))
        im = im.resize((w, h), Image.Resampling.LANCZOS)

        # Optional clip geometry (ellipse / roundRect / custGeom)
        prst_el = sp_pr.find(f"{A_NS}prstGeom")
        cust_el = sp_pr.find(f"{A_NS}custGeom")
        prst = prst_el.attrib.get("prst", "rect") if prst_el is not None else ("custGeom" if cust_el is not None else "rect")
        if prst in ("ellipse", "roundRect", "custGeom"):
            mask = Image.new("L", (w, h), 0)
            md = ImageDraw.Draw(mask)
            if prst == "ellipse":
                md.ellipse([0, 0, w, h], fill=255)
            elif prst == "roundRect":
                md.rounded_rectangle([0, 0, w, h], radius=max(4, int(min(w, h) * 0.12)), fill=255)
            elif cust_el is not None:
                for pts, _ in extract_cust_geom_paths(cust_el, w, h):
                    if len(pts) >= 3:
                        md.polygon(pts, fill=255)
            im_a = ImageChops.multiply(im.getchannel("A"), mask)
            im.putalpha(im_a)

        if abs(rot_deg) > 0.2:
            im = im.rotate(-rot_deg, resample=Image.Resampling.BICUBIC, expand=True)
            canvas.alpha_composite(im, (int(round(x + w * 0.5 - im.width * 0.5)), int(round(y + h * 0.5 - im.height * 0.5))))
        else:
            canvas.alpha_composite(im, (int(round(x)), int(round(y))))

    def render_graphic_frame(canvas, gf, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off=(0.0, 0.0, 1.0, 1.0)):
        xfrm = gf.find(f"{P_NS}xfrm")
        if xfrm is None:
            return
        off = xfrm.find(f"{A_NS}off")
        ext = xfrm.find(f"{A_NS}ext")
        if off is None or ext is None:
            return
        ox, oy, gsx, gsy = tx_off
        bx = ox + (float(off.attrib.get("x", 0)) / 9525.0) * sx * gsx
        by = oy + (float(off.attrib.get("y", 0)) / 9525.0) * sy * gsy
        bw = max(4.0, (float(ext.attrib.get("cx", 0)) / 9525.0) * sx * gsx)
        bh = max(4.0, (float(ext.attrib.get("cy", 0)) / 9525.0) * sy * gsy)

        tbl = gf.find(f".//{A_NS}tbl")
        if tbl is not None:
            col_ws = [(float(gc.attrib.get("w", 0)) / 9525.0) * sx * gsx for gc in tbl.findall(f"{A_NS}tblGrid/{A_NS}gridCol")]
            if not col_ws:
                return
            tot_cw = sum(col_ws) or 1.0
            if abs(tot_cw - bw) > 4:
                col_ws = [c * bw / tot_cw for c in col_ws]
            rows = tbl.findall(f"{A_NS}tr")
            row_hs = [(float(r.attrib.get("h", 0)) / 9525.0) * sy * gsy for r in rows]
            if not row_hs:
                return
            draw = ImageDraw.Draw(canvas)
            cy = by
            for ri_idx, r_el in enumerate(rows):
                rh = max(14.0, row_hs[ri_idx])
                cx = bx
                for ci_idx, tc in enumerate(r_el.findall(f"{A_NS}tc")):
                    cw = col_ws[ci_idx] if ci_idx < len(col_ws) else 80.0
                    span = int(tc.attrib.get("gridSpan", "1"))
                    if span > 1:
                        cw = sum(col_ws[ci_idx : ci_idx + span])
                    if tc.attrib.get("hMerge") == "1" or tc.attrib.get("vMerge") == "1":
                        cx += col_ws[ci_idx] if ci_idx < len(col_ws) else 0
                        continue
                    tc_pr = tc.find(f"{A_NS}tcPr")
                    fill_c = None
                    if tc_pr is not None and tc_pr.find(f"{A_NS}noFill") is None:
                        fill_c = resolve_clr(tc_pr.find(f"{A_NS}solidFill"), theme_map)
                    if fill_c and fill_c[3] > 0:
                        if fill_c[3] < 255:
                            ov_t = Image.new("RGBA", (max(1, int(round(cw))), max(1, int(round(rh)))), fill_c)
                            canvas.alpha_composite(ov_t, (int(round(cx)), int(round(cy))))
                        else:
                            draw.rectangle([cx, cy, cx + cw, cy + rh], fill=fill_c)
                    # Honor per-edge cell borders (respecting <a:noFill/> so borderless transparent tables stay clean)
                    has_explicit_edges = tc_pr is not None and any(
                        tc_pr.find(f"{A_NS}{tag}") is not None for tag in ("lnL", "lnR", "lnT", "lnB")
                    )
                    if has_explicit_edges:
                        edge_segs = [
                            ("lnL", [(cx, cy), (cx, cy + rh)]),
                            ("lnR", [(cx + cw, cy), (cx + cw, cy + rh)]),
                            ("lnT", [(cx, cy), (cx + cw, cy)]),
                            ("lnB", [(cx, cy + rh), (cx + cw, cy + rh)]),
                        ]
                        for etag, seg in edge_segs:
                            el_b = tc_pr.find(f"{A_NS}{etag}")
                            if el_b is not None and el_b.find(f"{A_NS}noFill") is None:
                                bc = resolve_clr(el_b.find(f"{A_NS}solidFill"), theme_map)
                                if bc:
                                    bw_e = max(1, int(round(int(el_b.attrib.get("w", "12700")) / 9525.0)))
                                    draw.line(seg, fill=bc, width=bw_e)
                    else:
                        draw.rectangle([cx, cy, cx + cw, cy + rh], outline=(226, 232, 240, 255), width=1)
                    draw_txbody(canvas, tc.find(f"{A_NS}txBody"), cx, cy, cw, rh, theme_map)
                    cx += col_ws[ci_idx] if ci_idx < len(col_ws) else cw
                cy += rh
            return

        chart_el = gf.find(f".//{C_NS}chart")
        if chart_el is not None:
            rid = chart_el.attrib.get(f"{R_NS}id")
            if rid and rid in rels:
                cpart = posixpath.normpath(posixpath.join(slide_part_dir, rels[rid]))
                render_chart_to_canvas(canvas, zf, cpart, bx, by, bw, bh, theme_map)

    def walk_tree(canvas, tree_el, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off=(0.0, 0.0, 1.0, 1.0)):
        if tree_el is None:
            return
        for child in list(tree_el):
            tag = child.tag.split("}")[-1]
            if tag in ("sp", "cxnSp"):
                render_shape(canvas, child, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off)
            elif tag == "pic":
                render_pic(canvas, child, sx, sy, zf, rels, slide_part_dir, tx_off)
            elif tag == "graphicFrame":
                render_graphic_frame(canvas, child, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off)
            elif tag == "grpSp":
                gxfrm = child.find(f"{P_NS}grpSpPr/{A_NS}xfrm")
                sub_off = tx_off
                if gxfrm is not None:
                    goff = gxfrm.find(f"{A_NS}off")
                    gext = gxfrm.find(f"{A_NS}ext")
                    choff = gxfrm.find(f"{A_NS}chOff")
                    chext = gxfrm.find(f"{A_NS}chExt")
                    if all(v is not None for v in (goff, gext, choff, chext)):
                        ox, oy, gsx, gsy = tx_off
                        gx = float(goff.attrib.get("x", 0)) / 9525.0
                        gy = float(goff.attrib.get("y", 0)) / 9525.0
                        gw = max(1.0, float(gext.attrib.get("cx", 1)) / 9525.0)
                        gh = max(1.0, float(gext.attrib.get("cy", 1)) / 9525.0)
                        chx = float(choff.attrib.get("x", 0)) / 9525.0
                        chy = float(choff.attrib.get("y", 0)) / 9525.0
                        chw = max(1.0, float(chext.attrib.get("cx", 1)) / 9525.0)
                        chh = max(1.0, float(chext.attrib.get("cy", 1)) / 9525.0)
                        nsx = gsx * (gw / chw)
                        nsy = gsy * (gh / chh)
                        nox = ox + (gx * sx * gsx) - (chx * sx * nsx)
                        noy = oy + (gy * sy * gsy) - (chy * sy * nsy)
                        sub_off = (nox, noy, nsx, nsy)
                walk_tree(canvas, child, sx, sy, theme_map, zf, rels, slide_part_dir, sub_off)

    png_files = []
    with zipfile.ZipFile(pptx_path, "r") as zf:
        # 1) Theme color scheme
        theme_map = {
            "dk1": (15, 23, 42), "lt1": (255, 255, 255), "dk2": (51, 65, 85), "lt2": (241, 245, 249),
            "accent1": (225, 29, 72), "accent2": (37, 99, 235), "accent3": (245, 158, 11),
            "accent4": (16, 185, 129), "accent5": (99, 102, 241), "accent6": (100, 116, 139),
        }
        theme_files = [n for n in zf.namelist() if re.match(r"^ppt/theme/theme\d+\.xml$", n)]
        if theme_files:
            try:
                troot = ET.fromstring(zf.read(sorted(theme_files)[0]))
                cs = troot.find(f".//{A_NS}clrScheme")
                if cs is not None:
                    for ch in list(cs):
                        k = ch.tag.split("}")[-1]
                        c = resolve_clr(ch, theme_map)
                        if c:
                            theme_map[k] = c[:3]
            except Exception:
                pass

        # 2) Slide dimensions & ordered slides from presentation.xml
        slide_w_px, slide_h_px = 1280.0, 720.0
        slide_parts = []
        if "ppt/presentation.xml" in zf.namelist():
            proot = ET.fromstring(zf.read("ppt/presentation.xml"))
            sz_el = proot.find(f"{P_NS}sldSz")
            if sz_el is not None:
                slide_w_px = max(100.0, float(sz_el.attrib.get("cx", "12192000")) / 9525.0)
                slide_h_px = max(100.0, float(sz_el.attrib.get("cy", "6858000")) / 9525.0)
            prels = {}
            if "ppt/_rels/presentation.xml.rels" in zf.namelist():
                for rel in ET.fromstring(zf.read("ppt/_rels/presentation.xml.rels")):
                    prels[rel.attrib.get("Id", "")] = rel.attrib.get("Target", "")
            for sld_id in proot.findall(f".//{P_NS}sldIdLst/{P_NS}sldId"):
                rid = sld_id.attrib.get(f"{R_NS}id", "")
                if rid in prels:
                    sp = posixpath.normpath(posixpath.join("ppt", prels[rid]))
                    if sp in zf.namelist():
                        slide_parts.append(sp)
        if not slide_parts:
            slide_parts = sorted(
                [n for n in zf.namelist() if re.match(r"^ppt/slides/slide\d+\.xml$", n)],
                key=lambda s: int(re.findall(r"\d+", s)[-1]),
            )

        sx, sy = out_w / slide_w_px, out_h / slide_h_px
        stem = os.path.splitext(os.path.basename(pptx_path))[0]
        for idx, sp_path in enumerate(slide_parts, 1):
            sroot = ET.fromstring(zf.read(sp_path))
            rels_path = posixpath.join(posixpath.dirname(sp_path), "_rels", os.path.basename(sp_path) + ".rels")
            rels = {}
            if rels_path in zf.namelist():
                for rel in ET.fromstring(zf.read(rels_path)):
                    rels[rel.attrib.get("Id", "")] = rel.attrib.get("Target", "")

            canvas = Image.new("RGBA", (out_w, out_h), (255, 255, 255, 255))
            # Slide background
            bg_pr = sroot.find(f"{P_NS}cSld/{P_NS}bg/{P_NS}bgPr")
            if bg_pr is not None:
                gs = bg_pr.find(f"{A_NS}gradFill")
                sf = bg_pr.find(f"{A_NS}solidFill")
                bf = bg_pr.find(f"{A_NS}blipFill")
                if gs is not None:
                    canvas = make_gradient_img(out_w, out_h, gs, theme_map)
                elif sf is not None:
                    bgc = resolve_clr(sf, theme_map)
                    if bgc:
                        canvas = Image.new("RGBA", (out_w, out_h), (bgc[0], bgc[1], bgc[2], 255))
                elif bf is not None:
                    bl = bf.find(f"{A_NS}blip")
                    if bl is not None:
                        rid = bl.attrib.get(f"{R_NS}embed")
                        if rid in rels:
                            tp = posixpath.normpath(posixpath.join(posixpath.dirname(sp_path), rels[rid]))
                            if tp in zf.namelist():
                                try:
                                    canvas = Image.open(io.BytesIO(zf.read(tp))).convert("RGBA").resize((out_w, out_h), Image.Resampling.LANCZOS)
                                except Exception:
                                    pass

            walk_tree(canvas, sroot.find(f"{P_NS}cSld/{P_NS}spTree"), sx, sy, theme_map, zf, rels, posixpath.dirname(sp_path))
            out_png = os.path.join(out_dir, f"{stem}-{idx}.png")
            canvas.convert("RGB").save(out_png, format="PNG")
            png_files.append(out_png)

    return {"renderer": "ooxml-preview", "slideCount": len(png_files), "pngFiles": png_files}


COMMANDS = {
    "render-pdf-page": cmd_render_pdf_page,
    "pdf-probe": cmd_pdf_probe,
    "pdf-extract-master": cmd_pdf_extract_master,
    "inspect-ref": cmd_inspect_ref,
    "render-grids": cmd_render_grids,
    "ref-diversity": cmd_ref_diversity,
    "render-ooxml-preview": cmd_render_ooxml_preview,
    "diff": cmd_diff,
    "contact-sheet": cmd_contact_sheet,
    "multi-compare": cmd_multi_compare,
    "build-pdf": cmd_build_pdf,
}


def main():
    cmd, cfg = load_cfg()
    fn = COMMANDS.get(cmd)
    if not fn:
        raise SystemExit(f"Unknown vision_kernel subcommand: {cmd}")
    res = fn(cfg)
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
