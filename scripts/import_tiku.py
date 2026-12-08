#!/usr/bin/env python3
"""把 /mnt/Projects/tiku-kouyu 抓取的对标语料灌进 speakup 生产库（幂等，走 admin API）。

内容三块：
1. 场景宫格：六大类（图二痛点文案）+ 18 个场景（旧 6 场景按 title 归位 category）。
2. 话题库：题库-话题库.json 235 条 + 题库-结构表达题.json 177 条（观点题以「随机话题」形式入库，tag 标记）。
3. 故事库：题库-故事题库.json 187 篇（story 按行分段，冲突/行动/结局/寓意拼进 ref_answer）。

用法：ADMIN_PW=$(cat /opt/speakup/admin_password.txt) BASE=http://127.0.0.1:8090 python3 scripts/import_tiku.py [--skip-scenes|--skip-tiku]
"""
import json
import os
import sys
import urllib.request

BASE = os.environ.get("BASE", "http://127.0.0.1:8090")
PW = os.environ.get("ADMIN_PW", "")
TIKU_DIR = os.environ.get("TIKU_DIR", "/mnt/Projects/tiku-kouyu")

SCENE_CATS = [
    {"name": "日常聊天", "emoji": "☕️", "description": "打完招呼，就没话了？怕冷场？练练怎么开口", "sort": 1},
    {"name": "职场沟通", "emoji": "🏢", "description": "领导问「进展怎么样」，怎么一句话说到重点？", "sort": 2},
    {"name": "冲突处理", "emoji": "⚡️", "description": "被误会、被指责，明明不愿意，却开不了口拒绝？", "sort": 3},
    {"name": "公开表达", "emoji": "🎤", "description": "轮到你发言，第一句怎么说？台下想好了，上台全忘了？", "sort": 4},
    {"name": "商务对接", "emoji": "🤝", "description": "客户说「我再考虑一下」，接下来怎么聊？", "sort": 5},
    {"name": "求职面试", "emoji": "💼", "description": "自我介绍总说成流水账？面试官一追问，你就卡壳？", "sort": 6},
]

# 场景种子（与 scripts/seed.sh 同源；sort 分段避免与旧数据冲突）
SCENES = [
    ("同事闲聊：周一早上", "日常聊天", 11, "周一电梯里遇到不太熟的同事，寒暄两句周末过得怎么样。", "周末过得怎么样？", ["先回应再反问", "说一个具体细节而不是「还行」", "控制在 3-5 个来回"]),
    ("向朋友推荐一部剧", "日常聊天", 12, "把你最近看的剧安利给朋友，让他真的想去看。", "最近有部剧我特别想推荐给你", ["一句话说清它讲什么", "说清「为什么是你」会喜欢", "别剧透关键情节"]),
    ("安慰考试失利的同学", "日常聊天", 13, "好朋友考研二战失败，情绪很低落，你想安慰他。", "我看你最近状态不太好，想跟你聊聊", ["先接情绪再给建议", "别急着说「明年再来」", "分享你自己类似的经历"]),
    ("向领导汇报进展", "职场沟通", 21, "周五下午，领导在工位旁问这周进展怎么样，你要用一两分钟说清重点。", "这周进展怎么样？简单说说。", ["结论先行（完成了什么）", "说清下一步", "不超过一分钟"]),
    ("跨部门要资源", "职场沟通", 22, "你需要设计同事这周排期外帮你出一张图，对方看起来很忙。", "我这周排期都满了，怎么了？", ["说清为什么急", "给对方减负的方案", "给台阶（可以排到下周三）"]),
    ("同事把锅甩给你之前", "职场沟通", 23, "跨组合作的活出了纰漏，对方暗示是你提供的资料有问题。", "当时你们给我的资料好像不太对吧？", ["先对齐事实再谈责任", "给证据不说气话", "推动解决问题而不是争输赢"]),
    ("餐厅反馈：菜里有头发", "冲突处理", 31, "菜品吃出一根头发，你要向服务员反馈并争取换菜或免单。", "你好，这个菜麻烦你看一下", ["陈述事实不带情绪", "提出明确诉求", "给对方台阶（理解高峰期）"]),
    ("会上被同事甩锅", "冲突处理", 32, "项目出问题，会上有人说「这是你没对接好」，你觉得不是你的责任。", "这个环节当时是你对接的吧？", ["先稳住情绪", "陈述事实时间线", "对事不对人给解决方案"]),
    ("拒绝同事的临时请求", "冲突处理", 33, "同事下班前让你帮忙做他份内的报表，你自己也有一堆活。", "这个你顺手帮我看一眼呗？", ["先接住情绪再拒绝", "给出理由不说教", "能指条路（教他怎么做）"]),
    ("部门例会三分钟发言", "公开表达", 41, "例会上轮到你汇报本周工作，站起来讲三分钟。", "那下面请小王简单说说你这周的情况。", ["有开头有结尾", "只讲一件事讲透", "控制在三分钟内"]),
    ("项目复盘当众讲教训", "公开表达", 42, "项目延期了，复盘会上你要当着大家讲清楚教训。", "延期这块，你负责的部分说说吧。", ["先认事实不甩锅", "说清原因链", "给出下次的做法"]),
    ("年会致辞开场", "公开表达", 43, "部门年会轮到你代表小组致辞，台下坐着领导和同事。", "下面有请你们组的代表讲两句！", ["第一句接住场面", "讲一个具体小故事", "祝酒收尾"]),
    ("和房东协商续租", "商务对接", 51, "续租一年，你想争取房租不涨，房东风向是涨 5%。", "王姐，今年续租的事想跟您商量一下", ["先表达长期续租意愿", "给对方理由（长期稳定、按时交租）", "提出具体数字而不是「能不能不涨」"]),
    ("客户说「我再考虑一下」", "商务对接", 52, "方案报价刚讲完，客户说要再考虑一下，你要把对话往前推一步。", "方案我听完了，我再考虑一下。", ["先问清顾虑在哪", "给一个今天能定的小理由", "约定下次跟进时间"]),
    ("报价被嫌贵", "商务对接", 53, "客户看完报价说「比别家贵不少」，你要守住价格。", "你们这个报价比别家贵了不少啊。", ["不急着降价", "讲清贵在哪（价值点）", "给缩范围或分期的选择"]),
    ("面试：请做个自我介绍", "求职面试", 61, "一分钟自我介绍，让面试官记住你。", "面试官您好，我先简单介绍一下自己", ["结论先行（我是谁+擅长什么）", "一个具体成果做证据", "结尾扣回应聘岗位"]),
    ("面试官问离职原因", "求职面试", 62, "面试中段，面试官问「为什么从上家离职」。", "看你在上家待了两年，为什么想离开？", ["不说前公司坏话", "讲成长诉求", "扣回应聘岗位"]),
    ("面试官追问项目细节", "求职面试", 63, "你讲完项目经历，面试官追问「你具体做了什么」。", "听起来不错，这个项目里你具体负责什么？", ["用数字和成果回答", "承认团队也承认自己", "别泛泛而谈"]),
]


def req(method, path, token=None, payload=None):
    url = BASE + path
    data = json.dumps(payload).encode() if payload is not None else None
    r = urllib.request.Request(url, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    if token:
        r.add_header("X-Admin-Token", token)
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            return json.loads(resp.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        body = e.read().decode()[:200]
        print(f"  !! {method} {path} → {e.code}: {body}")
        return {}


def login():
    d = req("POST", "/admin/api/login", payload={"password": PW})
    tok = d.get("token")
    if not tok:
        print("admin login 失败，检查 ADMIN_PW")
        sys.exit(1)
    return tok


def import_scenes(tok):
    cats = req("GET", "/admin/api/scene-categories", token=tok).get("scene_categories", [])
    have = {c.get("name") for c in cats}
    added = 0
    for c in SCENE_CATS:
        if c["name"] not in have:
            req("POST", "/admin/api/scene-categories", token=tok, payload=dict(c, enabled=1))
            added += 1
    print(f"场景大类：新增 {added}（原有 {len(have)}）")

    scenes = req("GET", "/admin/api/scenes", token=tok).get("scenes", [])
    by_title = {s.get("title"): s for s in scenes}
    moved = added = 0
    for title, cat, sort, desc, opener, tips in SCENES:
        old = by_title.get(title)
        if old:
            if (old.get("category") or "") != cat:
                payload = {k: old.get(k) for k in ("title", "description", "opener", "tips", "enabled", "sort")}
                payload["category"] = cat
                if payload.get("sort") in (0, None):
                    payload["sort"] = sort
                req("PUT", f"/admin/api/scenes/{old['id']}", token=tok, payload=payload)
                moved += 1
            continue
        req("POST", "/admin/api/scenes", token=tok, payload={
            "title": title, "description": desc, "opener": opener,
            "category": cat, "tips": json.dumps(tips, ensure_ascii=False),
            "enabled": 1, "sort": sort,
        })
        added += 1
    print(f"场景：新增 {added}，归位大类 {moved}（原有 {len(by_title)}）")


def story_level(day):
    if day <= 70:
        return "入门"
    if day <= 140:
        return "进阶"
    return "高级"


def import_tiku(tok):
    topics = req("GET", "/admin/api/topics", token=tok).get("topics", [])
    have_titles = {t.get("title") for t in topics}
    added = skipped = 0
    for t in json.load(open(f"{TIKU_DIR}/题库-话题库.json")):
        text = (t.get("t") or "").strip()
        tags = [x for x in (t.get("tags") or []) if x] + [t.get("lv") or "初级"]
        if not text:
            continue
        if text in have_titles:
            skipped += 1
            continue
        req("POST", "/admin/api/topics", token=tok, payload={
            "title": text, "body": text, "tags": ",".join(tags),
            "hint": "", "ref_answer": "", "enabled": 1,
        })
        have_titles.add(text)
        added += 1
    print(f"话题：新增 {added}，跳过重复 {skipped}（原有 {len(topics)}）")

    before = len(have_titles)
    added2 = skipped2 = 0
    for t in json.load(open(f"{TIKU_DIR}/题库-结构表达题.json")):
        text = (t.get("t") or "").strip()
        if not text:
            continue
        if text in have_titles:
            skipped2 += 1
            continue
        req("POST", "/admin/api/topics", token=tok, payload={
            "title": text, "body": text,
            "tags": "观点训练,结构表达",
            "hint": "先亮观点，再给原因和例子，最后一句话回扣观点。",
            "ref_answer": "", "enabled": 1,
        })
        have_titles.add(text)
        added2 += 1
    print(f"结构表达题（以观点话题形式入库）：新增 {added2}，跳过重复 {skipped2}（库内话题 {before}→{len(have_titles)}）")

    stories = req("GET", "/admin/api/stories", token=tok).get("stories", [])
    have_st = {s.get("title") for s in stories}
    added3 = skipped3 = 0
    for st in json.load(open(f"{TIKU_DIR}/题库-故事题库.json")):
        title = (st.get("title") or "").strip()
        body = (st.get("story") or "").strip()
        if not title or not body:
            continue
        if title in have_st:
            skipped3 += 1
            continue
        paras = [p.strip() for p in body.split("\n") if p.strip()]
        ref = ""
        for k, label in (("conflict", "冲突"), ("action", "行动"), ("ending", "结局"), ("moral", "寓意")):
            if st.get(k):
                ref += f"{label}：{st[k]}\n"
        seconds = max(60, min(300, round(len(body) / 4)))
        req("POST", "/admin/api/stories", token=tok, payload={
            "title": title, "level": story_level(st.get("day") or 1),
            "read_seconds": seconds,
            "content": json.dumps(paras, ensure_ascii=False),
            "questions": json.dumps(["主角是谁？发生了什么冲突？", "主角做了什么？结果如何？", "这个故事说明了什么道理？"], ensure_ascii=False),
            "ref_answer": ref.strip(), "enabled": 1,
        })
        have_st.add(title)
        added3 += 1
    print(f"故事：新增 {added3}，跳过重复 {skipped3}（原有 {len(stories)}）")


if __name__ == "__main__":
    if not PW:
        print("需要 ADMIN_PW 环境变量（生产密码在 /opt/speakup/admin_password.txt）")
        sys.exit(1)
    tok = login()
    if "--skip-scenes" not in sys.argv:
        import_scenes(tok)
    if "--skip-tiku" not in sys.argv:
        import_tiku(tok)
    print("done")
