#!/usr/bin/env python3
"""speakup UI 静态验收闸（零依赖，标准库实现）。支持两个目标：demo（H5 演示站）与 admin（商家后台）。

四道闸（任一失败 exit 1）：
1. 零外链：三件套不得出现外部资源引用（http url/@import/@font-face；svg 命名空间除外）
2. 类名完整性：js / index.html 用到的每个 class token 必须在 css 有定义
3. 变量完整性：所有 var(--x) 引用必须在各 token 块中都有定义（demo 亮/暗两块；admin 单 :root 块）
4. 对比度：登记的文字色对按 WCAG 计算，全部 ≥4.5:1（装饰性色对单独登记为 3.0 档）

用法：python3 scripts/ui_gate.py [demo|admin]（默认 demo）
"""
import hashlib
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET_NAME = sys.argv[1] if len(sys.argv) > 1 else "demo"

# ---------------- 目标配置 ----------------
DEMO_TEXT_PAIRS = [
    ("正文 on 卡片", "token:fg", "token:card"),
    ("次正文 on 卡片", "token:fg-2", "token:card"),
    ("辅助文字 on 卡片", "token:muted-fg", "token:card"),
    ("辅助文字 on 卡内嵌面", "token:muted-fg", "token:card-2"),
    ("次正文 on 卡内嵌面", "token:fg-2", "token:card-2"),
    ("正文 on 页面底", "token:fg", "token:background"),
    ("辅助文字 on 页面底", "token:muted-fg", "token:background"),
    ("品牌绿文字 on 卡片", "token:primary-text", "token:card"),
    ("品牌绿文字 on 页面底", "token:primary-text", "token:background"),
    ("主按钮字 on 绿底", "token:primary-fg", "token:primary"),
    ("软绿底文字", "token:primary-soft-text", "token:primary-soft"),
    ("琥珀文字 on 卡片", "token:accent-text", "token:card"),
    ("琥珀文字 on 琥珀软底", "token:accent-text", "token:accent-soft"),
    ("琥珀底文字", "token:accent-fg", "token:accent"),
    ("危险文字 on 卡片", "token:danger", "token:card"),
    # 分类宫格
    ("宫格绿字 on tint1", "token:primary-text", "token:tint-1"),
    ("宫格字 on tint1", "token:fg-2", "token:tint-1"),
    ("宫格绿字 on tint2", "token:primary-text", "token:tint-2"),
    ("宫格字 on tint2", "token:fg-2", "token:tint-2"),
    ("宫格绿字 on tint3", "token:primary-text", "token:tint-3"),
    ("宫格字 on tint3", "token:fg-2", "token:tint-3"),
    ("宫格绿字 on tint4", "token:primary-text", "token:tint-4"),
    ("宫格字 on tint4", "token:fg-2", "token:tint-4"),
    ("宫格绿字 on tint5", "token:primary-text", "token:tint-5"),
    ("宫格字 on tint5", "token:fg-2", "token:tint-5"),
    ("宫格绿字 on tint6", "token:primary-text", "token:tint-6"),
    ("宫格字 on tint6", "token:fg-2", "token:tint-6"),
    # hero 品牌面（固定色，不随主题）：按实际合成色对验收
    ("hero 标题 on 品牌绿", "#FFFFFF", "#1F5C45"),
    ("hero eyebrow on 渐变亮端", "#CBDCD2", "#27684F"),
    ("hero 副文 on 渐变亮端", "#D5E3DA", "#27684F"),
    ("hero 统计小字 on 渐变亮端", "#D5E3DA", "#27684F"),
    ("hero streak 字 on 琥珀合底", "#FCE8C0", "#4C714E"),
    # toast（固定反色，双主题）
    ("toast 亮底暗字(暗色主题)", "#1B2620", "#EAE9E4"),
    ("toast 暗底亮字(亮色主题)", "#F2F1EC", "#141C18"),
]
DEMO_DECOR_PAIRS = [
    ("faint 图标 on 卡片", "token:faint-fg", "token:card", 3.0),
]
# admin（商家后台）：shadcn 式单 :root token 块（品牌绿主色）
ADMIN_TEXT_PAIRS = [
    ("正文 on 卡片", "token:foreground", "token:card"),
    ("正文 on 页面底", "token:foreground", "token:background"),
    ("次正文 on 卡片", "token:ink-2", "token:card"),
    ("辅助文字 on 卡片", "token:muted-foreground", "token:card"),
    ("辅助文字 on 页面底", "token:muted-foreground", "token:background"),
    ("品牌绿标题 on 卡片", "token:primary", "token:card"),
    ("主按钮字 on 绿底", "token:primary-foreground", "token:primary"),
    ("主按钮字 on 绿 hover", "token:primary-foreground", "token:primary-hover"),
    ("危险文字 on 卡片", "token:danger", "token:card"),
    ("危险文字 on 危险软底", "token:danger", "token:danger-soft"),
    ("琥珀文字 on 卡片", "token:orange-deep", "token:card"),
    ("琥珀文字 on 琥珀软底", "token:orange-deep", "token:orange-soft"),
    ("绿字 on 软绿底(角标)", "token:primary", "token:green-soft"),
    ("深绿 on 软绿底", "token:green-deep", "token:green-soft"),
]
ADMIN_DECOR_PAIRS = []

TARGETS = {
    "demo": {
        "dir": ROOT / "server/web/demo",
        "css": "style.css", "js": "app.js",
        "themes": ("light", "dark"),
        "text_pairs": DEMO_TEXT_PAIRS,
        "decor_pairs": DEMO_DECOR_PAIRS,
        "expect_tokens": ("fg", "card", "background"),
    },
    "admin": {
        "dir": ROOT / "server/web/admin",
        "css": "admin.css", "js": "admin.js",
        "themes": ("root",),
        "text_pairs": ADMIN_TEXT_PAIRS,
        "decor_pairs": ADMIN_DECOR_PAIRS,
        "expect_tokens": ("foreground", "card", "background"),
    },
}
if TARGET_NAME not in TARGETS:
    print(f"未知目标 {TARGET_NAME}（可选: demo / admin）")
    sys.exit(2)
T = TARGETS[TARGET_NAME]

DIR = T["dir"]
CSS = (DIR / T["css"]).read_text(encoding="utf-8")
JS = (DIR / T["js"]).read_text(encoding="utf-8")
HTML = (DIR / "index.html").read_text(encoding="utf-8")

errors = []


def parse_tokens(block_name):
    m = re.search(r'(?:\[data-theme="' + block_name + r'"\]|:root)\s*\{(.*?)\n\}', CSS, re.S)
    if not m:
        return None, None
    body = m.group(1)
    props = dict(re.findall(r'--([\w-]+)\s*:\s*([^;]+);', body))
    return body, props


# demo: light/dark 两块；admin: 单 :root 块（themes=("root",) 即 parse :root）
BLOCKS = {}
for th in T["themes"]:
    body, props = parse_tokens(th)
    if not body:
        errors.append(f"{T['css']} 缺少 token 块（{th}）")
        props = {}
    BLOCKS[th] = props


def lum(color):
    color = color.strip()
    m = re.match(r'rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)', color)
    if m:
        r, g, b = (int(x) / 255 for x in m.groups())
    else:
        color = color.lstrip('#')
        if len(color) == 3:
            color = ''.join(c * 2 for c in color)
        r, g, b = (int(color[i:i + 2], 16) / 255 for i in (0, 2, 4))

    def f(c):
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)


def ratio(fg, bg):
    l1, l2 = sorted([lum(fg), lum(bg)], reverse=True)
    return (l1 + 0.05) / (l2 + 0.05)


def resolve(name, tokens):
    v = tokens.get(name)
    if v is None:
        return None
    v = v.strip()
    m = re.match(r'^var\(--([\w-]+)\)$', v)
    if m:
        return resolve(m.group(1), tokens)
    return v


def color_of(spec, tokens):
    if spec.startswith('token:'):
        return resolve(spec[6:], tokens)
    return spec


# ---------------- 闸 1：零外链 ----------------
EXTERNAL = re.compile(r'(https?:)?//[a-zA-Z0-9][a-zA-Z0-9._~:/?#\[\]@!$&()*+,;=%-]*|@import|@font-face|url\(\s*["\']?https?')
ALLOW = ('www.w3.org',)  # svg xmlns 命名空间不算外链
for label, text in ((T["css"], CSS), (T["js"], JS), ("index.html", HTML)):
    for hit in EXTERNAL.finditer(text):
        frag = hit.group(0)
        if any(a in frag for a in ALLOW):
            continue
        errors.append(f"闸1 零外链 | {label} 发现疑似外链: {frag[:80]}")

# 缓存戳 = sha1(css+js) 前 8 位（忘 bump 直接 fail）
expected_v = hashlib.sha1((CSS + JS).encode("utf-8")).hexdigest()[:8]
stamps = re.findall(r'(?:' + re.escape(T["css"]) + r'|' + re.escape(T["js"]) + r')\?v=([\w-]+)', HTML)
if not stamps:
    errors.append("闸1 缓存戳 | index.html 未找到 ?v= 缓存戳")
for s in stamps:
    if s != expected_v:
        errors.append(f"闸1 缓存戳 | index.html 缓存戳 {s} ≠ 内容 sha1 前缀 {expected_v}（CSS/JS 已改但未换版）")

# ---------------- 闸 2：类名完整性 ----------------
tokens_used = set()
for text in (JS, HTML):
    for m in re.finditer(r'class="([^"]*)"', text):
        if "'" in m.group(1) or '"' in m.group(1):
            continue
        for tok in m.group(1).split():
            if re.match(r'^[a-z][\w-]*$', tok):
                tokens_used.add(tok)
for m in re.finditer(r"classList\.(?:add|remove|toggle)\('([\w-]+)'", JS):
    tokens_used.add(m.group(1))
tokens_used.discard('cls')
tokens_used.discard('js')

# JS 事件钩子类（JS 选择器用、无样式需求）：白名单豁免
CLASS_HOOKS = {'sel-row', 'sel-all', 'sel-all-wrap', 'row-selected', 'bulk-bar', 'bulk-count',
    'bulk-color-sel', 'col-color-btn', 'col-color-picks', 'qt-tag-name', 'qt-tag-color',
    'qt-dual-hint', 'qt-hint-line', 'st-question'}

css_names = set(re.findall(r'\.([a-zA-Z][\w-]*)', CSS))
for tok in sorted(tokens_used):
    if tok in CLASS_HOOKS:
        continue
    if tok not in css_names:
        errors.append(f"闸2 类名 | js/index.html 用到 .{tok} 但 {T['css']} 未定义")

# ---------------- 闸 3：变量完整性 ----------------
# var(--x) 无 fallback 的引用必须入册；var(--x, fallback) 带回退值，豁免
vars_used = set()
for text in (CSS, JS, HTML):
    for m in re.finditer(r'var\(--([\w-]+)\s*([,)])', text):
        if m.group(2) == ')':
            vars_used.add(m.group(1))
# 组件局部变量（如 .score-ring 的 --p）：定义在非 token 块的规则里，允许
all_defs = set(re.findall(r'--([\w-]+)\s*:', CSS))
token_defs = set()
for props in BLOCKS.values():
    token_defs |= set(props)
local_only = all_defs - token_defs
for th, props in BLOCKS.items():
    for v in sorted(vars_used):
        if v in props or v in local_only:
            continue
        errors.append(f"闸3 变量 | {th} 块缺少 --{v} 的定义")
for et in T["expect_tokens"]:
    if not any(et in props for props in BLOCKS.values()):
        errors.append(f"闸3 变量 | 缺少关键语义 token {et}")

# ---------------- 闸 4：对比度 ----------------
TEXT_PAIRS = T["text_pairs"]
DECOR_PAIRS = T["decor_pairs"]
for th, theme_tokens in BLOCKS.items():
    for item in TEXT_PAIRS:
        name, fgs, bgs = item[0], item[1], item[2]
        fg = color_of(fgs, theme_tokens)
        bg = color_of(bgs, theme_tokens)
        if not fg or not bg:
            errors.append(f"闸4 对比度 | {name}: token 缺失（fg={fgs} bg={bgs}）")
            continue
        r = ratio(fg, bg)
        if r < 4.5:
            errors.append(f"闸4 对比度 | {name}: {fg} on {bg} = {r:.2f}:1 (<4.5)")
    for item in DECOR_PAIRS:
        name, fgs, bgs, th_ = item
        fg = color_of(fgs, theme_tokens)
        bg = color_of(bgs, theme_tokens)
        r = ratio(fg, bg)
        if r < th_:
            errors.append(f"闸4 对比度 | {name}: {fg} on {bg} = {r:.2f}:1 (<{th_})")

# ---------------- 输出 ----------------
n_cls = len(tokens_used)
n_var = len(vars_used)
n_pairs = len(TEXT_PAIRS)
th_n = len(BLOCKS)
print(f"[{TARGET_NAME}] 类名检查 {n_cls} 个 · 变量检查 {n_var} 个 · 对比度 {n_pairs} 对 × {th_n} 主题 · 缓存戳 {expected_v}")
if errors:
    print(f"\n✗ FAIL（{len(errors)} 项）")
    for e in errors:
        print("  -", e)
    sys.exit(1)
print(f"✓ UI 静态闸全绿（零外链 / 类名 / 变量 / 对比度）")
