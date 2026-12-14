// Copyright (c) 2026 渊眸策略 (Yuanmou Strategy). Licensed under the Apache License, Version 2.0 (SPDX-License-Identifier: Apache-2.0).
/**
 * Pure shared-layout grouping rules (100% browser-isomorphic, zero Node deps).
 * Shared by M2 Art Direction (selection board merging) and M3 Capsule Workers (shared layout owner).
 */

/**
 * Assign `sharedLayoutGroup` ONLY for:
 *   1. >=2 `pageType === 'section'` divider pages.
 *   2. >=2 consecutive Demo pages (`pageRole === '内容示例'` or identical `demoGroup`)
 *      with matching `imageSlotsNeeded` & `imageOrientation`.
 * Normal insight/strategy/execution pages are NEVER grouped.
 *
 * @param {Array<Record<string, any>>} pages
 * @returns {Array<Record<string, any>>}
 */
export function assignSharedLayoutGroups(pages) {
  const out = (Array.isArray(pages) ? pages : []).map((p) => ({ ...p }));

  // 1) Section divider pages
  const sectionIdxs = [];
  for (let i = 0; i < out.length; i++) {
    if (String(out[i].pageType || '').toLowerCase() === 'section') sectionIdxs.push(i);
  }
  if (sectionIdxs.length >= 2) {
    const members = sectionIdxs.map((i) => out[i].pageId || `p${String(out[i].slideIndex).padStart(2, '0')}`);
    for (let k = 0; k < sectionIdxs.length; k++) {
      const p = out[sectionIdxs[k]];
      p.sharedLayoutGroup = 'grp_section';
      p.sharedGroupLabel = '章节过渡页统一版式';
      p.sharedGroupMembers = members;
      p.isSharedGroupLead = k === 0;
    }
  }

  // 2) Consecutive same-aspect Demo pages (`pageRole === '内容示例'` or explicit `demoGroup`)
  const isDemoPage = (p) => String(p.pageRole || '').trim() === '内容示例' || Boolean(p.demoGroup);
  const demoKey = (p) => {
    const dg = p.demoGroup ? `dg:${p.demoGroup}` : 'role:demo';
    const imgs = p.imageSlotsNeeded ?? p.targetImages ?? 0;
    const orient = String(p.imageOrientation || 'any').toLowerCase();
    return `${dg}|imgs:${imgs}|orient:${orient}`;
  };

  let i = 0;
  while (i < out.length) {
    if (!isDemoPage(out[i]) || out[i].sharedLayoutGroup) {
      i++;
      continue;
    }
    const key = demoKey(out[i]);
    let j = i + 1;
    while (j < out.length && isDemoPage(out[j]) && !out[j].sharedLayoutGroup && demoKey(out[j]) === key) {
      j++;
    }
    if (j - i >= 2) {
      const groupId = `grp_demo_${out[i].slideIndex}_${out[j - 1].slideIndex}`;
      const members = [];
      for (let k = i; k < j; k++) {
        members.push(out[k].pageId || `p${String(out[k].slideIndex).padStart(2, '0')}`);
      }
      for (let k = i; k < j; k++) {
        out[k].sharedLayoutGroup = groupId;
        out[k].sharedGroupLabel = '连续 Demo 统一版式';
        out[k].sharedGroupMembers = members;
        out[k].isSharedGroupLead = k === i;
      }
    }
    i = j;
  }
  return out;
}
