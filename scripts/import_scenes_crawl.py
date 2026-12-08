#!/usr/bin/env python3
"""把 ADB 爬取的场景题库（/root/miniprogram-re/crawl/scenes.json）灌进 speakup（幂等，走 admin API）。

字段映射：
  no/title/subcat/desc/opener/steps/notes/duration -> scenes(title/description/opener/tips)
  tips = steps + 方法论 note + 建议时长（去掉静态样板句）
  sort = 类目序号*1000 + 题号，排在旧种子场景（sort<100）之后
幂等：按 title 全局去重；跨类目重名时标题加「类目·」前缀。

用法：ADMIN_PW=$(cat /opt/speakup/admin_password.txt) python3 scripts/import_scenes_crawl.py [--dry]
"""
import json
import os
import re
import sys
import urllib.request

BASE = os.environ.get("BASE", "http://127.0.0.1:8090")
PW = os.environ.get("ADMIN_PW", "")
SRC = os.environ.get("SRC", "/root/miniprogram-re/crawl/scenes.json")
CATS = ["日常聊天", "职场沟通", "冲突处理", "公开表达", "商务对接", "求职面试"]
BOILER = ("以上是思路提示", "只要把这件事说清楚", "不需要逐字背诵", "换个顺序")


def req(method, path, token=None, payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    if token:
        r.add_header("X-Admin-Token", token)
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            return json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        print(f"  !! {method} {path} -> {e.code}: {e.read().decode()[:200]}")
        return {}


def clean_tips(rec):
    tips = [s.strip() for s in rec.get("steps") or [] if s.strip()]
    # notes = 提示句样板 + 方法论段落，去掉样板留方法论
    strat = "".join(n.strip() for n in rec.get("notes") or [])
    strat = re.sub(r"^以上是思路提示[^。]*。", "", strat).strip()
    strat = strat.replace("只要把这件事说清楚都可以。", "").strip()
    strat = re.sub(r"建议时长.*$", "", strat).strip()
    if strat and strat not in "".join(tips):
        tips.append(strat)
    dur = (rec.get("duration") or "").strip()
    if dur.startswith("建议时长") and dur not in tips:
        tips.append(dur)
    return [t for t in tips if t]


def main():
    dry = "--dry" in sys.argv
    tok = req("POST", "/admin/api/login", payload={"password": PW}).get("token")
    if not tok:
        print("admin login 失败")
        sys.exit(1)
    data = json.load(open(SRC))
    exist = req("GET", "/admin/api/scenes", token=tok).get("scenes", [])
    by_title = {}
    for s in exist:
        by_title.setdefault(s.get("title") or "", s)
    added = skipped = renamed = 0
    for ci, cat in enumerate(CATS, 1):
        det = (data.get(cat) or {}).get("details") or {}
        items = sorted(det.values(), key=lambda d: d.get("no") or 0)
        for rec in items:
            title = (rec.get("title") or "").strip()
            desc = (rec.get("desc") or "").strip()
            opener = (rec.get("opener") or "").strip()
            if not title or not desc:
                skipped += 1
                continue
            if title in by_title:
                old_cat = (by_title[title].get("category") or "")
                if old_cat == cat:
                    skipped += 1
                    continue
                title2 = f"{cat}·{title}"
                if title2 in by_title:
                    skipped += 1
                    continue
                title = title2
                renamed += 1
            payload = {
                "title": title,
                "description": desc,
                "opener": opener,
                "category": cat,
                "tips": json.dumps(clean_tips(rec), ensure_ascii=False),
                "enabled": 1,
                "sort": ci * 1000 + (rec.get("no") or 0),
            }
            if dry:
                print(f"[dry] {cat} #{rec.get('no')} {title} | tips {len(payload['tips'])}字")
                added += 1
                continue
            d = req("POST", "/admin/api/scenes", token=tok, payload=payload)
            if d:
                by_title[title] = d.get("scene") or {"id": -1}
                added += 1
            else:
                skipped += 1
        print(f"{cat}: 完成（累计新增 {added}）")
    print(f"场景导入完成：新增 {added}，跳过(重复/缺字) {skipped}（原有 {len(exist)}）")


if __name__ == "__main__":
    main()
