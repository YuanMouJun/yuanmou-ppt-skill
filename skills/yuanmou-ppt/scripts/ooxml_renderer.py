#!/usr/bin/env python3
# Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
# Standalone Zero-LibreOffice Native OOXML Preview Renderer (`ooxml-preview`, v0.9.0)
# Features:
#   - 3-layer slideMaster -> slideLayout -> slide inheritance (strictly filtering <p:ph> ghost prompts)
#   - Pure-Python 3x supersampled EMF vector renderer (with even-odd/winding hole cutting for CJK vector logos)
#   - Cached real installed font matcher (<a:ea>/<a:latin> + <a:normAutofit> + vert="eaVert" vertical text)
#   - Multi-run rich text (mixed color/bold/size/12.4deg italic), <a:outerShdw> Gaussian drop shadows
#   - Transparent & filled commercial charts (clustered/stacked/100% bar, horizontal bar, line, bar+line combo, pie/doughnut, legend)
#   - Transparent & bordered <a:tbl> tables, framed/shadowed/translucent <p:pic> & <mc:AlternateContent>/<p:oleObj> snapshots

import io
import json
import math
import os
import posixpath
import re
import struct
import tempfile
import zipfile
import xml.etree.ElementTree as ET


# ============================================================================
# 1. Pure-Python 3x Supersampled EMF Vector Renderer (<=170 lines, 0 external deps)
# ============================================================================
def _eval_cubic_bezier(p0, p1, p2, p3, steps=8):
    out = []
    for i in range(1, steps + 1):
        t = i / float(steps)
        mt = 1.0 - t
        out.append((
            mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0],
            mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1],
        ))
    return out


def _poly_signed_area(pts):
    if len(pts) < 3:
        return 0.0
    s = 0.0
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        s += x0 * y1 - x1 * y0
    return 0.5 * s


def _colorref_to_rgba(cref, alpha=255):
    return (cref & 0xFF, (cref >> 8) & 0xFF, (cref >> 16) & 0xFF, alpha)


def render_emf_bytes(emf_bytes, out_w, out_h):
    """Render a classic GDI Enhanced Metafile (.emf) to a crisp RGBA PIL Image."""
    from PIL import Image, ImageChops, ImageDraw

    if not emf_bytes or len(emf_bytes) < 88:
        return None
    rtype0, rsize0 = struct.unpack_from("<II", emf_bytes, 0)
    if rtype0 != 1 or rsize0 < 88:
        return None
    bx0, by0, bx1, by1 = struct.unpack_from("<iiii", emf_bytes, 8)
    bw = max(1.0, float(bx1 - bx0))
    bh = max(1.0, float(by1 - by0))

    ss = 3 if max(out_w, out_h) <= 480 else 2
    cw = max(4, int(round(out_w * ss)))
    ch = max(4, int(round(out_h * ss)))
    canvas = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)

    # GDI coordinate state
    win_org = [0.0, 0.0]
    win_ext = [1.0, 1.0]
    vp_org = [0.0, 0.0]
    vp_ext = [1.0, 1.0]
    use_win_vp = False
    xform = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]  # (eM11, eM12, eM21, eM22, eDx, eDy)
    poly_fill_mode = 1  # 1=ALTERNATE (even-odd), 2=WINDING

    # GDI object table & stock objects
    STOCK = {
        0x80000000: ("brush", (255, 255, 255, 255)),  # WHITE_BRUSH
        0x80000001: ("brush", (192, 192, 192, 255)),  # LTGRAY_BRUSH
        0x80000002: ("brush", (128, 128, 128, 255)),  # GRAY_BRUSH
        0x80000003: ("brush", (64, 64, 64, 255)),     # DKGRAY_BRUSH
        0x80000004: ("brush", (0, 0, 0, 255)),        # BLACK_BRUSH
        0x80000005: ("brush", None),                  # NULL_BRUSH
        0x80000006: ("pen", ((255, 255, 255, 255), 1)),
        0x80000007: ("pen", ((0, 0, 0, 255), 1)),
        0x80000008: ("pen", (None, 0)),               # NULL_PEN
    }
    objs = {}
    cur_brush = (0, 0, 0, 255)
    cur_pen = (None, 0)

    def map_pt(lx, ly):
        # Apply WorldTransform -> Window/Viewport -> Header Bounds -> Supersampled Canvas
        wx = lx * xform[0] + ly * xform[2] + xform[4]
        wy = lx * xform[1] + ly * xform[3] + xform[5]
        if use_win_vp:
            dx = (wx - win_org[0]) * (vp_ext[0] / win_ext[0]) + vp_org[0]
            dy = (wy - win_org[1]) * (vp_ext[1] / win_ext[1]) + vp_org[1]
        else:
            dx, dy = wx, wy
        px = ((dx - bx0) / bw) * (cw - 1)
        py = ((dy - by0) / bh) * (ch - 1)
        return (px, py)

    def paint_subpaths(subpaths, fill_clr=None, stroke_spec=None):
        valid = [sp for sp in subpaths if len(sp) >= 2]
        if not valid:
            return
        if fill_clr:
            closed_polys = [sp for sp in valid if len(sp) >= 3]
            if len(closed_polys) == 1:
                draw.polygon(closed_polys[0], fill=fill_clr)
            elif len(closed_polys) > 1:
                # Even-odd XOR (or opposite-winding hole cutting) preserves hollow glyph counters (小/红/书/灵/犀)
                areas = [_poly_signed_area(p) for p in closed_polys]
                has_opposite_winding = (any(a > 0 for a in areas) and any(a < 0 for a in areas))
                acc = Image.new("L", (cw, ch), 0)
                if poly_fill_mode == 1 or has_opposite_winding:
                    for p in closed_polys:
                        m = Image.new("L", (cw, ch), 0)
                        ImageDraw.Draw(m).polygon(p, fill=255)
                        acc = ImageChops.difference(acc, m)
                else:
                    ad = ImageDraw.Draw(acc)
                    for p in closed_polys:
                        ad.polygon(p, fill=255)
                layer = Image.new("RGBA", (cw, ch), fill_clr)
                layer.putalpha(acc)
                canvas.alpha_composite(layer)
        if stroke_spec and stroke_spec[0]:
            s_clr, s_w = stroke_spec
            sw_px = max(1, int(round(max(1.0, s_w) * ss)))
            for sp in valid:
                for a, b in zip(sp, sp[1:]):
                    draw.line([a, b], fill=s_clr, width=sw_px)

    in_path = False
    path_subs = []
    cur_sub = []
    cur_pt = (0.0, 0.0)
    drew_anything = False

    def read_pts16(buf, off, cnt):
        return [struct.unpack_from("<hh", buf, off + i * 4) for i in range(cnt)]

    def read_pts32(buf, off, cnt):
        return [struct.unpack_from("<ii", buf, off + i * 8) for i in range(cnt)]

    pos = 0
    end_len = len(emf_bytes)
    while pos + 8 <= end_len:
        rtype, rsize = struct.unpack_from("<II", emf_bytes, pos)
        if rsize < 8 or pos + rsize > end_len:
            break
        pay = pos + 8
        if rtype == 14:  # EMR_EOF
            break
        elif rtype == 9 and rsize >= 16:  # SETWINDOWEXTEX
            ex, ey = struct.unpack_from("<ii", emf_bytes, pay)
            if ex != 0 and ey != 0:
                win_ext = [float(ex), float(ey)]
                use_win_vp = True
        elif rtype == 10 and rsize >= 16:  # SETWINDOWORGEX
            ox, oy = struct.unpack_from("<ii", emf_bytes, pay)
            win_org = [float(ox), float(oy)]
        elif rtype == 11 and rsize >= 16:  # SETVIEWPORTEXTEX
            ex, ey = struct.unpack_from("<ii", emf_bytes, pay)
            if ex != 0 and ey != 0:
                vp_ext = [float(ex), float(ey)]
                use_win_vp = True
        elif rtype == 12 and rsize >= 16:  # SETVIEWPORTORGEX
            ox, oy = struct.unpack_from("<ii", emf_bytes, pay)
            vp_org = [float(ox), float(oy)]
        elif rtype == 19 and rsize >= 12:  # SETPOLYFILLMODE
            poly_fill_mode = struct.unpack_from("<I", emf_bytes, pay)[0]
        elif rtype == 35 and rsize >= 32:  # SETWORLDTRANSFORM
            xform = list(struct.unpack_from("<ffffff", emf_bytes, pay))
        elif rtype == 36 and rsize >= 36:  # MODIFYWORLDTRANSFORM
            xf = struct.unpack_from("<ffffff", emf_bytes, pay)
            mode = struct.unpack_from("<I", emf_bytes, pay + 24)[0]
            if mode == 1:  # MWT_IDENTITY
                xform = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
            elif mode == 2:  # MWT_LEFTMULTIPLY: xf * xform
                a, b, c, d, e, f = xf
                A, B, C, D, E, F = xform
                xform = [a*A + b*C, a*B + b*D, c*A + d*C, c*B + d*D, e*A + f*C + E, e*B + f*D + F]
            elif mode == 3:  # MWT_RIGHTMULTIPLY: xform * xf
                a, b, c, d, e, f = xform
                A, B, C, D, E, F = xf
                xform = [a*A + b*C, a*B + b*D, c*A + d*C, c*B + d*D, e*A + f*C + E, e*B + f*D + F]
        elif rtype == 39 and rsize >= 24:  # CREATEBRUSHINDIRECT
            ih, lb_style, lb_clr = struct.unpack_from("<III", emf_bytes, pay)
            objs[ih] = ("brush", None if lb_style == 1 else _colorref_to_rgba(lb_clr))
        elif rtype == 38 and rsize >= 28:  # CREATEPEN
            ih, p_style, p_w, _, p_clr = struct.unpack_from("<IIiii", emf_bytes, pay)
            objs[ih] = ("pen", (None, 0) if (p_style & 0xF) == 5 else (_colorref_to_rgba(p_clr), max(1, p_w)))
        elif rtype == 95 and rsize >= 52:  # EXTCREATEPEN
            ih = struct.unpack_from("<I", emf_bytes, pay)[0]
            p_style, p_w, lb_style, lb_clr = struct.unpack_from("<IIII", emf_bytes, pay + 20)
            objs[ih] = ("pen", (None, 0) if (p_style & 0xF) == 5 or lb_style == 1 else (_colorref_to_rgba(lb_clr), max(1, p_w)))
        elif rtype == 37 and rsize >= 12:  # SELECTOBJECT
            ih = struct.unpack_from("<I", emf_bytes, pay)[0]
            ent = STOCK.get(ih) or objs.get(ih)
            if ent:
                if ent[0] == "brush":
                    cur_brush = ent[1]
                elif ent[0] == "pen":
                    cur_pen = ent[1]
        elif rtype == 40 and rsize >= 12:  # DELETEOBJECT
            ih = struct.unpack_from("<I", emf_bytes, pay)[0]
            objs.pop(ih, None)
        elif rtype == 59:  # BEGINPATH
            in_path = True
            path_subs = []
            cur_sub = []
        elif rtype == 60:  # ENDPATH
            if len(cur_sub) >= 2:
                path_subs.append(cur_sub)
                cur_sub = []
            in_path = False
        elif rtype == 61:  # CLOSEFIGURE
            if len(cur_sub) >= 2:
                if cur_sub[0] != cur_sub[-1]:
                    cur_sub.append(cur_sub[0])
                path_subs.append(cur_sub)
                cur_sub = []
        elif rtype in (62, 63, 64):  # FILLPATH / STROKEANDFILLPATH / STROKEPATH
            if len(cur_sub) >= 2:
                path_subs.append(cur_sub)
                cur_sub = []
            f_c = cur_brush if rtype in (62, 63) else None
            s_c = cur_pen if rtype in (63, 64) else None
            paint_subpaths(path_subs, fill_clr=f_c, stroke_spec=s_c)
            if path_subs:
                drew_anything = True
            path_subs = []
        elif rtype == 27 and rsize >= 16:  # MOVETOEX
            mx, my = struct.unpack_from("<ii", emf_bytes, pay)
            cur_pt = map_pt(mx, my)
            if in_path:
                if len(cur_sub) >= 2:
                    path_subs.append(cur_sub)
                cur_sub = [cur_pt]
        elif rtype == 54 and rsize >= 16:  # LINETO
            lx, ly = struct.unpack_from("<ii", emf_bytes, pay)
            np = map_pt(lx, ly)
            if in_path:
                if not cur_sub:
                    cur_sub = [cur_pt]
                cur_sub.append(np)
            else:
                paint_subpaths([[cur_pt, np]], stroke_spec=cur_pen)
                drew_anything = True
            cur_pt = np
        elif rtype in (5, 88) and rsize >= 28:  # POLYBEZIERTO / POLYBEZIERTO16
            cnt = struct.unpack_from("<I", emf_bytes, pay + 16)[0]
            raw_pts = read_pts32(emf_bytes, pay + 20, cnt) if rtype == 5 else read_pts16(emf_bytes, pay + 20, cnt)
            mpts = [map_pt(x, y) for x, y in raw_pts]
            if in_path and not cur_sub:
                cur_sub = [cur_pt]
            i = 0
            while i + 2 < len(mpts):
                seg = _eval_cubic_bezier(cur_pt, mpts[i], mpts[i + 1], mpts[i + 2], steps=7)
                if in_path:
                    cur_sub.extend(seg)
                else:
                    paint_subpaths([[cur_pt] + seg], stroke_spec=cur_pen)
                    drew_anything = True
                cur_pt = mpts[i + 2]
                i += 3
        elif rtype in (2, 85) and rsize >= 28:  # POLYBEZIER / POLYBEZIER16
            cnt = struct.unpack_from("<I", emf_bytes, pay + 16)[0]
            raw_pts = read_pts32(emf_bytes, pay + 20, cnt) if rtype == 2 else read_pts16(emf_bytes, pay + 20, cnt)
            mpts = [map_pt(x, y) for x, y in raw_pts]
            if mpts:
                cur_pt = mpts[0]
                if in_path:
                    if len(cur_sub) >= 2:
                        path_subs.append(cur_sub)
                    cur_sub = [cur_pt]
                i = 1
                while i + 2 < len(mpts):
                    seg = _eval_cubic_bezier(cur_pt, mpts[i], mpts[i + 1], mpts[i + 2], steps=7)
                    if in_path:
                        cur_sub.extend(seg)
                    else:
                        paint_subpaths([[cur_pt] + seg], stroke_spec=cur_pen)
                        drew_anything = True
                    cur_pt = mpts[i + 2]
                    i += 3
        elif rtype in (6, 89) and rsize >= 28:  # POLYLINETO / POLYLINETO16
            cnt = struct.unpack_from("<I", emf_bytes, pay + 16)[0]
            raw_pts = read_pts32(emf_bytes, pay + 20, cnt) if rtype == 6 else read_pts16(emf_bytes, pay + 20, cnt)
            mpts = [map_pt(x, y) for x, y in raw_pts]
            if mpts:
                if in_path:
                    if not cur_sub:
                        cur_sub = [cur_pt]
                    cur_sub.extend(mpts)
                else:
                    paint_subpaths([[cur_pt] + mpts], stroke_spec=cur_pen)
                    drew_anything = True
                cur_pt = mpts[-1]
        elif rtype in (3, 4, 86, 87) and rsize >= 28:  # POLYGON/16 & POLYLINE/16
            cnt = struct.unpack_from("<I", emf_bytes, pay + 16)[0]
            raw_pts = read_pts32(emf_bytes, pay + 20, cnt) if rtype in (3, 4) else read_pts16(emf_bytes, pay + 20, cnt)
            mpts = [map_pt(x, y) for x, y in raw_pts]
            is_poly = rtype in (3, 86)
            if is_poly and len(mpts) >= 3 and mpts[0] != mpts[-1]:
                mpts.append(mpts[0])
            if in_path:
                if len(cur_sub) >= 2:
                    path_subs.append(cur_sub)
                cur_sub = mpts
            else:
                paint_subpaths([mpts], fill_clr=cur_brush if is_poly else None, stroke_spec=cur_pen)
                drew_anything = True
        elif rtype in (7, 8, 90, 91) and rsize >= 32:  # POLYPOLYLINE/16 & POLYPOLYGON/16
            n_polys, tot_pts = struct.unpack_from("<II", emf_bytes, pay + 16)
            counts_off = pay + 24
            pts_off = counts_off + n_polys * 4
            if pts_off <= pos + rsize:
                p_counts = struct.unpack_from(f"<{n_polys}I", emf_bytes, counts_off)
                is32 = rtype in (7, 8)
                raw_pts = read_pts32(emf_bytes, pts_off, tot_pts) if is32 else read_pts16(emf_bytes, pts_off, tot_pts)
                mpts = [map_pt(x, y) for x, y in raw_pts]
                subs = []
                idx = 0
                is_poly = rtype in (8, 91)
                for c_n in p_counts:
                    seg = mpts[idx : idx + c_n]
                    idx += c_n
                    if is_poly and len(seg) >= 3 and seg[0] != seg[-1]:
                        seg.append(seg[0])
                    if len(seg) >= 2:
                        subs.append(seg)
                if in_path:
                    path_subs.extend(subs)
                else:
                    paint_subpaths(subs, fill_clr=cur_brush if is_poly else None, stroke_spec=cur_pen)
                    drew_anything = True
        elif rtype in (42, 43, 44) and rsize >= 24:  # ELLIPSE / RECTANGLE / ROUNDRECT
            rx0, ry0, rx1, ry1 = struct.unpack_from("<iiii", emf_bytes, pay)
            p0 = map_pt(rx0, ry0)
            p1 = map_pt(rx1, ry1)
            box = [min(p0[0], p1[0]), min(p0[1], p1[1]), max(p0[0], p1[0]), max(p0[1], p1[1])]
            s_clr, s_w = cur_pen
            sw_px = max(1, int(round(max(1.0, s_w) * ss))) if s_clr else 0
            if rtype == 42:
                draw.ellipse(box, fill=cur_brush, outline=s_clr, width=sw_px)
            else:
                draw.rectangle(box, fill=cur_brush, outline=s_clr, width=sw_px)
            drew_anything = True
        elif rtype == 81 and rsize >= 80:  # EMR_STRETCHDIBITS (embedded BMP inside EMF!)
            xd, yd, _, _, _, _, off_bmi, cb_bmi, off_bits, cb_bits, _, _, cx_d, cy_d = struct.unpack_from("<iiiiiiIIIIIIii", emf_bytes, pay + 16)
            if cb_bmi > 0 and cb_bits > 0 and pos + off_bmi + cb_bmi <= end_len and pos + off_bits + cb_bits <= end_len:
                try:
                    bmi = emf_bytes[pos + off_bmi : pos + off_bmi + cb_bmi]
                    bits = emf_bytes[pos + off_bits : pos + off_bits + cb_bits]
                    bmp_hdr = struct.pack("<2sIHHI", b"BM", 14 + cb_bmi + cb_bits, 0, 0, 14 + cb_bmi)
                    bim = Image.open(io.BytesIO(bmp_hdr + bmi + bits)).convert("RGBA")
                    p0 = map_pt(xd, yd)
                    p1 = map_pt(xd + cx_d, yd + cy_d)
                    bw_d = max(1, int(round(abs(p1[0] - p0[0]))))
                    bh_d = max(1, int(round(abs(p1[1] - p0[1]))))
                    canvas.alpha_composite(bim.resize((bw_d, bh_d), Image.Resampling.LANCZOS), (int(round(min(p0[0], p1[0]))), int(round(min(p0[1], p1[1])))))
                    drew_anything = True
                except Exception:
                    pass
        pos += rsize

    if not drew_anything:
        return None
    return canvas.resize((max(1, int(round(out_w))), max(1, int(round(out_h)))), Image.Resampling.LANCZOS)


# ============================================================================
# 2. Fast Cached Installed Font Matcher (<2ms warm startup via mtime cache)
# ============================================================================
_FONT_INDEX_MEM = None


def _norm_font_key(name):
    return re.sub(r"[\s_\-]+", "", str(name or "").lower())


def _has_cjk(text):
    return any(ord(ch) >= 0x2E80 for ch in (text or ""))


def _font_weight_score(fam_name, style_name, fn, is_bold_slot):
    meta = f"{style_name} {fn}".lower()
    score = 0
    if fam_name.startswith("."):
        score -= 25
    if re.search(r"italic|oblique|slant", meta):
        score -= 55
    if is_bold_slot:
        if re.search(r"\bbold\b|w6|w7|msyhbd|zch|chjw|中粗|粗体|粗黑", meta):
            score += 100
        elif re.search(r"semibold|demibold|\bdemi\b|w5", meta):
            score += 85
        elif re.search(r"heavy|black|extrabold|ultrabold|w8|w9|大黑|特粗|重黑", meta):
            score += 65
        else:
            score += 75
    else:
        if re.search(r"extralight|ultralight|hairline|\bthin\b|w0|w1", meta):
            score += 10
        elif re.search(r"\blight\b|msyhl|w2|细体|纤细", meta):
            score += 35
        elif re.search(r"regular|normal|book|roman|w3|w4|常规", meta):
            score += 100
        elif re.search(r"medium|w5", meta):
            score += 85
        else:
            score += 90
    return score


def _font_supports_cjk(font_obj):
    try:
        m1 = bytes(font_obj.getmask("中"))
        m2 = bytes(font_obj.getmask("永"))
        return bool(m1) and bool(m2) and m1 != m2
    except Exception:
        return False


def _build_or_load_font_index():
    global _FONT_INDEX_MEM
    if _FONT_INDEX_MEM is not None:
        return _FONT_INDEX_MEM

    from PIL import ImageFont

    scan_dirs = [
        os.path.expanduser("~/Library/Fonts"),
        "/Library/Fonts",
        "/System/Library/Fonts",
        "/System/Library/Fonts/Supplemental",
        r"C:\Windows\Fonts",
        "/usr/share/fonts/opentype/noto",
        "/usr/share/fonts/truetype/noto",
        "/usr/share/fonts/truetype/wqy",
        "/usr/share/fonts/truetype/dejavu",
    ]
    existing = [d for d in scan_dirs if os.path.isdir(d)]
    sig = {d: int(os.path.getmtime(d)) for d in existing}
    cache_path = os.path.join(tempfile.gettempdir(), "ym_font_index_v3.json")

    try:
        if os.path.exists(cache_path):
            cached = json.load(open(cache_path, "r", encoding="utf-8"))
            if cached.get("sig") == sig and isinstance(cached.get("index"), dict):
                _FONT_INDEX_MEM = cached["index"]
                return _FONT_INDEX_MEM
    except Exception:
        pass

    index = {}
    BOLD_RE = re.compile(r"bold|heavy|black|semibold|demi|w[6-9]|db1|-eb\b|eb-gb|thjw|msyhbd|zch|chjw|dhjw|cuhei|dahei|zhongcu|粗|中粗|特粗|特黑|大黑|粗黑|重黑", re.I)
    SKIP_PREFIX = ("notosans", "notoserif", "nisc", "webdings", "wingdings", "apple color emoji", "lastresort")

    def register(fam_name, style_name, fn, fp, ttc_idx, has_cjk):
        if not fam_name:
            return
        k = _norm_font_key(fam_name)
        is_b = bool(BOLD_RE.search(f"{style_name} {fn}"))
        slot = "bold" if is_b else "reg"
        sc = _font_weight_score(fam_name, style_name, fn, is_b)
        ent = index.setdefault(k, {})
        prev = ent.get(slot)
        if prev is None or sc > prev[2]:
            ent[slot] = [fp, ttc_idx, sc, bool(has_cjk)]

    for d in existing:
        try:
            fns = sorted(os.listdir(d))
        except Exception:
            continue
        for fn in fns:
            low = fn.lower()
            if not low.endswith((".ttf", ".otf", ".ttc")):
                continue
            if low.startswith(SKIP_PREFIX) and not any(x in low for x in ("cjk", "sc", "tc", "jp", "kr", "hans")):
                continue
            fp = os.path.join(d, fn)
            if not os.path.isfile(fp):
                continue
            max_idx = 6 if low.endswith(".ttc") else 1
            for idx in range(max_idx):
                try:
                    f = ImageFont.truetype(fp, 20, index=idx) if low.endswith(".ttc") else ImageFont.truetype(fp, 20)
                    fam, sty = f.getname()
                    cjk_ok = _font_supports_cjk(f)
                    t_idx = idx if low.endswith(".ttc") else None
                    register(fam, sty, fn, fp, t_idx, cjk_ok)
                    stem = re.sub(r"[\s_\-]*(副本|copy)$", "", os.path.splitext(fn)[0], flags=re.I)
                    register(stem, sty, fn, fp, t_idx, cjk_ok)
                except Exception:
                    break

    try:
        with open(cache_path, "w", encoding="utf-8") as cf:
            json.dump({"sig": sig, "index": index}, cf, ensure_ascii=False)
    except Exception:
        pass
    _FONT_INDEX_MEM = index
    return index


FONT_ALIASES = {
    "方正兰亭中粗黑gbk": ["fzltzchk", "fzlantingheisdb1gb", "fzlantingheidb1gbk", "fzltzch", "fzltzchjw", "hiraginosansgb"],
    "fzlantingheisebgb": ["fzlantingheisdb1gb", "fzltzchk", "fzlantingheidb1gbk", "hiraginosansgb"],
    "fzlantingheisdb1gb": ["fzlantingheisdb1gb", "fzltzchk", "fzlantingheidb1gbk", "hiraginosansgb"],
    "方正兰亭黑gbk": ["fzlthk", "fzlthjw", "hiraginosansgb"],
    "pingfangsc": ["pingfangsc", "wpingfangsc", "hiraginosansgb", "microsoftyahei"],
    "pingfang": ["pingfangsc", "wpingfangsc", "hiraginosansgb", "microsoftyahei"],
    "微软雅黑": ["microsoftyahei", "msyh", "hiraginosansgb"],
    "microsoftyahei": ["microsoftyahei", "msyh", "hiraginosansgb"],
    "思源黑体": ["sourcehansanscn", "notosanscjksc", "hiraginosansgb"],
    "黑体": ["simhei", "stheiti", "hiraginosansgb"],
    "宋体": ["songtisc", "simsun", "stsong"],
    "calibri": ["calibri", "arial", "helveticaneue", "dejavusans"],
    "arial": ["arial", "helveticaneue", "dejavusans"],
    "dinalternate": ["dinalternate", "arial"],
}


# ============================================================================
# 3. Main OOXML Slide Renderer (`render_ooxml_preview`)
# ============================================================================
def render_ooxml_preview(cfg):
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

    pptx_path = cfg["pptxPath"]
    out_dir = cfg["outDir"]
    out_w = int(cfg.get("width", 1280))
    out_h = int(cfg.get("height", 720))
    pixel_audit_enabled = bool(cfg.get("pixelAudit", False))
    os.makedirs(out_dir, exist_ok=True)
    audit_state = {"enabled": pixel_audit_enabled, "active": False, "slide": 0, "issues": []}

    def _srgb_rel_lum(r, g, b):
        def _lin(c):
            x = c / 255.0
            return x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4
        return 0.2126 * _lin(r) + 0.7152 * _lin(g) + 0.0722 * _lin(b)

    def _wcag_cr(lum1, lum2):
        hi = lum1 if lum1 >= lum2 else lum2
        lo = lum2 if lum1 >= lum2 else lum1
        return (hi + 0.05) / (lo + 0.05)

    def _audit_line_background_pixels(canvas_img, x0, y0, x1, y1, fg_rgb):
        cw_i, ch_i = canvas_img.size
        ix0 = max(0, min(cw_i - 1, int(round(x0 + 2))))
        iy0 = max(0, min(ch_i - 1, int(round(y0 + 2))))
        ix1 = max(ix0, min(cw_i, int(round(x1 - 2))))
        iy1 = max(iy0, min(ch_i, int(round(y1 - 2))))
        pw = ix1 - ix0
        ph = iy1 - iy0
        if pw < 14 or ph < 6:
            return None
        crop_rgb = canvas_img.crop((ix0, iy0, ix1, iy1)).convert("RGB")
        raw = crop_rgb.tobytes()
        fg_lum = _srgb_rel_lum(fg_rgb[0], fg_rgb[1], fg_rgb[2])
        # Strided 2px sampling for both WCAG contrast & 2px high-frequency step density (smooth gradients have delta <= 2)
        step = 2 if (pw >= 16 and ph >= 8) else 1
        crs = []
        lumas = []
        hf_hits = 0
        hf_total = 0
        for yy in range(0, ph, step):
            row_off = yy * pw * 3
            prev_l = None
            for xx in range(0, pw, step):
                o = row_off + xx * 3
                r, g, b = raw[o], raw[o + 1], raw[o + 2]
                l_val = 0.299 * r + 0.587 * g + 0.114 * b
                lumas.append(l_val)
                crs.append(_wcag_cr(fg_lum, _srgb_rel_lum(r, g, b)))
                if prev_l is not None:
                    hf_total += 1
                    if abs(l_val - prev_l) >= 22.0:
                        hf_hits += 1
                prev_l = l_val
                if yy + step < ph:
                    o_dn = (yy + step) * pw * 3 + xx * 3
                    l_dn = 0.299 * raw[o_dn] + 0.587 * raw[o_dn + 1] + 0.114 * raw[o_dn + 2]
                    hf_total += 1
                    if abs(l_dn - l_val) >= 22.0:
                        hf_hits += 1
        if len(crs) < 8:
            return None
        crs.sort()
        lumas.sort()
        n = len(crs)
        median_cr = crs[n // 2]
        p15_cr = crs[max(0, int(n * 0.15))]
        luma_span = lumas[min(n - 1, int(n * 0.90))] - lumas[max(0, int(n * 0.10))]
        hf_ratio = (hf_hits / hf_total) if hf_total > 0 else 0.0
        return {
            "median_cr": median_cr,
            "p15_cr": p15_cr,
            "luma_span": luma_span,
            "hf_ratio": hf_ratio,
        }

    NS = {
        "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
        "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
        "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
        "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
    }
    A_NS = "{" + NS["a"] + "}"
    P_NS = "{" + NS["p"] + "}"
    R_NS = "{" + NS["r"] + "}"
    C_NS = "{" + NS["c"] + "}"
    MC_NS = "{" + NS["mc"] + "}"

    FONT_CANDIDATES_REG = [
        ("/System/Library/Fonts/Hiragino Sans GB.ttc", 0),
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
        ("/System/Library/Fonts/Hiragino Sans GB.ttc", 2),
        ("/System/Library/Fonts/PingFang.ttc", 3),
        ("/System/Library/Fonts/PingFang.ttc", 2),
        (r"C:\Windows\Fonts\msyhbd.ttc", 0),
        (r"C:\Windows\Fonts\msyhbd.ttf", None),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", 0),
        ("/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc", 0),
        ("/System/Library/Fonts/STHeiti Medium.ttc", 1),
        (r"C:\Windows\Fonts\msyh.ttc", 0),
        ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", None),
    ]

    font_index = _build_or_load_font_index()
    font_cache = {}
    font_is_true_bold = {}

    def _load_ttf(fp, sz, ttc_idx):
        return ImageFont.truetype(fp, sz, index=ttc_idx) if ttc_idx is not None else ImageFont.truetype(fp, sz)

    def _mark_bold_flag(key, f, fp):
        try:
            style_name = " ".join(str(x or "") for x in f.getname()) + " " + os.path.basename(fp)
        except Exception:
            style_name = os.path.basename(fp)
        font_is_true_bold[key] = bool(
            re.search(r"bold|heavy|black|semibold|demi|w[6-9]|db1|-eb\b|eb-gb|thjw|zch|chjw|dhjw|cuhei|中粗|粗黑|特黑|大黑", style_name, re.I)
        )

    def get_font(px_size, bold=False, typeface=None, need_cjk=False):
        sz = max(7, min(220, int(round(px_size))))
        tf_key = _norm_font_key(typeface) if typeface else ""
        key = (sz, bool(bold), tf_key, bool(need_cjk))
        if key in font_cache:
            return font_cache[key]

        # 1) Try exact installed font match (or curated alias) for requested typeface
        if tf_key:
            search_keys = [tf_key] + FONT_ALIASES.get(tf_key, [])
            want_slot = "bold" if bold else "reg"
            for sk in search_keys:
                ent = font_index.get(sk)
                if not ent and len(sk) >= 4:
                    # Partial prefix match (e.g. fzltzchk -> fzltzchk*)
                    for ik, iv in font_index.items():
                        if len(ik) >= 4 and (ik.startswith(sk) or sk.startswith(ik)):
                            ent = iv
                            break
                if ent:
                    pair = ent.get(want_slot)
                    if pair and len(pair) >= 4:
                        fp, ttc_idx, sc, has_cjk = pair[0], pair[1], pair[2], pair[3]
                        # Never use hairline ExtraLight/Thin (score < 50) for regular body text
                        if not bold and sc < 50:
                            continue
                        # Never use Latin-only font when run contains CJK glyphs
                        if need_cjk and not has_cjk:
                            continue
                        if os.path.exists(fp):
                            try:
                                f = _load_ttf(fp, sz, ttc_idx)
                                font_cache[key] = f
                                _mark_bold_flag(key, f, fp)
                                return f
                            except Exception:
                                pass

        # 2) Crisp cross-platform CJK fallback (Hiragino Sans GB W6/W3, PingFang, msyh, Noto)
        cands = FONT_CANDIDATES_BOLD if bold else FONT_CANDIDATES_REG
        for fp, ttc_idx in cands:
            if os.path.exists(fp):
                try:
                    f = _load_ttf(fp, sz, ttc_idx)
                    font_cache[key] = f
                    _mark_bold_flag(key, f, fp)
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
            key = sch.attrib.get("val", "")
            alias = {"bg1": "lt1", "bg2": "lt2", "tx1": "dk1", "tx2": "dk2"}.get(key, key)
            base = theme_map.get(alias) or theme_map.get(key) or (15, 23, 42)
            return apply_color_mods(base, sch)
        prst = parent.find(f"{A_NS}prstClr")
        if prst is not None:
            pmap = {"white": (255, 255, 255), "black": (0, 0, 0), "red": (220, 38, 38), "gray": (128, 128, 128)}
            return apply_color_mods(pmap.get(prst.attrib.get("val", "").lower(), (15, 23, 42)), prst)
        return default

    def make_gradient_img(w, h, grad_node, theme_map):
        stops = []
        gs_lst = grad_node.find(f"{A_NS}gsLst")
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
            return [(head, 0), (head, shaft), (w, shaft), (w, h - shaft), (head, h - shaft), (head, h), (0, h * 0.5)]
        if prst == "downArrow":
            head = min(h * 0.45, w * 0.5)
            shaft = w * 0.25
            return [(shaft, 0), (w - shaft, 0), (w - shaft, h - head), (w, h - head), (w * 0.5, h), (0, h - head), (shaft, h - head)]
        if prst == "upArrow":
            head = min(h * 0.45, w * 0.5)
            shaft = w * 0.25
            return [(w * 0.5, 0), (w, head), (w - shaft, head), (w - shaft, h), (shaft, h), (shaft, head), (0, head)]
        if prst == "leftRightArrow":
            head = min(w * 0.28, h * 0.48)
            shaft = h * 0.28
            return [(0, h * 0.5), (head, 0), (head, shaft), (w - head, shaft), (w - head, 0), (w, h * 0.5), (w - head, h), (w - head, h - shaft), (head, h - shaft), (head, h)]
        if prst == "hexagon":
            dx = w * 0.22
            return [(dx, 0), (w - dx, 0), (w, h * 0.5), (w - dx, h), (dx, h), (0, h * 0.5)]
        if prst == "pentagon":
            return [(w * 0.5, 0), (w, h * 0.38), (w * 0.82, h), (w * 0.18, h), (0, h * 0.38)]
        if prst == "octagon":
            c = min(w, h) * 0.29
            return [(c, 0), (w - c, 0), (w, c), (w, h - c), (w - c, h), (c, h), (0, h - c), (0, c)]
        return None

    def extract_cust_geom_paths(cust_el, w, h):
        subpaths = []
        path_lst = cust_el.find(f"{A_NS}pathLst")
        if path_lst is None:
            return subpaths
        for p_el in path_lst.findall(f"{A_NS}path"):
            pw = float(p_el.attrib.get("w") or w or 1)
            ph = float(p_el.attrib.get("h") or h or 1)
            sx_p, sy_p = w / max(1e-6, pw), h / max(1e-6, ph)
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
                        last_pt = (float(pt.attrib.get("x", 0)) * sx_p, float(pt.attrib.get("y", 0)) * sy_p)
                        cur = [last_pt]
                        closed = False
                elif ctag == "lnTo":
                    pt = cmd.find(f"{A_NS}pt")
                    if pt is not None:
                        last_pt = (float(pt.attrib.get("x", 0)) * sx_p, float(pt.attrib.get("y", 0)) * sy_p)
                        cur.append(last_pt)
                elif ctag == "cubicBezTo":
                    pts = cmd.findall(f"{A_NS}pt")
                    if len(pts) == 3:
                        p0 = last_pt
                        p1 = (float(pts[0].attrib.get("x", 0)) * sx_p, float(pts[0].attrib.get("y", 0)) * sy_p)
                        p2 = (float(pts[1].attrib.get("x", 0)) * sx_p, float(pts[1].attrib.get("y", 0)) * sy_p)
                        p3 = (float(pts[2].attrib.get("x", 0)) * sx_p, float(pts[2].attrib.get("y", 0)) * sy_p)
                        cur.extend(_eval_cubic_bezier(p0, p1, p2, p3, steps=8))
                        last_pt = p3
                elif ctag == "quadBezTo":
                    pts = cmd.findall(f"{A_NS}pt")
                    if len(pts) == 2:
                        p0 = last_pt
                        p1 = (float(pts[0].attrib.get("x", 0)) * sx_p, float(pts[0].attrib.get("y", 0)) * sy_p)
                        p2 = (float(pts[1].attrib.get("x", 0)) * sx_p, float(pts[1].attrib.get("y", 0)) * sy_p)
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

    def draw_dashed_polyline(draw_obj, pts, color, width, closed=False, dash_style=None):
        if len(pts) < 2:
            return
        segs = list(zip(pts, pts[1:])) + ([(pts[-1], pts[0])] if closed else [])
        if not dash_style or dash_style == "solid":
            for a, b in segs:
                draw_obj.line([a, b], fill=color, width=width)
            return
        w_f = max(1.0, float(width))
        ds = str(dash_style).lower()
        if ds in ("dot", "sysdot"):
            pattern = [max(1.5, w_f * 1.1), max(2.2, w_f * 1.45)]
        elif ds in ("lgdash",):
            pattern = [max(7.0, w_f * 5.5), max(3.2, w_f * 2.4)]
        elif ds in ("dashdot", "sysdashdot"):
            pattern = [max(4.5, w_f * 3.2), max(2.6, w_f * 1.8), max(1.5, w_f * 1.1), max(2.6, w_f * 1.8)]
        elif ds in ("lgdashdot",):
            pattern = [max(7.0, w_f * 5.5), max(2.8, w_f * 2.0), max(1.5, w_f * 1.1), max(2.8, w_f * 2.0)]
        elif ds in ("lgdashdotdot", "sysdashdotdot"):
            pattern = [max(6.5, w_f * 5.0), max(2.5, w_f * 1.8), max(1.5, w_f * 1.1), max(2.2, w_f * 1.6), max(1.5, w_f * 1.1), max(2.5, w_f * 1.8)]
        else:
            pattern = [max(4.0, w_f * 3.2), max(3.0, w_f * 2.1)]

        # Continuous arc-length phase accumulator across all segments (smooth corners, no phase reset!)
        pat_i = 0
        pat_rem = pattern[0]
        for a, b in segs:
            dist = math.hypot(b[0] - a[0], b[1] - a[1])
            if dist < 1e-3:
                continue
            ux, uy = (b[0] - a[0]) / dist, (b[1] - a[1]) / dist
            pos_d = 0.0
            while pos_d < dist - 1e-4:
                step = min(dist - pos_d, pat_rem)
                if pat_i % 2 == 0 and step > 1e-3:
                    p_s = (a[0] + ux * pos_d, a[1] + uy * pos_d)
                    p_e = (a[0] + ux * (pos_d + step), a[1] + uy * (pos_d + step))
                    draw_obj.line([p_s, p_e], fill=color, width=width)
                pos_d += step
                pat_rem -= step
                if pat_rem <= 1e-4:
                    pat_i = (pat_i + 1) % len(pattern)
                    pat_rem = pattern[pat_i]

    def apply_outer_shadow(canvas, sp_pr, patch, x, y, w, h, pad, sx, rot_deg, theme_map):
        shdw_el = sp_pr.find(f"{A_NS}effectLst/{A_NS}outerShdw")
        if shdw_el is None:
            return
        sh_blur = max(1.0, (int(shdw_el.attrib.get("blurRad", "76200")) / 9525.0) * sx)
        sh_dist = (int(shdw_el.attrib.get("dist", "38100")) / 9525.0) * sx
        sh_dir_rad = math.radians(int(shdw_el.attrib.get("dir", "5400000")) / 60000.0)
        sh_dx = int(round(math.cos(sh_dir_rad) * sh_dist))
        sh_dy = int(round(math.sin(sh_dir_rad) * sh_dist))
        sh_clr = resolve_clr(shdw_el, theme_map, (0, 0, 0, 38))
        if not sh_clr or sh_clr[3] <= 0:
            return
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

    def draw_txbody(canvas, txbody, box_x, box_y, box_w, box_h, theme_map, rot_deg=0.0, force_horz=False, audit_meta=None):
        if txbody is None or box_w < 4 or box_h < 4:
            return
        if abs(rot_deg) > 0.2:
            tpad = max(24, int(round(min(box_w, box_h) * 0.35)))
            tw = max(8, int(round(box_w)) + tpad * 2)
            th = max(8, int(round(box_h)) + tpad * 2)
            tpatch = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
            draw_txbody(tpatch, txbody, float(tpad), float(tpad), box_w, box_h, theme_map, rot_deg=0.0, force_horz=force_horz, audit_meta=None)
            tpatch = tpatch.rotate(-rot_deg, resample=Image.Resampling.BICUBIC, expand=True)
            cx_t, cy_t = box_x + box_w * 0.5, box_y + box_h * 0.5
            canvas.alpha_composite(tpatch, (int(round(cx_t - tpatch.width * 0.5)), int(round(cy_t - tpatch.height * 0.5))))
            return
        bpr = txbody.find(f"{A_NS}bodyPr")
        l_ins = int(bpr.attrib.get("lIns", "91440")) / 9525.0 if bpr is not None else 9.6
        r_ins = int(bpr.attrib.get("rIns", "91440")) / 9525.0 if bpr is not None else 9.6
        t_ins = int(bpr.attrib.get("tIns", "45720")) / 9525.0 if bpr is not None else 4.8
        b_ins = int(bpr.attrib.get("bIns", "45720")) / 9525.0 if bpr is not None else 4.8
        if audit_meta and audit_meta.get("cell_insets"):
            l_ins, r_ins, t_ins, b_ins = audit_meta["cell_insets"]
        anchor = bpr.attrib.get("anchor", "t") if bpr is not None else "t"
        no_wrap = (bpr is not None and bpr.attrib.get("wrap") == "none")
        has_no_autofit = (bpr is not None and bpr.find(f"{A_NS}noAutofit") is not None)
        vert_mode = "horz" if force_horz else (bpr.attrib.get("vert", "horz") if bpr is not None else "horz")

        # Rotated vertical text block (`vert="vert270"` = 90deg CCW reading bottom-to-top; `vert="vert"` = 90deg CW reading top-to-bottom)
        if vert_mode in ("vert270", "vert"):
            tpad = max(16, int(round(min(box_w, box_h) * 0.25)))
            tw = max(8, int(round(box_h)) + tpad * 2)
            th = max(8, int(round(box_w)) + tpad * 2)
            tpatch = Image.new("RGBA", (tw, th), (0, 0, 0, 0))
            draw_txbody(tpatch, txbody, float(tpad), float(tpad), box_h, box_w, theme_map, rot_deg=0.0, force_horz=True, audit_meta=None)
            pil_rot = 90.0 if vert_mode == "vert270" else -90.0
            tpatch = tpatch.rotate(pil_rot, resample=Image.Resampling.BICUBIC, expand=True)
            cx_t, cy_t = box_x + box_w * 0.5, box_y + box_h * 0.5
            canvas.alpha_composite(tpatch, (int(round(cx_t - tpatch.width * 0.5)), int(round(cy_t - tpatch.height * 0.5))))
            return

        # Honor <a:normAutofit fontScale="..."/>
        font_scale = 1.0
        if bpr is not None:
            naf = bpr.find(f"{A_NS}normAutofit")
            if naf is not None and "fontScale" in naf.attrib:
                try:
                    font_scale = max(0.35, min(1.0, int(naf.attrib["fontScale"]) / 100000.0))
                except Exception:
                    font_scale = 1.0

        inner_w = max(8.0, box_w - l_ins - r_ins)
        inner_h = max(8.0, box_h - t_ins - b_ins)

        def parse_rpr_style(rpr_el, base_sz, base_b, base_i, base_clr, base_tf):
            r_sz, r_b, r_i, r_clr, r_tf = base_sz, base_b, base_i, base_clr, base_tf
            if rpr_el is None:
                return r_sz, r_b, r_i, r_clr, r_tf
            if "sz" in rpr_el.attrib:
                r_sz = (int(rpr_el.attrib["sz"]) / 100.0) * font_scale
            ea_el = rpr_el.find(f"{A_NS}ea")
            lat_el = rpr_el.find(f"{A_NS}latin")
            ea_tf = ea_el.attrib.get("typeface", "") if ea_el is not None else ""
            lat_tf = lat_el.attrib.get("typeface", "") if lat_el is not None else ""
            cand_tf = ea_tf if (ea_tf and not ea_tf.startswith("+")) else (lat_tf if (lat_tf and not lat_tf.startswith("+")) else r_tf)
            if cand_tf:
                r_tf = cand_tf
            if "b" in rpr_el.attrib:
                r_b = rpr_el.attrib.get("b") in ("1", "true")
            elif re.search(r"bold|heavy|black|semibold|demi|w[6-9]|zch|chjw|dhjw|中粗|粗黑|大黑|特粗", f"{ea_tf} {lat_tf}", re.I):
                r_b = True
            if "i" in rpr_el.attrib:
                r_i = rpr_el.attrib.get("i") in ("1", "true")
            sf = rpr_el.find(f"{A_NS}solidFill")
            c = resolve_clr(sf, theme_map)
            if not c:
                gf = rpr_el.find(f"{A_NS}gradFill")
                if gf is not None:
                    gs_list = gf.findall(f"{A_NS}gsLst/{A_NS}gs")
                    if gs_list:
                        c = resolve_clr(gs_list[len(gs_list) // 2], theme_map)
            if c:
                r_clr = c
            return r_sz, r_b, r_i, r_clr, r_tf

        # Vertical CJK column mode (`vert="eaVert"`)
        if vert_mode == "eaVert":
            draw = ImageDraw.Draw(canvas)
            p_els = txbody.findall(f"{A_NS}p")
            cols = []
            for p_el in p_els:
                ppr = p_el.find(f"{A_NS}pPr")
                dsz, db, di, dclr, dtf = parse_rpr_style(ppr.find(f"{A_NS}defRPr") if ppr is not None else None, 14.0 * font_scale, False, False, (15, 23, 42, 255), "")
                col_chars = []
                for ch in list(p_el):
                    if ch.tag.split("}")[-1] in ("r", "fld"):
                        t_el = ch.find(f"{A_NS}t")
                        if t_el is not None and t_el.text:
                            rsz, rb, ri, rclr, rtf = parse_rpr_style(ch.find(f"{A_NS}rPr"), dsz, db, di, dclr, dtf)
                            for c_ch in t_el.text:
                                col_chars.append((c_ch, rsz / 0.75, rb, ri, rclr, rtf))
                if col_chars:
                    cols.append(col_chars)
            if not cols:
                return
            col_step = inner_w / max(1, len(cols))
            for ci, col_chars in enumerate(cols):
                cx_v = box_x + box_w - r_ins - (ci + 0.5) * col_step
                total_vh = sum(it[1] * 1.08 for it in col_chars)
                cy_v = box_y + t_ins + (max(0.0, inner_h - total_vh) * 0.5 if anchor == "ctr" else 0.0)
                for c_ch, f_px, rb, ri, rclr, rtf in col_chars:
                    f = get_font(f_px, bold=rb, typeface=rtf, need_cjk=_has_cjk(c_ch))
                    cw_c = f.getlength(c_ch)
                    draw.text((cx_v - cw_c * 0.5, cy_v), c_ch, fill=rclr, font=f)
                    cy_v += f_px * 1.08
            return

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
                    sp_pct = ln_spc.find(f"{A_NS}spcPct")
                    if sp_pct is not None:
                        line_mult = max(0.95, min(2.4, int(sp_pct.attrib.get("val", "120000")) / 100000.0))
                sa = ppr.find(f"{A_NS}spcAft")
                if sa is not None:
                    sp_pt = sa.find(f"{A_NS}spcPts")
                    if sp_pt is not None:
                        spc_aft_px = (int(sp_pt.attrib.get("val", "0")) / 100.0) / 0.75

            def_rpr = ppr.find(f"{A_NS}defRPr") if ppr is not None else None
            def_sz_pt, def_bold, def_italic, def_clr, def_tf = parse_rpr_style(def_rpr, 14.0 * font_scale, False, False, (15, 23, 42, 255), "")

            styled_runs = []
            # Bullet character prefix if native <a:buChar> is set
            if ppr is not None and ppr.find(f"{A_NS}buNone") is None:
                bu = ppr.find(f"{A_NS}buChar")
                if bu is not None and bu.attrib.get("char"):
                    styled_runs.append((bu.attrib["char"] + " ", def_sz_pt, def_bold, def_italic, def_clr, def_tf))

            for child in list(p_el):
                ctag = child.tag.split("}")[-1]
                if ctag == "br":
                    styled_runs.append(("\n", def_sz_pt, def_bold, def_italic, def_clr, def_tf))
                elif ctag in ("r", "fld"):
                    t_el = child.find(f"{A_NS}t")
                    if t_el is not None and t_el.text:
                        r_sz, r_bold, r_ital, r_clr, r_tf = parse_rpr_style(child.find(f"{A_NS}rPr"), def_sz_pt, def_bold, def_italic, def_clr, def_tf)
                        styled_runs.append((t_el.text, r_sz, r_bold, r_ital, r_clr, r_tf))
            if not styled_runs:
                continue

            p_lines = []
            cur_spans = []
            cur_w = 0.0
            for r_txt, r_sz, r_bold, r_ital, r_clr, r_tf in styled_runs:
                f_px = r_sz / 0.75
                need_cjk = _has_cjk(r_txt)
                r_font = get_font(f_px, bold=r_bold, typeface=r_tf, need_cjk=need_cjk)
                f_key = (max(7, min(220, int(round(f_px)))), bool(r_bold), _norm_font_key(r_tf), bool(need_cjk))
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

        # L3 Real-Font Rendered Overflow & Pre-Text Tight-Line-Rect Real-Pixel Audit
        do_pixel_audit = bool(audit_state["active"] and audit_meta)
        audit_el_name = (audit_meta or {}).get("name", "")
        is_decor_audit = bool(re.match(r"^(?:decor|bg|watermark)[:_-]", audit_el_name, re.I))
        if do_pixel_audit and not is_decor_audit:
            sample_all = "".join(sp_it[0] for spans_i, *_ in rendered_lines for sp_it in spans_i).strip()
            is_tbl_cell = bool(audit_meta.get("is_table"))
            has_frame = bool(audit_meta.get("has_frame"))
            if is_tbl_cell and total_h > inner_h * 1.15 and (total_h - inner_h) >= 6.0 and sample_all:
                audit_state["issues"].append({
                    "gate": "pixel_audit",
                    "severity": "fail",
                    "code": "rendered_table_overflow",
                    "slide": audit_state["slide"],
                    "element": audit_el_name,
                    "renderedHeightPx": round(total_h, 1),
                    "boxInnerHeightPx": round(inner_h, 1),
                    "message": f"Slide {audit_state['slide']} {audit_el_name} true-font height ({total_h:.0f}px) overflows table row inner height ({inner_h:.0f}px): \"{sample_all[:26]}\"",
                })
            elif not is_tbl_cell and has_frame and has_no_autofit and sample_all:
                over_compact = box_h <= 96.0 and total_h > inner_h * 1.12 and (total_h - inner_h) >= 5.0
                over_std = box_h > 96.0 and total_h > inner_h * 1.24 and (total_h - inner_h) >= 12.0
                if over_compact or over_std:
                    audit_state["issues"].append({
                        "gate": "pixel_audit",
                        "severity": "fail",
                        "code": "rendered_text_overflow",
                        "slide": audit_state["slide"],
                        "element": audit_el_name,
                        "renderedHeightPx": round(total_h, 1),
                        "boxInnerHeightPx": round(inner_h, 1),
                        "message": f"Slide {audit_state['slide']} \"{audit_el_name}\" true-font text height ({total_h:.0f}px) overflows container inner height ({inner_h:.0f}px): \"{sample_all[:28]}\"",
                    })

        contrast_flagged = False
        clutter_flagged = False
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

            # Sample the EXACT rendered canvas pixels directly behind this tight text line BEFORE drawing text!
            if do_pixel_audit and not is_decor_audit and (not contrast_flagged or not clutter_flagged):
                line_text = "".join(sp_it[0] for sp_it in spans if sp_it[0]).strip()
                if len(line_text) >= 3 and lw >= 20.0 and max_fpx >= 9.0:
                    dom_clr = max(spans, key=lambda sp_it: len(sp_it[0]))[2]
                    metrics = _audit_line_background_pixels(canvas, tx, cur_y, tx + lw, cur_y + max_fpx, dom_clr[:3])
                    if metrics is not None:
                        if not contrast_flagged and (metrics["median_cr"] < 1.85 or (metrics["p15_cr"] < 1.65 and metrics["median_cr"] < 2.25)):
                            contrast_flagged = True
                            audit_state["issues"].append({
                                "gate": "pixel_audit",
                                "severity": "fail",
                                "code": "pixel_low_contrast",
                                "slide": audit_state["slide"],
                                "element": audit_el_name,
                                "medianContrast": round(metrics["median_cr"], 2),
                                "p15Contrast": round(metrics["p15_cr"], 2),
                                "message": f"Slide {audit_state['slide']} \"{audit_el_name}\" real-pixel contrast is unreadable (median={metrics['median_cr']:.2f}:1, p15={metrics['p15_cr']:.2f}:1) against rendered background: \"{line_text[:24]}\"",
                            })
                        elif not contrast_flagged and metrics["p15_cr"] < 1.80 and metrics["luma_span"] >= 50.0:
                            contrast_flagged = True
                            audit_state["issues"].append({
                                "gate": "pixel_audit",
                                "severity": "warn",
                                "code": "pixel_low_contrast",
                                "slide": audit_state["slide"],
                                "element": audit_el_name,
                                "medianContrast": round(metrics["median_cr"], 2),
                                "p15Contrast": round(metrics["p15_cr"], 2),
                                "message": f"Slide {audit_state['slide']} \"{audit_el_name}\" partially crosses a low-contrast background region (p15={metrics['p15_cr']:.2f}:1): \"{line_text[:24]}\"",
                            })
                        if not clutter_flagged and not audit_meta.get("is_table") and metrics["hf_ratio"] >= 0.075 and metrics["luma_span"] >= 22.0:
                            clutter_flagged = True
                            audit_state["issues"].append({
                                "gate": "pixel_audit",
                                "severity": "fail",
                                "code": "pixel_busy_background",
                                "slide": audit_state["slide"],
                                "element": audit_el_name,
                                "hfClutterRatio": round(metrics["hf_ratio"], 3),
                                "lumaSpan": round(metrics["luma_span"], 1),
                                "p15Contrast": round(metrics["p15_cr"], 2),
                                "message": f"Slide {audit_state['slide']} \"{audit_el_name}\" sits over high-frequency photo/text clutter (hf={metrics['hf_ratio']:.2f}, span={metrics['luma_span']:.0f}): \"{line_text[:24]}\" — use a clean solid/higher-opacity scrim or text-free background photo",
                            })

            cx = tx
            for ln, font, clr, is_ital, faux_sw, f_px in spans:
                if not ln:
                    continue
                sw_px = font.getlength(ln)
                y_off = max(0.0, (max_fpx - f_px) * 0.78)
                if is_ital:
                    shear_k = 0.22
                    strip_h = max(12, int(math.ceil(max(lh, f_px * 1.35))) + 6)
                    shear_pad = int(math.ceil(shear_k * strip_h)) + 6
                    strip_w = max(16, int(math.ceil(sw_px)) + shear_pad * 2)
                    strip = Image.new("RGBA", (strip_w, strip_h), (0, 0, 0, 0))
                    sdraw = ImageDraw.Draw(strip)
                    sdraw.text((shear_pad, 2), ln, fill=clr, font=font, stroke_width=faux_sw, stroke_fill=clr if faux_sw else None)
                    base_h = max(8.0, f_px * 1.05)
                    sheared = strip.transform((strip_w, strip_h), Image.Transform.AFFINE, (1.0, shear_k, -shear_k * base_h, 0.0, 1.0, 0.0), resample=Image.Resampling.BICUBIC)
                    ox = int(round(cx - shear_pad - shear_k * base_h * 0.35))
                    oy = int(round(cur_y + y_off - 2))
                    canvas.alpha_composite(sheared, (ox, oy))
                else:
                    draw.text((cx, cur_y + y_off), ln, fill=clr, font=font, stroke_width=faux_sw, stroke_fill=clr if faux_sw else None)
                cx += sw_px
            cur_y += lh + extra

    # ========================================================================
    # 4. Commercial Chart Renderer (Clustered/Stacked/100%/Horiz Bar, Line, Combo, Pie/Doughnut, Legend)
    # ========================================================================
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
                ImageDraw.Draw(canvas).rectangle([rx0, ry0, rx1, ry1], outline=stroke_rgba, width=stroke_w)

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
        title_txts = [t.text for t in root.findall(f".//{C_NS}title//{A_NS}t") if t.text]
        top_pad = 10
        if title_txts:
            tf = get_font(15, bold=True)
            tstr = "".join(title_txts)[:44]
            draw.text((bx + (bw - tf.getlength(tstr)) * 0.5, by + 4), tstr, fill=(15, 23, 42, 255), font=tf)
            top_pad = 26

        default_palette = [
            (225, 29, 72, 255),
            (37, 99, 235, 255),
            (245, 158, 11, 255),
            (16, 185, 129, 255),
            (99, 102, 241, 255),
            (236, 72, 153, 255),
        ]

        def extract_group_series(group_el, start_idx=0):
            out_s = []
            out_cats = []
            for si, ser in enumerate(group_el.findall(f"{C_NS}ser")):
                if not out_cats:
                    for pt in ser.findall(f".//{C_NS}cat//{C_NS}pt"):
                        v_el = pt.find(f"{C_NS}v")
                        out_cats.append(v_el.text if (v_el is not None and v_el.text) else "")
                sname = ""
                tx_v = ser.find(f"{C_NS}tx//{C_NS}v")
                if tx_v is not None and tx_v.text:
                    sname = tx_v.text.strip()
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
                clr = resolve_clr(sf, theme_map) or resolve_clr(ln_sf, theme_map) or default_palette[(start_idx + si) % len(default_palette)]
                dpt_clrs = {}
                for dpt in ser.findall(f"{C_NS}dPt"):
                    ix_el = dpt.find(f"{C_NS}idx")
                    if ix_el is not None and ix_el.attrib.get("val", "").isdigit():
                        dc = resolve_clr(dpt.find(f"{C_NS}spPr/{A_NS}solidFill"), theme_map)
                        if dc:
                            dpt_clrs[int(ix_el.attrib["val"])] = dc
                if vals:
                    out_s.append({"name": sname, "color": clr, "values": vals, "dptColors": dpt_clrs})
            return out_s, out_cats

        bar_el = root.find(f".//{C_NS}barChart")
        line_el = root.find(f".//{C_NS}lineChart")
        area_el = root.find(f".//{C_NS}areaChart")
        pie_el = root.find(f".//{C_NS}pieChart")
        dough_el = root.find(f".//{C_NS}doughnutChart")

        bar_series, cats = extract_group_series(bar_el, 0) if bar_el is not None else ([], [])
        line_series, l_cats = extract_group_series(line_el, len(bar_series)) if line_el is not None else ([], [])
        area_series, a_cats = extract_group_series(area_el, len(bar_series) + len(line_series)) if area_el is not None else ([], [])
        pie_series, p_cats = extract_group_series(dough_el if dough_el is not None else pie_el, 0) if (pie_el is not None or dough_el is not None) else ([], [])
        if not cats:
            cats = l_cats or a_cats or p_cats

        all_legend_series = bar_series + line_series + area_series
        if not (all_legend_series or pie_series):
            return

        # Optional <c:legend>
        leg_el = root.find(f".//{C_NS}legend")
        leg_pos = None
        if leg_el is not None:
            lp = leg_el.find(f"{C_NS}legendPos")
            leg_pos = lp.attrib.get("val", "t") if lp is not None else "t"
        pie_slice_clrs = pie_series[0].get("dptColors", {}) if pie_series else {}
        leg_items = (
            [(pie_slice_clrs.get(i, default_palette[i % len(default_palette)]), cats[i] if i < len(cats) else f"#{i+1}") for i in range(len(pie_series[0]["values"]))]
            if pie_series
            else [(s["color"], s["name"]) for s in all_legend_series if s["name"]]
        )
        leg_top = 0
        leg_bot = 0
        leg_right = 0
        if leg_el is not None and leg_items:
            lf = get_font(10.5, bold=False)
            if leg_pos in ("t", "tr"):
                leg_top = 18
                total_lw = sum(16 + lf.getlength(nm[:16]) + 12 for _, nm in leg_items)
                lx = bx + max(8.0, (bw - total_lw) * 0.5)
                ly = by + top_pad
                for clr, nm in leg_items:
                    draw.rectangle([lx, ly + 3, lx + 10, ly + 11], fill=clr)
                    draw.text((lx + 14, ly), nm[:16], fill=(51, 65, 85, 255), font=lf)
                    lx += 16 + lf.getlength(nm[:16]) + 12
            elif leg_pos == "b":
                leg_bot = 20
                total_lw = sum(16 + lf.getlength(nm[:16]) + 12 for _, nm in leg_items)
                lx = bx + max(8.0, (bw - total_lw) * 0.5)
                ly = by + bh - 16
                for clr, nm in leg_items:
                    draw.rectangle([lx, ly + 3, lx + 10, ly + 11], fill=clr)
                    draw.text((lx + 14, ly), nm[:16], fill=(51, 65, 85, 255), font=lf)
                    lx += 16 + lf.getlength(nm[:16]) + 12
            elif leg_pos == "r":
                leg_right = min(115, int(bw * 0.28))
                lx = bx + bw - leg_right + 6
                ly = by + top_pad + 12
                for clr, nm in leg_items[:8]:
                    draw.rectangle([lx, ly + 3, lx + 10, ly + 11], fill=clr)
                    draw.text((lx + 14, ly), nm[:10], fill=(51, 65, 85, 255), font=lf)
                    ly += 18

        dlbls = root.find(f".//{C_NS}dLbls")
        show_val = False
        show_pct = False
        show_cat = False
        dl_is_pct = False
        dl_prefix = ""
        dl_suffix = ""
        dl_clr = (51, 65, 85, 255)
        dl_sz = 10.5
        if dlbls is not None:
            sv_el = dlbls.find(f"{C_NS}showVal")
            sp_el = dlbls.find(f"{C_NS}showPercent")
            sc_el = dlbls.find(f"{C_NS}showCatName")
            show_val = sv_el is not None and sv_el.attrib.get("val") in ("1", "true")
            show_pct = sp_el is not None and sp_el.attrib.get("val") in ("1", "true")
            show_cat = sc_el is not None and sc_el.attrib.get("val") in ("1", "true")
            nf_el = dlbls.find(f"{C_NS}numFmt")
            if nf_el is not None:
                fc = nf_el.attrib.get("formatCode", "")
                if fc.startswith("+"):
                    dl_prefix = "+"
                if "%" in fc:
                    dl_is_pct = True
                m_suf = re.search(r'"([^"]+)"\s*$', fc)
                if m_suf:
                    dl_suffix = m_suf.group(1)
                    if dl_suffix == "%":
                        dl_is_pct = True
                        dl_suffix = ""
            dl_rpr = dlbls.find(f".//{A_NS}defRPr")
            if dl_rpr is not None:
                if "sz" in dl_rpr.attrib:
                    dl_sz = max(8.0, min(14.0, int(dl_rpr.attrib["sz"]) / 100.0))
                dc = resolve_clr(dl_rpr.find(f"{A_NS}solidFill"), theme_map)
                if dc:
                    dl_clr = dc

        # Pie / Doughnut branch
        if pie_series:
            px0, py0 = bx + 10, by + top_pad + leg_top + 4
            px1, py1 = bx + bw - 10 - leg_right, by + bh - 10 - leg_bot
            pw_c, ph_c = max(10, px1 - px0), max(10, py1 - py0)
            vals = pie_series[0]["values"]
            tot = sum(max(0.0, v) for v in vals) or 1.0
            rad = int(round(min(pw_c, ph_c) * 0.42))
            cx_c, cy_c = int(round((px0 + px1) * 0.5)), int(round((py0 + py1) * 0.5))
            pw_p = max(4, rad * 2 + 4)
            patch = Image.new("RGBA", (pw_p, pw_p), (0, 0, 0, 0))
            pd_p = ImageDraw.Draw(patch)
            ang = -90.0
            mids = []
            for vi, v in enumerate(vals):
                sweep = 360.0 * max(0.0, v) / tot
                pd_p.pieslice([2, 2, 2 + rad * 2, 2 + rad * 2], start=ang, end=ang + sweep, fill=pie_slice_clrs.get(vi, default_palette[vi % len(default_palette)]))
                mids.append((ang + sweep * 0.5, v, (v * 100.0) / tot, cats[vi] if vi < len(cats) else ""))
                ang += sweep
            if dough_el is not None:
                hs = dough_el.find(f"{C_NS}holeSize")
                hole_r = (int(hs.attrib.get("val", "55")) / 100.0) if hs is not None else 0.55
                ir = int(round(rad * max(0.2, min(0.85, hole_r))))
                c_mid = rad + 2
                mask = Image.new("L", (pw_p, pw_p), 255)
                ImageDraw.Draw(mask).ellipse([c_mid - ir, c_mid - ir, c_mid + ir, c_mid + ir], fill=0)
                patch.putalpha(ImageChops.multiply(patch.getchannel("A"), mask))
            canvas.alpha_composite(patch, (cx_c - rad - 2, cy_c - rad - 2))
            if show_pct or show_val or show_cat:
                plf = get_font(10.0, bold=True)
                for mid_ang, v, pct, cname in mids:
                    if pct < 5.0:
                        continue
                    r_rad = rad * (0.76 if dough_el is not None else 0.62)
                    lx = cx_c + math.cos(math.radians(mid_ang)) * r_rad
                    ly = cy_c + math.sin(math.radians(mid_ang)) * r_rad
                    parts = []
                    if show_cat and cname:
                        parts.append(cname[:6])
                    if show_pct:
                        parts.append(f"{pct:.0f}%")
                    elif show_val:
                        parts.append(f"{v:.0f}")
                    txt_l = " ".join(parts)
                    if txt_l:
                        draw.text((lx - plf.getlength(txt_l) * 0.5, ly - 5), txt_l, fill=(255, 255, 255, 255), font=plf)
            return

        val_axes = root.findall(f".//{C_NS}valAx")
        val_ax = val_axes[0] if val_axes else None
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

        is_horiz_bar = False
        bar_grouping = "clustered"
        if bar_el is not None:
            bd_el = bar_el.find(f"{C_NS}barDir")
            if bd_el is not None and bd_el.attrib.get("val") == "bar":
                is_horiz_bar = True
            gr_el = bar_el.find(f"{C_NS}grouping")
            if gr_el is not None:
                bar_grouping = gr_el.attrib.get("val", "clustered")

        cat_font = get_font(cat_sz / 0.75 * 0.85, bold=False)
        dl_font = get_font(dl_sz / 0.75 * 0.85, bold=True)

        if is_horiz_bar:
            max_cat_px = max((cat_font.getlength(str(c)[:14]) for c in cats), default=48.0) if not cat_hidden else 8.0
            left_pad = min(int(bw * 0.36), max(24, int(max_cat_px) + 12))
            right_pad = (54 if show_val else 14) + leg_right
            bot_pad = (16 if not val_hidden else 8) + leg_bot
            px0, py0 = bx + left_pad, by + top_pad + leg_top + 4
            px1, py1 = bx + bw - right_pad, by + bh - bot_pad
        else:
            left_pad = 12 if val_hidden else 34
            right_pad = (26 if (bar_series and line_series and len(val_axes) > 1) else 10) + leg_right
            bot_pad = (8 if (cat_hidden or not cats) else 24) + leg_bot
            px0, py0 = bx + left_pad, by + top_pad + leg_top + (12 if show_val else 4)
            px1, py1 = bx + bw - right_pad, by + bh - bot_pad

        pw_c, ph_c = max(10, px1 - px0), max(10, py1 - py0)
        pa_sp = root.find(f".//{C_NS}plotArea/{C_NS}spPr")
        if pa_sp is not None and pa_sp.find(f"{A_NS}noFill") is None:
            pa_fill = resolve_clr(pa_sp.find(f"{A_NS}solidFill"), theme_map)
            if pa_fill:
                paint_rgba_rect(px0, py0, px1, py1, fill_rgba=pa_fill)

        n_cats = max([len(s["values"]) for s in all_legend_series] + [1])

        def fmt_val(v):
            if dl_is_pct:
                return f"{dl_prefix}{v:.1f}%"
            num_s = f"{int(round(v))}" if abs(v - round(v)) < 0.05 else f"{v:.1f}"
            return f"{dl_prefix}{num_s}{dl_suffix}"

        # Horizontal Bar (Clustered / Stacked / PercentStacked)
        if is_horiz_bar and bar_series:
            is_stacked = bar_grouping in ("stacked", "percentStacked")
            is_pct_st = bar_grouping == "percentStacked"
            if is_stacked:
                cat_sums = [sum(max(0.0, s["values"][ci]) for s in bar_series if ci < len(s["values"])) for ci in range(n_cats)]
                vmax = 100.0 if is_pct_st else max(max(cat_sums), 1e-6)
            else:
                vmax = max(max(v for s in bar_series for v in s["values"]), 1e-6)
            draw.line([(px0, py0), (px0, py1)], fill=(148, 163, 184, 180), width=1)
            slot_h = ph_c / max(1, n_cats)
            for ci in range(n_cats):
                if not cat_hidden and ci < len(cats):
                    ct = str(cats[ci] or "")[:14]
                    draw.text((px0 - cat_font.getlength(ct) - 6, py0 + (ci + 0.5) * slot_h - cat_sz * 0.55), ct, fill=cat_clr, font=cat_font)
                if is_stacked:
                    bh_s = max(5.0, slot_h * 0.60)
                    y0 = py0 + ci * slot_h + (slot_h - bh_s) * 0.5
                    cur_x = px0
                    denom = max(1e-6, cat_sums[ci]) if is_pct_st else vmax
                    for s in bar_series:
                        v = max(0.0, s["values"][ci]) if ci < len(s["values"]) else 0.0
                        seg_w = (v / denom) * (pw_c * (0.96 if is_pct_st else 0.90))
                        if seg_w >= 1.0:
                            draw.rectangle([cur_x, y0, cur_x + seg_w, y0 + bh_s], fill=s["color"])
                        cur_x += seg_w
                    if show_val and not is_pct_st:
                        draw.text((cur_x + 4, y0 + bh_s * 0.5 - dl_sz * 0.5), fmt_val(cat_sums[ci]), fill=dl_clr, font=dl_font)
                else:
                    n_ser = len(bar_series)
                    bh_s = max(4.0, (slot_h * 0.66) / max(1, n_ser))
                    grp_h = bh_s * n_ser
                    for si, s in enumerate(bar_series):
                        v = max(0.0, s["values"][ci]) if ci < len(s["values"]) else 0.0
                        bw_v = max(2.0, (v / vmax) * (pw_c * 0.90))
                        y0 = py0 + ci * slot_h + (slot_h - grp_h) * 0.5 + si * bh_s
                        draw.rectangle([px0, y0, px0 + bw_v, y0 + bh_s - 1], fill=s["color"])
                        if show_val:
                            draw.text((px0 + bw_v + 4, y0 + bh_s * 0.5 - dl_sz * 0.5), fmt_val(v), fill=dl_clr, font=dl_font)
            return

        # Vertical Column (Clustered / Stacked / PercentStacked) + Optional Overlaid Line / Area
        is_stacked = bar_grouping in ("stacked", "percentStacked")
        is_pct_st = bar_grouping == "percentStacked"
        cat_sums = [sum(max(0.0, s["values"][ci]) for s in bar_series if ci < len(s["values"])) for ci in range(n_cats)] if bar_series else []
        if bar_series:
            raw_max = 100.0 if is_pct_st else (max(max(cat_sums), 1e-6) if is_stacked else max(max(v for s in bar_series for v in s["values"]), 1e-6))
        else:
            raw_max = max(max((v for s in (line_series + area_series) for v in s["values"]), default=1.0), 1e-6)
        if is_pct_st:
            vmax_bar = 100.0
        else:
            headroom = raw_max * 1.16
            mag = 10 ** max(0, int(math.floor(math.log10(max(headroom, 1.0)))) - 1)
            step = max(2, int(math.ceil(headroom / (4.0 * max(1, mag)))) * max(1, mag))
            vmax_bar = float(step * 4)

        if val_ax is not None and val_ax.find(f"{C_NS}majorGridlines") is not None:
            gl_clr = resolve_clr(val_ax.find(f"{C_NS}majorGridlines/{C_NS}spPr/{A_NS}ln/{A_NS}solidFill"), theme_map) or (203, 213, 225, 130)
            for gi in range(1, 5):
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
            vf = get_font(9.5, bold=False)
            for gi in (0, 2, 4):
                vy = py1 - ph_c * (gi / 4.0)
                vstr = f"{int(round(vmax_bar * gi / 4.0))}" + ("%" if is_pct_st else "")
                draw.text((px0 - vf.getlength(vstr) - 4, vy - 5), vstr, fill=cat_clr, font=vf)

        slot_w = pw_c / max(1, n_cats)

        # Draw Area series (translucent filled polygons)
        for s in area_series:
            pts = [(px0 + (ci + 0.5) * slot_w, py1 - (max(0.0, v) / vmax_bar) * ph_c) for ci, v in enumerate(s["values"])]
            if len(pts) >= 2:
                poly_a = [(pts[0][0], py1)] + pts + [(pts[-1][0], py1)]
                ov = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
                c_a = (s["color"][0], s["color"][1], s["color"][2], 95)
                ImageDraw.Draw(ov).polygon(poly_a, fill=c_a)
                canvas.alpha_composite(ov)
                draw = ImageDraw.Draw(canvas)
                draw.line(pts, fill=s["color"], width=2)

        # Draw Bar / Column series
        if bar_series:
            if is_stacked:
                bar_w = max(6.0, slot_w * 0.56)
                for ci in range(n_cats):
                    x0 = px0 + ci * slot_w + (slot_w - bar_w) * 0.5
                    cur_y = py1
                    denom = max(1e-6, cat_sums[ci]) if is_pct_st else vmax_bar
                    for s in bar_series:
                        v = max(0.0, s["values"][ci]) if ci < len(s["values"]) else 0.0
                        seg_h = (v / denom) * ph_c
                        if seg_h >= 1.0:
                            draw.rectangle([x0, cur_y - seg_h, x0 + bar_w, cur_y], fill=s["color"])
                        cur_y -= seg_h
                    if show_val and not is_pct_st:
                        lbl = fmt_val(cat_sums[ci])
                        draw.text((x0 + (bar_w - dl_font.getlength(lbl)) * 0.5, max(by + 2, cur_y - dl_sz - 4)), lbl, fill=dl_clr, font=dl_font)
            else:
                n_ser = len(bar_series)
                bar_w = max(4.0, (slot_w * 0.62) / max(1, n_ser))
                group_w = bar_w * n_ser
                for si, s in enumerate(bar_series):
                    for ci, v in enumerate(s["values"]):
                        bh_v = max(2.0, (max(0.0, v) / vmax_bar) * ph_c)
                        x0 = px0 + ci * slot_w + (slot_w - group_w) * 0.5 + si * bar_w
                        draw.rectangle([x0, py1 - bh_v, x0 + bar_w - 1, py1], fill=s["color"])
                        if show_val:
                            lbl = fmt_val(v)
                            draw.text((x0 + (bar_w - dl_font.getlength(lbl)) * 0.5, max(by + 2, py1 - bh_v - dl_sz - 4)), lbl, fill=dl_clr, font=dl_font)

        # Draw Line series (works both standalone AND as combo overlay over barChart!)
        if line_series:
            vmax_line_raw = max(max((v for s in line_series for v in s["values"]), default=1.0), 1e-6)
            use_sec = bool(bar_series) and (len(val_axes) > 1 or vmax_line_raw < vmax_bar * 0.25 or vmax_line_raw > vmax_bar * 2.5)
            vmax_line = (vmax_line_raw * 1.15) if use_sec else vmax_bar
            for s in line_series:
                pts = []
                for ci, v in enumerate(s["values"]):
                    cx_p = px0 + (ci + 0.5) * slot_w
                    cy_p = py1 - (max(0.0, v) / vmax_line) * ph_c
                    pts.append((cx_p, cy_p, v))
                if len(pts) >= 2:
                    draw.line([(p[0], p[1]) for p in pts], fill=s["color"], width=3)
                for cx_p, cy_p, v in pts:
                    draw.ellipse([cx_p - 4, cy_p - 4, cx_p + 4, cy_p + 4], fill=s["color"], outline=(255, 255, 255, 255), width=1)
                    if show_val and not bar_series:
                        lbl = fmt_val(v)
                        draw.text((cx_p - dl_font.getlength(lbl) * 0.5, max(by + 2, cy_p - dl_sz - 6)), lbl, fill=dl_clr, font=dl_font)

        if not cat_hidden and cats:
            used_cats = [str(cats[ci] or "").replace("\n", " ") for ci in range(min(n_cats, len(cats)))]
            max_cat_w = max((cat_font.getlength(t) for t in used_cats if t), default=0.0)
            if max_cat_w > slot_w * 0.92 and max_cat_w > 0:
                shrink_px = max(7.0, (cat_sz / 0.75 * 0.85) * (slot_w * 0.90 / max_cat_w))
                cat_font = get_font(shrink_px, bold=False)
            for ci, c_txt in enumerate(used_cats):
                if not c_txt:
                    continue
                cw_t = cat_font.getlength(c_txt)
                draw.text((px0 + (ci + 0.5) * slot_w - cw_t * 0.5, py1 + 4), c_txt, fill=cat_clr, font=cat_font)

    # ========================================================================
    # 5. Shape, Picture (EMF + Borders + Shadows + Alpha), Table & Tree Walkers
    # ========================================================================
    def render_shape(canvas, sp, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off=(0.0, 0.0, 1.0, 1.0), ph_box_map=None):
        sp_pr = sp.find(f"{P_NS}spPr")
        if sp_pr is None:
            return
        xfrm = sp_pr.find(f"{A_NS}xfrm")
        off = xfrm.find(f"{A_NS}off") if xfrm is not None else None
        ext = xfrm.find(f"{A_NS}ext") if xfrm is not None else None
        ox, oy, gsx, gsy = tx_off
        if off is not None and ext is not None:
            x = ox + (float(off.attrib.get("x", 0)) / 9525.0) * sx * gsx
            y = oy + (float(off.attrib.get("y", 0)) / 9525.0) * sy * gsy
            w = max(1.0, (float(ext.attrib.get("cx", 0)) / 9525.0) * sx * gsx)
            h = max(1.0, (float(ext.attrib.get("cy", 0)) / 9525.0) * sy * gsy)
        elif ph_box_map:
            ph = sp.find(f"{P_NS}nvSpPr/{P_NS}nvPr/{P_NS}ph")
            if ph is None:
                return
            p_key = (ph.attrib.get("type", ""), ph.attrib.get("idx", ""))
            inherited = ph_box_map.get(p_key) or ph_box_map.get((p_key[0], "")) or ph_box_map.get(("", p_key[1]))
            if not inherited:
                return
            x, y, w, h = inherited
        else:
            return

        rot_deg = int(xfrm.attrib.get("rot", "0")) / 60000.0 if xfrm is not None else 0.0
        flip_h = (xfrm.attrib.get("flipH") in ("1", "true")) if xfrm is not None else False
        flip_v = (xfrm.attrib.get("flipV") in ("1", "true")) if xfrm is not None else False

        no_fill = sp_pr.find(f"{A_NS}noFill") is not None
        solid_el = sp_pr.find(f"{A_NS}solidFill")
        grad_el = sp_pr.find(f"{A_NS}gradFill")
        fill_rgba = None if no_fill else resolve_clr(solid_el, theme_map)
        ln_el = sp_pr.find(f"{A_NS}ln")
        stroke_rgba = None
        stroke_w = 0
        dash_style = None
        head_end = None
        tail_end = None
        if ln_el is not None and ln_el.find(f"{A_NS}noFill") is None:
            stroke_rgba = resolve_clr(ln_el.find(f"{A_NS}solidFill"), theme_map)
            if stroke_rgba:
                stroke_w = max(1, int(round((int(ln_el.attrib.get("w", "12700")) / 9525.0) * sx)))
                pd = ln_el.find(f"{A_NS}prstDash")
                if pd is not None and pd.attrib.get("val", "solid") != "solid":
                    dash_style = pd.attrib.get("val", "dash")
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
            d_obj.polygon([p_tip, (base[0] + px_v * awid, base[1] + py_v * awid), (base[0] - px_v * awid, base[1] - py_v * awid)], fill=color)

        def build_round_rect_pts(x0, y0, rw, rh, rad):
            r = max(0.0, min(float(rad), rw * 0.5, rh * 0.5))
            if r < 2.0:
                return [(x0, y0), (x0 + rw, y0), (x0 + rw, y0 + rh), (x0, y0 + rh)]
            pts = []
            for cx_c, cy_c, a0, a1 in [
                (x0 + rw - r, y0 + r, -math.pi * 0.5, 0.0),
                (x0 + rw - r, y0 + rh - r, 0.0, math.pi * 0.5),
                (x0 + r, y0 + rh - r, math.pi * 0.5, math.pi),
                (x0 + r, y0 + r, math.pi, math.pi * 1.5),
            ]:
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
                m_v = re.search(r"val\s+(-?\d+)", gd.attrib.get("fmla", ""))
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
                    draw_dashed_polyline(pdraw, [p0, p1], stroke_rgba, max(1, stroke_w), closed=False, dash_style=dash_style)
                    if head_end:
                        draw_arrowhead(pdraw, p1, p0, head_end, stroke_rgba, stroke_w)
                    if tail_end:
                        draw_arrowhead(pdraw, p0, p1, tail_end, stroke_rgba, stroke_w)
            else:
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
                            draw_dashed_polyline(pdraw, sh_pts, stroke_rgba, stroke_w, closed=cl, dash_style=dash_style)
                            if not cl and len(sh_pts) >= 2:
                                if head_end:
                                    draw_arrowhead(pdraw, sh_pts[1], sh_pts[0], head_end, stroke_rgba, stroke_w)
                                if tail_end:
                                    draw_arrowhead(pdraw, sh_pts[-2], sh_pts[-1], tail_end, stroke_rgba, stroke_w)
                    elif prst == "ellipse":
                        if dash_style:
                            cx_e, cy_e, rx_e, ry_e = pad + iw * 0.5, pad + ih * 0.5, iw * 0.5, ih * 0.5
                            e_pts = [(cx_e + math.cos(2.0 * math.pi * k / 56.0) * rx_e, cy_e + math.sin(2.0 * math.pi * k / 56.0) * ry_e) for k in range(56)]
                            draw_dashed_polyline(pdraw, e_pts, stroke_rgba, stroke_w, closed=True, dash_style=dash_style)
                        else:
                            pdraw.ellipse([pad, pad, pad + iw, pad + ih], outline=stroke_rgba, width=stroke_w)
                    elif prst == "roundRect":
                        adj = min(0.5, max(0.0, av_map.get("adj", 16667) / 100000.0))
                        rad = int(round(min(iw, ih) * adj))
                        if dash_style:
                            if ih <= 3:
                                draw_dashed_polyline(pdraw, [(pad, pad + ih * 0.5), (pad + iw, pad + ih * 0.5)], stroke_rgba, stroke_w, closed=False, dash_style=dash_style)
                            elif iw <= 3:
                                draw_dashed_polyline(pdraw, [(pad + iw * 0.5, pad), (pad + iw * 0.5, pad + ih)], stroke_rgba, stroke_w, closed=False, dash_style=dash_style)
                            else:
                                draw_dashed_polyline(pdraw, build_round_rect_pts(pad, pad, iw, ih, rad), stroke_rgba, stroke_w, closed=True, dash_style=dash_style)
                        else:
                            pdraw.rounded_rectangle([pad, pad, pad + iw, pad + ih], radius=rad, outline=stroke_rgba, width=stroke_w)
                    elif poly:
                        draw_dashed_polyline(pdraw, [(px_i + pad, py_i + pad) for px_i, py_i in poly], stroke_rgba, stroke_w, closed=True, dash_style=dash_style)
                    else:
                        if dash_style:
                            if ih <= 3:
                                draw_dashed_polyline(pdraw, [(pad, pad + ih * 0.5), (pad + iw, pad + ih * 0.5)], stroke_rgba, stroke_w, closed=False, dash_style=dash_style)
                            elif iw <= 3:
                                draw_dashed_polyline(pdraw, [(pad + iw * 0.5, pad), (pad + iw * 0.5, pad + ih)], stroke_rgba, stroke_w, closed=False, dash_style=dash_style)
                            else:
                                draw_dashed_polyline(pdraw, [(pad, pad), (pad + iw, pad), (pad + iw, pad + ih), (pad, pad + ih)], stroke_rgba, stroke_w, closed=True, dash_style=dash_style)
                        else:
                            pdraw.rectangle([pad, pad, pad + iw, pad + ih], outline=stroke_rgba, width=stroke_w)

            if not is_line:
                apply_outer_shadow(canvas, sp_pr, patch, x, y, w, h, pad, sx, rot_deg, theme_map)

            if abs(rot_deg) > 0.2:
                patch = patch.rotate(-rot_deg, resample=Image.Resampling.BICUBIC, expand=True)
                cx_t, cy_t = x + w * 0.5, y + h * 0.5
                canvas.alpha_composite(patch, (int(round(cx_t - patch.width * 0.5)), int(round(cy_t - patch.height * 0.5))))
            else:
                canvas.alpha_composite(patch, (int(round(x - pad)), int(round(y - pad))))

        txbody = sp.find(f"{P_NS}txBody")
        if txbody is not None:
            cnv = sp.find(f"{P_NS}nvSpPr/{P_NS}cNvPr")
            sp_name = cnv.attrib.get("name", "") if cnv is not None else ""
            has_frame = bool((fill_rgba is not None) or (grad_el is not None) or (stroke_rgba is not None and stroke_w > 0))
            draw_txbody(
                canvas,
                txbody,
                x,
                y,
                w,
                h,
                theme_map,
                rot_deg=rot_deg,
                audit_meta={"name": sp_name, "is_table": False, "has_frame": has_frame},
            )

    def render_pic(canvas, pic, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off=(0.0, 0.0, 1.0, 1.0)):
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

        raw_bytes = zf.read(target)
        im = None
        if target.lower().endswith(".emf"):
            im = render_emf_bytes(raw_bytes, w, h)
        if im is None:
            try:
                im = Image.open(io.BytesIO(raw_bytes)).convert("RGBA")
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
        if im.size != (w, h):
            im = im.resize((w, h), Image.Resampling.LANCZOS)

        # Honor <a:alphaModFix amt="..."/> image transparency
        amf = blip.find(f"{A_NS}alphaModFix")
        if amf is not None and "amt" in amf.attrib:
            try:
                amt = max(0.0, min(1.0, int(amf.attrib["amt"]) / 100000.0))
                if amt < 0.999:
                    im.putalpha(im.getchannel("A").point(lambda a: int(round(a * amt))))
            except Exception:
                pass

        # Clip geometry + optional border <a:ln> + optional drop shadow <a:outerShdw>
        prst_el = sp_pr.find(f"{A_NS}prstGeom")
        cust_el = sp_pr.find(f"{A_NS}custGeom")
        prst = prst_el.attrib.get("prst", "rect") if prst_el is not None else ("custGeom" if cust_el is not None else "rect")
        av_map = {}
        if prst_el is not None:
            for gd in prst_el.findall(f"{A_NS}avLst/{A_NS}gd"):
                m_v = re.search(r"val\s+(-?\d+)", gd.attrib.get("fmla", ""))
                if m_v:
                    av_map[gd.attrib.get("name", "")] = int(m_v.group(1))

        rad_rr = int(round(min(w, h) * min(0.5, max(0.0, av_map.get("adj", 16667) / 100000.0)))) if prst == "roundRect" else 0
        if prst in ("ellipse", "roundRect", "custGeom"):
            mask = Image.new("L", (w, h), 0)
            md = ImageDraw.Draw(mask)
            if prst == "ellipse":
                md.ellipse([0, 0, w, h], fill=255)
            elif prst == "roundRect":
                md.rounded_rectangle([0, 0, w, h], radius=max(2, rad_rr), fill=255)
            elif cust_el is not None:
                for pts, _ in extract_cust_geom_paths(cust_el, w, h):
                    if len(pts) >= 3:
                        md.polygon(pts, fill=255)
            im.putalpha(ImageChops.multiply(im.getchannel("A"), mask))

        ln_el = sp_pr.find(f"{A_NS}ln")
        stroke_rgba = None
        stroke_w = 0
        if ln_el is not None and ln_el.find(f"{A_NS}noFill") is None:
            stroke_rgba = resolve_clr(ln_el.find(f"{A_NS}solidFill"), theme_map)
            if stroke_rgba:
                stroke_w = max(1, int(round((int(ln_el.attrib.get("w", "12700")) / 9525.0) * sx)))

        pad = max(2, stroke_w + 2) if stroke_rgba else 0
        patch = Image.new("RGBA", (w + pad * 2, h + pad * 2), (0, 0, 0, 0))
        patch.alpha_composite(im, (pad, pad))
        if stroke_rgba and stroke_w > 0:
            pd_im = ImageDraw.Draw(patch)
            if prst == "ellipse":
                pd_im.ellipse([pad, pad, pad + w, pad + h], outline=stroke_rgba, width=stroke_w)
            elif prst == "roundRect":
                pd_im.rounded_rectangle([pad, pad, pad + w, pad + h], radius=max(2, rad_rr), outline=stroke_rgba, width=stroke_w)
            else:
                pd_im.rectangle([pad, pad, pad + w, pad + h], outline=stroke_rgba, width=stroke_w)

        apply_outer_shadow(canvas, sp_pr, patch, x, y, w, h, pad, sx, rot_deg, theme_map)

        if abs(rot_deg) > 0.2:
            patch = patch.rotate(-rot_deg, resample=Image.Resampling.BICUBIC, expand=True)
            canvas.alpha_composite(patch, (int(round(x + w * 0.5 - patch.width * 0.5)), int(round(y + h * 0.5 - patch.height * 0.5))))
        else:
            canvas.alpha_composite(patch, (int(round(x - pad)), int(round(y - pad))))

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
                    has_explicit_edges = tc_pr is not None and any(
                        tc_pr.find(f"{A_NS}{tag}") is not None for tag in ("lnL", "lnR", "lnT", "lnB")
                    )
                    if has_explicit_edges:
                        for etag, seg in [
                            ("lnL", [(cx, cy), (cx, cy + rh)]),
                            ("lnR", [(cx + cw, cy), (cx + cw, cy + rh)]),
                            ("lnT", [(cx, cy), (cx + cw, cy)]),
                            ("lnB", [(cx, cy + rh), (cx + cw, cy + rh)]),
                        ]:
                            el_b = tc_pr.find(f"{A_NS}{etag}")
                            if el_b is not None and el_b.find(f"{A_NS}noFill") is None:
                                bc = resolve_clr(el_b.find(f"{A_NS}solidFill"), theme_map)
                                if bc:
                                    bw_e = max(1, int(round(int(el_b.attrib.get("w", "12700")) / 9525.0)))
                                    draw.line(seg, fill=bc, width=bw_e)
                    else:
                        draw.rectangle([cx, cy, cx + cw, cy + rh], outline=(226, 232, 240, 255), width=1)
                    cell_insets = None
                    if tc_pr is not None:
                        c_l = int(tc_pr.attrib.get("marL", "91440")) / 9525.0
                        c_r = int(tc_pr.attrib.get("marR", "91440")) / 9525.0
                        c_t = int(tc_pr.attrib.get("marT", "45720")) / 9525.0
                        c_b = int(tc_pr.attrib.get("marB", "45720")) / 9525.0
                        cell_insets = (c_l, c_r, c_t, c_b)
                    draw_txbody(
                        canvas,
                        tc.find(f"{A_NS}txBody"),
                        cx,
                        cy,
                        cw,
                        rh,
                        theme_map,
                        audit_meta={
                            "name": f"table_r{ri_idx + 1}_c{ci_idx + 1}",
                            "is_table": True,
                            "has_frame": True,
                            "cell_insets": cell_insets,
                        },
                    )
                    cx += col_ws[ci_idx] if ci_idx < len(col_ws) else cw
                cy += rh
            return

        chart_el = gf.find(f".//{C_NS}chart")
        if chart_el is not None:
            rid = chart_el.attrib.get(f"{R_NS}id")
            if rid and rid in rels:
                cpart = posixpath.normpath(posixpath.join(slide_part_dir, rels[rid]))
                render_chart_to_canvas(canvas, zf, cpart, bx, by, bw, bh, theme_map)
                return

        # Fallback: OLE embedded object snapshot <p:oleObj><p:pic> (or inside <mc:AlternateContent>)
        ole_pic = gf.find(f".//{P_NS}oleObj/{P_NS}pic")
        if ole_pic is not None:
            render_pic(canvas, ole_pic, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off)

    def walk_tree(canvas, tree_el, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off=(0.0, 0.0, 1.0, 1.0), skip_placeholders=False, ph_box_map=None):
        if tree_el is None:
            return
        for child in list(tree_el):
            tag = child.tag.split("}")[-1]
            if tag == "AlternateContent":
                # Prefer <mc:Fallback> for maximum compatibility (OLE pic snapshots, standard shapes) or <mc:Choice>
                fb = child.find(f"{MC_NS}Fallback")
                ch = child.find(f"{MC_NS}Choice")
                branch = fb if (fb is not None and len(list(fb)) > 0) else ch
                if branch is not None:
                    walk_tree(canvas, branch, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off, skip_placeholders=skip_placeholders, ph_box_map=ph_box_map)
                continue
            if tag in ("sp", "cxnSp"):
                if skip_placeholders and child.find(f"{P_NS}nvSpPr/{P_NS}nvPr/{P_NS}ph") is not None:
                    continue
                render_shape(canvas, child, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off, ph_box_map=ph_box_map)
            elif tag == "pic":
                if skip_placeholders and child.find(f"{P_NS}nvPicPr/{P_NS}nvPr/{P_NS}ph") is not None:
                    continue
                render_pic(canvas, child, sx, sy, theme_map, zf, rels, slide_part_dir, tx_off)
            elif tag == "graphicFrame":
                if skip_placeholders and child.find(f"{P_NS}nvGraphicFramePr/{P_NS}nvPr/{P_NS}ph") is not None:
                    continue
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
                        nox = ox + gx * sx * gsx - chx * sx * nsx
                        noy = oy + gy * sy * gsy - chy * sy * nsy
                        sub_off = (nox, noy, nsx, nsy)
                walk_tree(canvas, child, sx, sy, theme_map, zf, rels, slide_part_dir, sub_off, skip_placeholders=skip_placeholders, ph_box_map=ph_box_map)

    def read_rels(zf, part_path):
        rels_path = posixpath.join(posixpath.dirname(part_path), "_rels", os.path.basename(part_path) + ".rels")
        rels = {}
        rel_types = {}
        if rels_path in zf.namelist():
            try:
                for rel in ET.fromstring(zf.read(rels_path)):
                    rid = rel.attrib.get("Id", "")
                    rels[rid] = rel.attrib.get("Target", "")
                    rel_types[rid] = rel.attrib.get("Type", "")
            except Exception:
                pass
        return rels, rel_types

    def apply_bg_to_canvas(canvas, root_el, part_dir, rels, theme_map, zf):
        bg_pr = root_el.find(f"{P_NS}cSld/{P_NS}bg/{P_NS}bgPr")
        if bg_pr is None:
            bg_ref = root_el.find(f"{P_NS}cSld/{P_NS}bg/{P_NS}bgRef")
            if bg_ref is not None:
                c = resolve_clr(bg_ref, theme_map)
                if c:
                    return Image.new("RGBA", (out_w, out_h), (c[0], c[1], c[2], 255)), True
            return canvas, False
        gs = bg_pr.find(f"{A_NS}gradFill")
        sf = bg_pr.find(f"{A_NS}solidFill")
        bf = bg_pr.find(f"{A_NS}blipFill")
        if gs is not None:
            return make_gradient_img(out_w, out_h, gs, theme_map), True
        if sf is not None:
            bgc = resolve_clr(sf, theme_map)
            if bgc:
                return Image.new("RGBA", (out_w, out_h), (bgc[0], bgc[1], bgc[2], 255)), True
        if bf is not None:
            bl = bf.find(f"{A_NS}blip")
            if bl is not None:
                rid = bl.attrib.get(f"{R_NS}embed")
                if rid in rels:
                    tp = posixpath.normpath(posixpath.join(part_dir, rels[rid]))
                    if tp in zf.namelist():
                        try:
                            raw_bg = zf.read(tp)
                            im_bg = render_emf_bytes(raw_bg, out_w, out_h) if tp.lower().endswith(".emf") else Image.open(io.BytesIO(raw_bg)).convert("RGBA")
                            if im_bg is not None:
                                return im_bg.resize((out_w, out_h), Image.Resampling.LANCZOS), True
                        except Exception:
                            pass
        return canvas, False

    def collect_ph_boxes(root_el, sx, sy, dest):
        if root_el is None:
            return
        for sp in root_el.findall(f".//{P_NS}sp"):
            ph = sp.find(f"{P_NS}nvSpPr/{P_NS}nvPr/{P_NS}ph")
            xfrm = sp.find(f"{P_NS}spPr/{A_NS}xfrm")
            if ph is None or xfrm is None:
                continue
            off = xfrm.find(f"{A_NS}off")
            ext = xfrm.find(f"{A_NS}ext")
            if off is None or ext is None:
                continue
            box = (
                (float(off.attrib.get("x", 0)) / 9525.0) * sx,
                (float(off.attrib.get("y", 0)) / 9525.0) * sy,
                max(1.0, (float(ext.attrib.get("cx", 0)) / 9525.0) * sx),
                max(1.0, (float(ext.attrib.get("cy", 0)) / 9525.0) * sy),
            )
            pt, pi = ph.attrib.get("type", ""), ph.attrib.get("idx", "")
            dest[(pt, pi)] = box
            if pt:
                dest.setdefault((pt, ""), box)
            if pi:
                dest.setdefault(("", pi), box)

    # ========================================================================
    # 6. Open PPTX, Resolve Theme & Slide Parts, Render 3-Layer Stack
    # ========================================================================
    png_files = []
    with zipfile.ZipFile(pptx_path, "r") as zf:
        theme_map = {
            "dk1": (15, 23, 42), "dk2": (30, 41, 59),
            "lt1": (255, 255, 255), "lt2": (248, 250, 252),
            "accent1": (225, 29, 72), "accent2": (37, 99, 235),
            "accent3": (16, 185, 129), "accent4": (245, 158, 11),
            "accent5": (99, 102, 241), "accent6": (236, 72, 153),
        }
        theme_parts = [n for n in zf.namelist() if re.match(r"^ppt/theme/theme\d+\.xml$", n)]
        if theme_parts:
            try:
                troot = ET.fromstring(zf.read(sorted(theme_parts)[0]))
                clr_sch = troot.find(f".//{A_NS}clrScheme")
                if clr_sch is not None:
                    for ch in list(clr_sch):
                        k = ch.tag.split("}")[-1]
                        c = resolve_clr(ch, theme_map)
                        if c:
                            theme_map[k] = c[:3]
            except Exception:
                pass

        slide_w_px, slide_h_px = 1280.0, 720.0
        slide_parts = []
        if "ppt/presentation.xml" in zf.namelist():
            proot = ET.fromstring(zf.read("ppt/presentation.xml"))
            sz_el = proot.find(f"{P_NS}sldSz")
            if sz_el is not None:
                slide_w_px = max(100.0, float(sz_el.attrib.get("cx", "12192000")) / 9525.0)
                slide_h_px = max(100.0, float(sz_el.attrib.get("cy", "6858000")) / 9525.0)
            prels, _ = read_rels(zf, "ppt/presentation.xml")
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
        xml_cache = {}

        def load_xml(part):
            if part not in xml_cache:
                xml_cache[part] = ET.fromstring(zf.read(part)) if part in zf.namelist() else None
            return xml_cache[part]

        want_slides = set(int(x) for x in cfg["slides"]) if cfg.get("slides") else None

        for idx, sp_path in enumerate(slide_parts, 1):
            if want_slides is not None and idx not in want_slides:
                continue
            sroot = load_xml(sp_path)
            if sroot is None:
                continue
            srels, srel_types = read_rels(zf, sp_path)
            s_dir = posixpath.dirname(sp_path)

            # Resolve slideLayout -> slideMaster chain
            layout_path = None
            for rid, rtype in srel_types.items():
                if rtype.endswith("/slideLayout") and rid in srels:
                    layout_path = posixpath.normpath(posixpath.join(s_dir, srels[rid]))
                    break
            lroot = load_xml(layout_path) if layout_path else None
            lrels, lrel_types = read_rels(zf, layout_path) if layout_path else ({}, {})
            l_dir = posixpath.dirname(layout_path) if layout_path else ""

            master_path = None
            for rid, rtype in lrel_types.items():
                if rtype.endswith("/slideMaster") and rid in lrels:
                    master_path = posixpath.normpath(posixpath.join(l_dir, lrels[rid]))
                    break
            mroot = load_xml(master_path) if master_path else None
            mrels, _ = read_rels(zf, master_path) if master_path else ({}, {})
            m_dir = posixpath.dirname(master_path) if master_path else ""

            # 1) Inherited background cascade: slide -> layout -> master -> white
            canvas = Image.new("RGBA", (out_w, out_h), (255, 255, 255, 255))
            canvas, got_bg = apply_bg_to_canvas(canvas, sroot, s_dir, srels, theme_map, zf)
            if not got_bg and lroot is not None:
                canvas, got_bg = apply_bg_to_canvas(canvas, lroot, l_dir, lrels, theme_map, zf)
            if not got_bg and mroot is not None:
                canvas, got_bg = apply_bg_to_canvas(canvas, mroot, m_dir, mrels, theme_map, zf)

            # 2) Non-placeholder decorative chrome from slideMaster -> slideLayout (respecting showMasterSp="0")
            slide_show_master = sroot.attrib.get("showMasterSp", "1") != "0"
            layout_show_master = (lroot.attrib.get("showMasterSp", "1") != "0") if lroot is not None else True
            ph_box_map = {}
            if mroot is not None:
                collect_ph_boxes(mroot, sx, sy, ph_box_map)
                if slide_show_master and layout_show_master:
                    walk_tree(canvas, mroot.find(f"{P_NS}cSld/{P_NS}spTree"), sx, sy, theme_map, zf, mrels, m_dir, skip_placeholders=True)
            if lroot is not None:
                collect_ph_boxes(lroot, sx, sy, ph_box_map)
                if slide_show_master:
                    walk_tree(canvas, lroot.find(f"{P_NS}cSld/{P_NS}spTree"), sx, sy, theme_map, zf, lrels, l_dir, skip_placeholders=True)

            # 3) Slide foreground elements (enable L3 pixel audit strictly on foreground slide elements)
            audit_state["slide"] = idx
            audit_state["active"] = audit_state["enabled"]
            walk_tree(canvas, sroot.find(f"{P_NS}cSld/{P_NS}spTree"), sx, sy, theme_map, zf, srels, s_dir, ph_box_map=ph_box_map)
            audit_state["active"] = False

            out_png = os.path.join(out_dir, f"{stem}-{idx}.png")
            canvas.convert("RGB").save(out_png, format="PNG")
            png_files.append(out_png)

    res = {"renderer": "ooxml-preview", "slideCount": len(png_files), "pngFiles": png_files}
    if pixel_audit_enabled:
        p_issues = audit_state["issues"]
        res["pixelAudit"] = {
            "failCount": sum(1 for i in p_issues if i.get("severity") == "fail"),
            "warnCount": sum(1 for i in p_issues if i.get("severity") == "warn"),
            "issues": p_issues,
        }
    return res
