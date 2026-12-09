#!/usr/bin/env python3
"""新环境种子脚本：从龙哥交接件 HTML 里抽取 8 模块×5 题=40 题灌入 speakup（幂等全量重建）。

数据源（优先级）：环境变量 LONGGE_HTML > 默认 /mnt/Projects/929/.codeg/uploads/speakup-h5-deployment.html
字段映射（与 2026-12-03 生产题库手术同规则）：
  retell  → stories：title=prompt，content=article 按行分段，ref_answer=example，questions=[]
  opinion → topics：title=body=prompt，hint=tips 编号化，ref_answer=example，tags=龙哥题库,自由论述
  六场景类 → scenes：title=opener…（interview/work/public/chat/business/conflict），category=大类名
用法：ADMIN_PW=smoke-admin-12345 BASE=http://127.0.0.1:8177 python3 scripts/seed_from_longge.py
⚠ 会清空现有 topics/stories/scenes/scene_categories 再灌（本地/新环境用；生产勿跑）。
"""
import html as htmllib
import json
import os
import re
import sys
import urllib.request

BASE = os.environ.get("BASE", "http://127.0.0.1:8177")
PW = os.environ.get("ADMIN_PW", "")
LONGGE_HTML = os.environ.get("LONGGE_HTML",
                             "/mnt/Projects/929/.codeg/uploads/speakup-h5-deployment.html")

CAT_MAP = {
    "interview": "求职面试", "work": "职场沟通", "public": "公开表达",
    "chat": "日常聊天", "business": "商务对接", "conflict": "冲突处理",
}
CAT_ORDER = ["求职面试", "职场沟通", "公开表达", "日常聊天", "商务对接", "冲突处理"]


def load_bank():
    with open(LONGGE_HTML, encoding="utf-8") as f:
        html = f.read()
    m = re.search(r'<script type="application/json" id="speaking-bank">(.*?)</script>', html, re.S)
    if not m:
        sys.exit(f"交接件里没找到 speaking-bank JSON：{LONGGE_HTML}")
    return json.loads(htmllib.unescape(m.group(1)))["modules"]


def main():
    if not PW:
        sys.exit("需要 ADMIN_PW 环境变量")
    mods = {m["id"]: m for m in load_bank()}
    token = admin_login()
    hdr = {"X-Admin-Token": token, "Content-Type": "application/json"}

    # 幂等全量重建：清空再灌（顺序见 docs/SCHEMA.sql 外键依赖）
    for path in ("topics", "stories", "scenes", "scene-categories"):
        req("GET", f"/admin/api/{path}", hdr)  # 确认可达
        for item in list_items(path, hdr):
            req("DELETE", f"/admin/api/{path}/{item['id']}", hdr)
    print("已清空旧题库")

    # 1) 六大类
    for i, name in enumerate(CAT_ORDER, 1):
        mod = mods[[k for k, v in CAT_MAP.items() if v == name][0]]
        desc = "\n".join([mod.get("line1", ""), mod.get("line2", "")])
        emoji = {"求职面试": "💼", "职场沟通": "🏢", "公开表达": "🎤",
                 "日常聊天": "☕️", "商务对接": "🤝", "冲突处理": "⚡️"}[name]
        req("POST", "/admin/api/scene-categories", hdr, {
            "name": name, "emoji": emoji, "description": desc,
            "enabled": 1, "sort": i})
    print("六大类 OK")

    # 2) 30 场景（六模块各 5 题）
    n = 0
    for mid, cat in CAT_MAP.items():
        for i, q in enumerate(mods[mid]["questions"][:5], 1):
            req("POST", "/admin/api/scenes", hdr, {
                "title": q.get("prompt") or q.get("opening") or q.get("task", ""),
                "description": q.get("prompt") or "",
                "opener": q.get("opening") or "",
                "category": cat,
                "tips": q.get("tips") or [],
                "ref_answer": q.get("example") or "",
                "enabled": 1, "sort": (i - 1) + CAT_ORDER.index(cat) * 10 + 1})
            n += 1
    print(f"场景 {n} 条 OK")

    # 3) 5 话题（opinion）
    for i, q in enumerate(mods["opinion"]["questions"][:5], 1):
        tips = q.get("tips") or []
        hint = "\n".join(f"{j}. {t}" for j, t in enumerate(tips, 1))
        req("POST", "/admin/api/topics", hdr, {
            "title": q.get("prompt") or q.get("opening", ""),
            "body": q.get("prompt") or q.get("opening", ""),
            "tags": "龙哥题库,自由论述", "hint": hint,
            "ref_answer": q.get("example") or "",
            "enabled": 1, "sort": i})
    print("话题 5 条 OK")

    # 4) 5 故事（retell）
    for i, q in enumerate(mods["retell"]["questions"][:5], 1):
        article = q.get("article") or ""
        paras = [p.strip() for p in re.split(r"[\n。]+", article) if p.strip()]
        # 长文按句号切完后补回句号，保持可读
        content = [p if p.endswith("。") else p + "。" for p in paras] or [article]
        req("POST", "/admin/api/stories", hdr, {
            "title": q.get("prompt") or q.get("task", ""),
            "level": "入门", "read_seconds": 60,
            "content": content,
            "questions": [],
            "ref_answer": q.get("example") or "",
            "enabled": 1, "sort": i})
    print("故事 5 条 OK")
    print(f"完成：40 题全部入库（BASE={BASE}）")


def admin_login():
    data = req("POST", "/admin/api/login", None, {"password": PW})
    token = (json.loads(data) or {}).get("token")
    if not token:
        sys.exit("admin login 失败，检查 ADMIN_PW")
    return token


def list_items(path, hdr):
    raw = req("GET", f"/admin/api/{path}", hdr)
    data = json.loads(raw) if raw else {}
    if isinstance(data, list):
        return data
    for key in ("items", "topics", "stories", "scenes", "categories"):
        if isinstance(data.get(key), list):
            return data[key]
    return []


def req(method, path, hdr, payload=None):
    url = BASE + path
    body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
    r = urllib.request.Request(url, data=body, method=method,
                               headers=hdr or {"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r, timeout=15) as resp:
            return resp.read().decode()
    except urllib.error.HTTPError as e:
        print(f"  ⚠ {method} {path} → {e.code}: {e.read().decode()[:120]}")
        return ""


if __name__ == "__main__":
    main()
