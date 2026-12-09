#!/usr/bin/env python3
# Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
# Lossless PDF embedded RGBA asset extractor (xref + smask alpha reconstruction + 1280x720 coordinate mapping).

import hashlib
import io
import json
import os


def _bbox_overlap_min(a, b):
    ix0 = max(a[0], b[0])
    iy0 = max(a[1], b[1])
    ix1 = min(a[2], b[2])
    iy1 = min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area_a = max(1e-6, (a[2] - a[0]) * (a[3] - a[1]))
    area_b = max(1e-6, (b[2] - b[0]) * (b[3] - b[1]))
    return inter / min(area_a, area_b)


def extract_pdf_assets(cfg):
    """
    Losslessly extracts embedded RGBA bitmap assets (preserving xref + smask alpha channels) from specified PDF pages
    into `outDir` alongside an `assets_manifest.json` mapped to 1280x720 canvas coordinates, so Phase-1 rebuild scripts
    can reuse authentic brand graphics/illustrations/device mockups without opaque cropping or crude redraws.
    """
    from PIL import Image

    try:
        import fitz
    except Exception:
        return {"available": False, "error": "PyMuPDF (fitz) is not installed"}

    pdf_path = cfg["pdfPath"]
    pages_req = cfg.get("pages") or []
    out_dir = cfg["outDir"]
    os.makedirs(out_dir, exist_ok=True)

    doc = fitz.open(pdf_path)
    total_pages = len(doc)
    if not pages_req:
        pages_req = list(range(1, total_pages + 1))

    sha_to_file = {}
    out_pages = []
    total_assets = 0

    for pno in pages_req:
        if pno < 1 or pno > total_pages:
            continue
        page = doc[pno - 1]
        pw = max(1.0, float(page.rect.width))
        ph = max(1.0, float(page.rect.height))
        sx = 1280.0 / pw
        sy = 720.0 / ph

        text_boxes = []
        try:
            td = page.get_text("dict")
            for blk in td.get("blocks", []):
                if blk.get("type") != 0:
                    continue
                bx0, by0, bx1, by1 = blk.get("bbox", (0, 0, 0, 0))
                txt = "".join(
                    sp.get("text", "")
                    for ln in blk.get("lines", [])
                    for sp in ln.get("spans", [])
                ).strip()
                if txt:
                    text_boxes.append((bx0 * sx, by0 * sy, bx1 * sx, by1 * sy))
        except Exception:
            pass

        page_assets = []
        seen_entries = set()
        img_tuples = page.get_images(full=True)
        for tup in img_tuples:
            xref = int(tup[0])
            smask = int(tup[1]) if len(tup) > 1 else 0
            try:
                rects = page.get_image_rects(xref)
            except Exception:
                rects = []
            if not rects:
                continue

            try:
                base_pix = fitz.Pixmap(doc, xref)
                if smask > 0:
                    mask_pix = fitz.Pixmap(doc, smask)
                    if base_pix.n - base_pix.alpha >= 4 or base_pix.n == 1:
                        base_pix = fitz.Pixmap(fitz.csRGB, base_pix)
                    if base_pix.alpha:
                        base_pix = fitz.Pixmap(base_pix, 0)
                    pix = fitz.Pixmap(base_pix, mask_pix)
                else:
                    pix = base_pix
                    if pix.n - pix.alpha >= 4:
                        pix = fitz.Pixmap(fitz.csRGB, pix)
                src_w, src_h = int(pix.width), int(pix.height)
                if src_w < 24 or src_h < 24:
                    continue
                png_bytes = pix.tobytes("png")
            except Exception:
                continue

            digest = hashlib.sha256(png_bytes).hexdigest()
            has_alpha = bool(smask > 0 or pix.alpha)
            has_transparent_px = False
            if has_alpha:
                try:
                    im_probe = Image.open(io.BytesIO(png_bytes)).convert("RGBA")
                    extrema = im_probe.getchannel("A").getextrema()
                    has_transparent_px = bool(extrema and extrema[0] < 250)
                except Exception:
                    has_transparent_px = False

            for rect in rects:
                x0 = max(0.0, float(rect.x0) * sx)
                y0 = max(0.0, float(rect.y0) * sy)
                x1 = min(1280.0, float(rect.x1) * sx)
                y1 = min(720.0, float(rect.y1) * sy)
                bw = round(x1 - x0, 1)
                bh = round(y1 - y0, 1)
                if bw < 18.0 or bh < 18.0:
                    continue
                dedup_key = (digest[:16], round(x0), round(y0), round(bw), round(bh))
                if dedup_key in seen_entries:
                    continue
                seen_entries.add(dedup_key)

                saved_path = sha_to_file.get(digest)
                if not saved_path:
                    fname = f"p{pno:02d}_asset_{len(page_assets) + 1:02d}_x{xref}.png"
                    saved_path = os.path.join(out_dir, fname)
                    with open(saved_path, "wb") as fh:
                        fh.write(png_bytes)
                    sha_to_file[digest] = saved_path

                ib = (x0, y0, x1, y1)
                text_overlap = any(_bbox_overlap_min(ib, tb) >= 0.30 for tb in text_boxes)
                is_full_bleed = bool(bw >= 1200.0 and bh >= 650.0)
                page_assets.append({
                    "page": pno,
                    "xref": xref,
                    "smask": smask,
                    "x": round(x0, 1),
                    "y": round(y0, 1),
                    "w": bw,
                    "h": bh,
                    "srcW": src_w,
                    "srcH": src_h,
                    "hasAlpha": has_alpha,
                    "hasTransparentPixels": has_transparent_px,
                    "isFullBleed": is_full_bleed,
                    "hasTextOverlap": text_overlap,
                    "sha256": digest[:16],
                    "path": saved_path,
                })
                total_assets += 1

        out_pages.append({"page": pno, "assetCount": len(page_assets), "assets": page_assets})

    manifest = {
        "schema": "yuanmou.pdf.rebuild.assets/v1",
        "pdfPath": os.path.abspath(pdf_path),
        "outDir": os.path.abspath(out_dir),
        "uniqueFiles": len(sha_to_file),
        "totalPlacements": total_assets,
        "pages": out_pages,
    }
    manifest_path = os.path.join(out_dir, "assets_manifest.json")
    with open(manifest_path, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
    return {
        "available": True,
        "outDir": os.path.abspath(out_dir),
        "manifestPath": manifest_path,
        "uniqueFiles": len(sha_to_file),
        "totalPlacements": total_assets,
        "pages": out_pages,
    }
