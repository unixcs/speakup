#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
import_bank.py · 网站题库一键导入（PRD v2 批4，2026-12-08 拍板1「换血」）

数据源：网站快照内嵌 <script id="speaking-bank"> JSON（9 库 811 题）：
  daily(11)  → topics（挂「今日推荐」类目）+ daily_pool 专属题池（随机抽题/换题不串）
  opinion(100) → topics（挂「自由论述」类目，随机话题库）
  retell(100)  → stories（5 个故事库小类目，reading_seconds 取 retellSettings）
  interview/work/public/chat/business/conflict(600) → scenes（6 大类 + 各自小类目）

用法：
  python3 tools/import_bank.py speaking-bank.json /path/to/speakup.db            # 幂等导入（已导入则要求 --wipe）
  python3 tools/import_bank.py speaking-bank.json db --wipe                     # 清掉上次导入后重导
  python3 tools/import_bank.py speaking-bank.json db --deactivate-legacy        # 额外：下架旧题（拍板1：下架不删）

注意：
- 需要库已建表（先启动过一次 server 完成 migrations；categories/parent_id 需 v8/v9）。
- 导入内容 category_id 全部落在脚本创建的类目上，旧题不受影响；--wipe 只清上次导入，不动手工数据。
- 运行前请备份数据库（cp db db.bak-$(date +%s)）。
"""
import argparse
import datetime
import json
import sqlite3
import sys

TOPIC_CATS = [("自由论述", "随机话题库（网站 opinion 100 题）"), ("今日推荐", "今日推荐专属题库（网站 daily 11 题）")]


def first_sentence(text, limit=30):
    """取正文第一句当展示标题（与 stories 页 briefOf 摘要逻辑互补），超长截断。"""
    t = (text or "").strip().replace("\n", "")
    for sep in ["。", "！", "？", ".", "!", "?"]:
        idx = t.find(sep)
        if idx > 0:
            t = t[: idx + 1]
            break
    t = t.strip()
    if len(t) > limit:
        t = t[: limit - 1] + "…"
    return t


def join_tips(tips):
    return "；".join([str(x).strip() for x in (tips or []) if str(x).strip()])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bank", help="speaking-bank.json 路径")
    ap.add_argument("db", help="SQLite 数据库路径（server DATA_DIR 下的 speakup.db）")
    ap.add_argument("--wipe", action="store_true", help="清掉上次导入的内容与类目后重导")
    ap.add_argument("--deactivate-legacy", action="store_true", help="下架所有非本次导入的旧题（enabled=0，不删）")
    ap.add_argument("--dry-run", action="store_true", help="只打印计划，不写库")
    args = ap.parse_args()

    bank = json.load(open(args.bank, encoding="utf-8"))
    modules = {m["id"]: m for m in bank["modules"]}
    retell_settings = bank.get("retellSettings") or {}
    read_seconds = int(retell_settings.get("reading_seconds") or 60)

    con = sqlite3.connect(args.db)
    con.row_factory = sqlite3.Row
    cur = con.cursor()
    # 前置检查：migrations 是否到位
    cols = {r[1] for r in cur.execute("PRAGMA table_info(categories)")}
    if not cols:
        sys.exit("✗ 数据库还没有 categories 表：请先启动一次 server 完成 migrations（v8/v9）")
    if "parent_id" not in cols:
        sys.exit("✗ categories 缺 parent_id 列（v9 未跑）：请先用新版本 server 启动一次")

    # —— 收集本次要写的类目与内容 ——
    plan = {"topics": 0, "stories": 0, "scenes": 0, "pool": 0, "categories": 0}
    cat_rows = []  # (module, name, emoji, description, parent_id, sort)
    topic_rows, story_rows, scene_rows, pool_ids = [], [], [], []

    def add_cat(module, name, emoji, desc, parent_id, sort):
        cat_rows.append((module, name, emoji, desc, parent_id, sort))

    # 话题库：自由论述（opinion）+ 今日推荐（daily）
    topic_cat_id = {}
    for i, (name, desc) in enumerate(TOPIC_CATS):
        add_cat("topic", name, "", desc, 0, i)
    for q in modules["opinion"]["questions"]:
        topic_rows.append(("自由论述", q))
    for q in modules["daily"]["questions"]:
        topic_rows.append(("今日推荐", q))

    # 故事库：retell 5 小类目（库级）
    story_cat_by_site = {}
    for i, c in enumerate(modules["retell"].get("categories") or []):
        add_cat("story", c["name"], "", "故事库小类目（网站 retell）", 0, i)
        story_cat_by_site[c["id"]] = c["name"]

    # 场景库：6 大类 + 各自小类目
    scene_root_by_site = {}
    scene_sub_by_site = {}
    order = 0
    for mid in ["interview", "work", "public", "chat", "business", "conflict"]:
        m = modules.get(mid)
        if not m:
            continue
        add_cat("scene", m["title"], "", "场景大类（网站 %s）" % mid, 0, order)
        scene_root_by_site[mid] = m["title"]
        order += 1
        for j, c in enumerate(m.get("categories") or []):
            add_cat("scene", c["name"], "", "%s · 小类目" % m["title"], m["title"], j)
            scene_sub_by_site[c["id"]] = (m["title"], c["name"])

    for q in modules["retell"]["questions"]:
        story_rows.append(q)
    for mid in ["interview", "work", "public", "chat", "business", "conflict"]:
        for q in modules[mid]["questions"]:
            scene_rows.append((mid, q))

    plan["categories"] = len(cat_rows)
    plan["topics"] = len(topic_rows)
    plan["stories"] = len(story_rows)
    plan["scenes"] = len(scene_rows)

    if args.dry_run:
        print("dry-run 计划：", plan)
        con.close()
        return

    # —— wipe：清上次导入（只动脚本管理的类目，不碰手工数据） ——
    managed_names = [n for n, _ in TOPIC_CATS] + \
        [c["name"] for c in modules["retell"].get("categories") or []] + \
        [modules[mid]["title"] for mid in scene_root_by_site] + \
        [name for (_mid, name) in scene_sub_by_site.values()]
    managed_names = list(dict.fromkeys(managed_names))
    if args.wipe:
        qmarks = ",".join("?" * len(managed_names))
        ids = [r[0] for r in cur.execute(
            "SELECT id FROM categories WHERE (module='topic' OR module='story' OR module='scene') AND name IN (%s)" % qmarks,
            managed_names)]
        if ids:
            iq = ",".join("?" * len(ids))
            cur.execute("DELETE FROM daily_pool WHERE module='topic' AND ref_id IN (SELECT id FROM topics WHERE category_id IN (%s))" % iq, ids)
            cur.execute("DELETE FROM topics WHERE category_id IN (%s)" % iq, ids)
            cur.execute("DELETE FROM stories WHERE category_id IN (%s)" % iq, ids)
            cur.execute("DELETE FROM scenes WHERE category_id IN (%s) OR sub_category_id IN (%s)" % (iq, iq), ids + ids)
            cur.execute("DELETE FROM categories WHERE id IN (%s)" % iq, ids)
            print("wipe：清掉上次导入 %d 个类目及其内容" % len(ids))

    # —— 写类目（两级：先库级再子级） ——
    now = datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    cat_id = {}  # (module, name) → id
    for module, name, emoji, desc, parent_ref, sort in cat_rows:
        parent_id = 0
        if parent_ref:
            parent_id = cat_id[("scene", parent_ref)]
        row = cur.execute("SELECT id FROM categories WHERE module=? AND name=?", (module, name)).fetchone()
        if row:
            cid = row[0]
            cur.execute("UPDATE categories SET emoji=?, description=?, parent_id=?, sort=?, enabled=1 WHERE id=?",
                        (emoji, desc, parent_id, sort, cid))
        else:
            cur.execute(
                "INSERT INTO categories (module, name, emoji, description, parent_id, sort, enabled, created_at)"
                " VALUES (?,?,?,?,?,?,1,?)", (module, name, emoji, desc, parent_id, sort, now))
            cid = cur.lastrowid
        cat_id[(module, name)] = cid

    # —— topics：opinion + daily ——
    for cat_name, q in topic_rows:
        opening = (q.get("opening") or "").strip()
        prompt = (q.get("prompt") or opening).strip()
        body = opening if opening and opening != prompt else ""
        cur.execute(
            "INSERT INTO topics (title, body, tags, hint, ref_answer, category_id, enabled, sort, created_at)"
            " VALUES (?,?,?,?,?,?,1,?,?)",
            (prompt, body, (q.get("topic") or "").strip(), join_tips(q.get("tips")),
             (q.get("example") or "").strip(), cat_id[("topic", cat_name)], int(q.get("index") or 0), now))
        if cat_name == "今日推荐":
            pool_ids.append(cur.lastrowid)

    # —— stories：retell ——
    for q in story_rows:
        article = (q.get("article") or "").strip()
        if not article:
            continue
        topic_name = story_cat_by_site.get(q.get("categoryId") or "", "日常沟通")
        title = first_sentence(article) or ("%s · 第%s篇" % (topic_name, q.get("index")))
        cur.execute(
            "INSERT INTO stories (title, level, read_seconds, content, questions, ref_answer, category_id, enabled, sort, created_at)"
            " VALUES (?,?,?,?,?,?,?,1,?,?)",
            (title, "入门", read_seconds, json.dumps([article], ensure_ascii=False),
             json.dumps(q.get("tips") or [], ensure_ascii=False),
             (q.get("example") or "").strip(), cat_id[("story", topic_name)], int(q.get("index") or 0), now))

    # —— scenes：6 大类 600 题 ——
    for mid, q in scene_rows:
        root_name = scene_root_by_site[mid]
        sub_name = scene_sub_by_site.get(q.get("categoryId") or "", (None, None))[1]
        opening = (q.get("opening") or "").strip()
        prompt = (q.get("prompt") or opening).strip()
        cur.execute(
            "INSERT INTO scenes (title, description, opener, tips, ref_answer, category, category_id, sub_category_id, enabled, sort, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,1,?,?)",
            (opening[:60] or prompt[:60], prompt, opening,
             json.dumps(q.get("tips") or [], ensure_ascii=False),
             (q.get("example") or "").strip(), root_name,
             cat_id[("scene", root_name)],
             cat_id[("scene", sub_name)] if sub_name else 0,
             int(q.get("index") or 0), now))

    # —— daily_pool：今日推荐 11 题 ——
    cur.execute("DELETE FROM daily_pool WHERE module='topic' AND ref_id NOT IN (SELECT id FROM topics WHERE enabled=1)")
    for rid in pool_ids:
        cur.execute("INSERT OR IGNORE INTO daily_pool (module, ref_id, created_at) VALUES ('topic', ?, ?)", (rid, now))

    # —— 下架旧题（拍板1：下架不删） ——
    legacy = {"topics": 0, "stories": 0, "scenes": 0}
    if args.deactivate_legacy:
        new_topic_cats = ",".join(str(cat_id[("topic", n)]) for n, _ in TOPIC_CATS)
        new_story_cats = ",".join(str(v) for (m, _n), v in cat_id.items() if m == "story")
        new_scene_roots = ",".join(str(cat_id[("scene", mid_title)]) for mid_title in scene_root_by_site.values())
        legacy["topics"] = cur.execute(
            "UPDATE topics SET enabled=0 WHERE category_id=0 OR category_id NOT IN (%s)" % new_topic_cats).rowcount
        legacy["stories"] = cur.execute(
            "UPDATE stories SET enabled=0 WHERE category_id=0 OR category_id NOT IN (%s)" % new_story_cats).rowcount
        legacy["scenes"] = cur.execute(
            "UPDATE scenes SET enabled=0 WHERE (category_id=0 OR category_id NOT IN (%s)) OR (sub_category_id>0 AND sub_category_id NOT IN (SELECT id FROM categories WHERE module='scene' AND parent_id>0))" % new_scene_roots).rowcount

    # —— 导入戳（settings） ——
    stamp = json.dumps({
        "version": bank.get("version"),
        "imported_at": now,
        "counts": plan,
        "legacy_disabled": legacy,
        "source": "speaking-bank",
    }, ensure_ascii=False)
    cur.execute("INSERT INTO settings (key, value) VALUES ('bank_import', ?)"
                " ON CONFLICT(key) DO UPDATE SET value=excluded.value", (stamp,))

    con.commit()
    print("✅ 导入完成：", plan)
    if args.deactivate_legacy:
        print("下架旧题：", legacy)
    print("类目：话题 %s；故事 %s；场景 %s" % (
        {n: cat_id[('topic', n)] for n, _ in TOPIC_CATS},
        {n: cat_id[('story', n)] for n in story_cat_by_site.values()},
        {n: cat_id[('scene', n)] for n in scene_root_by_site.values()}))
    con.close()


if __name__ == "__main__":
    main()
