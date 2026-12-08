#!/usr/bin/env python3
"""speakup H5 演示站 · UI 静态验收闸（零依赖，标准库实现）。

四道闸（任一失败 exit 1）：
1. 零外链：demo 三件套不得出现外部资源引用（http url/@import/@font-face；svg 命名空间除外）
2. 类名完整性：app.js / index.html 用到的每个 class token 必须在 style.css 有定义
3. 变量完整性：所有 var(--x) 引用必须在亮/暗两个 token 块中都有定义
4. 对比度：登记的文字色对按 WCAG 计算，亮暗两套全部 ≥4.5:1（装饰性色对单独登记为 3.0 档）

用法：python3 scripts/ui_gate.py [demo目录]（默认 server/web/demo）
"""
import hashlib
import math
import re
import sys
from pathlib import Path

DEMO = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "server/web/demo"

CSS = (DEMO / "style.css").read_text(encoding="utf-8")
JS = (DEMO / "app.js").read_text(encoding="utf-8")
HTML = (DEMO / "index.html").read_text(encoding="utf-8")

errors = []


def parse_tokens(block_name):
    m = re.search(r'(?:\[data-theme="' + block_name + r'"\]|:root)\s*\{(.*?)\n\}', CSS, re.S)
    if not m:
        return None, None
    body = m.group(1)
    props = dict(re.findall(r'--([\w-]+)\s*:\s*([^;]+);', body))
    return body, props


LIGHT_BODY, LIGHT = parse_tokens("light")
DARK_BODY, DARK = parse_tokens("dark")
if not LIGHT_BODY or not DARK_BODY:
    errors.append("style.css 缺少 [data-theme=\"light\"] 或 [data-theme=\"dark\"] token 块")
    LIGHT, DARK = LIGHT or {}, DARK or {}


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
    """spec: 'token:xxx' 或 '#hex'/'rgba(...)' 原值"""
    if spec.startswith('token:'):
        return resolve(spec[6:], tokens)
    return spec


# ---------------- 闸 1：零外链 ----------------
EXTERNAL = re.compile(r'(https?:)?//[^"\')\s]+|@import|@font-face|url\(\s*["\']?https?')
ALLOW = ('www.w3.org',)  # svg xmlns 命名空间不算外链
for label, text in (("style.css", CSS), ("app.js", JS), ("index.html", HTML)):
    for hit in EXTERNAL.finditer(text):
        frag = hit.group(0)
        if any(a in frag for a in ALLOW):
            continue
        errors.append(f"闸1 零外链 | {label} 发现疑似外链: {frag[:80]}")

# index.html 资源缓存戳必须 = sha1(css+js) 前 8 位（自动强制换版，忘 bump 直接 fail）
expected_v = hashlib.sha1((CSS + JS).encode("utf-8")).hexdigest()[:8]
stamps = re.findall(r'(?:style\.css|app\.js)\?v=([\w-]+)', HTML)
if not stamps:
    errors.append("闸1 缓存戳 | index.html 未找到 ?v= 缓存戳")
for s in stamps:
    if s != expected_v:
        errors.append(f"闸1 缓存戳 | index.html 缓存戳 {s} ≠ 内容 sha1 前缀 {expected_v}（CSS/JS 已改但未换版）")

# ---------------- 闸 2：类名完整性 ----------------
tokens_used = set()
for text in (JS, HTML):
    for m in re.finditer(r'class="([^"+]*)"', text):
        if "'" in m.group(1) or '"' in m.group(1):
            continue
        for tok in m.group(1).split():
            if re.match(r'^[a-z][\w-]*$', tok):
                tokens_used.add(tok)
for m in re.finditer(r"classList\.(?:add|remove|toggle)\('([\w-]+)'", JS):
    tokens_used.add(m.group(1))
tokens_used.discard('cls')
tokens_used.discard('js')

css_names = set(re.findall(r'\.([a-zA-Z][\w-]*)', CSS))
for tok in sorted(tokens_used):
    if tok not in css_names:
        errors.append(f"闸2 类名 | app.js/index.html 用到 .{tok} 但 style.css 未定义")

# ---------------- 闸 3：变量完整性 ----------------
vars_used = set()
for text in (CSS, JS, HTML):
    vars_used |= set(re.findall(r'var\(--([\w-]+)', text))
# 组件局部变量（如 .score-ring 的 --p）：定义在非 token 块的规则里，允许
all_defs = set(re.findall(r'--([\w-]+)\s*:', CSS))
local_only = all_defs - set(LIGHT) - set(DARK)
for block, label in ((LIGHT, "light"), (DARK, "dark")):
    for v in sorted(vars_used):
        if v in block or v in local_only:
            continue
        errors.append(f"闸3 变量 | {label} 块缺少 --{v} 的定义")

# ---------------- 闸 4：对比度 ----------------
TEXT_PAIRS = [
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
    ("录音态按钮字", "token:primary-fg", "token:danger-fill"),
    # 分类宫格
    ("宫格绿字 on tint1", "token:primary-text", "token:tint-1"),
    ("宫格字 on tint1", "token:fg-2", "token:tint-1"),
    ("宫格绿字 on tint3", "token:primary-text", "token:tint-3"),
    ("宫格字 on tint3", "token:fg-2", "token:tint-3"),
    ("宫格绿字 on tint5", "token:primary-text", "token:tint-5"),
    ("宫格字 on tint5", "token:fg-2", "token:tint-5"),
    ("宫格字 on tint6", "token:fg-2", "token:tint-6"),
    ("宫格字 on tint4", "token:fg-2", "token:tint-4"),
    ("宫格字 on tint2", "token:fg-2", "token:tint-2"),
    ("宫格绿字 on tint2", "token:primary-text", "token:tint-2"),
    ("宫格绿字 on tint4", "token:primary-text", "token:tint-4"),
    ("宫格绿字 on tint5", "token:primary-text", "token:tint-5"),
    ("宫格绿字 on tint6", "token:primary-text", "token:tint-6"),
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
DECOR_PAIRS = [  # 装饰性/非正文，3.0 档
    ("faint 图标 on 卡片", "token:faint-fg", "token:card", 3.0),
]

for label, theme_tokens in (("light", LIGHT), ("dark", DARK)):
    for item in TEXT_PAIRS:
        name, fgs, bgs = item[0], item[1], item[2]
        fg = color_of(fgs, theme_tokens)
        bg = color_of(bgs, theme_tokens)
        if not fg or not bg:
            errors.append(f"闸4 对比度 | {label}/{name}: token 缺失（fg={fgs} bg={bgs}）")
            continue
        r = ratio(fg, bg)
        if r < 4.5:
            errors.append(f"闸4 对比度 | {label}/{name}: {fg} on {bg} = {r:.2f}:1 (<4.5)")
    for item in DECOR_PAIRS:
        name, fgs, bgs, th = item
        fg = color_of(fgs, theme_tokens)
        bg = color_of(bgs, theme_tokens)
        r = ratio(fg, bg)
        if r < th:
            errors.append(f"闸4 对比度 | {label}/{name}: {fg} on {bg} = {r:.2f}:1 (<{th})")

# ---------------- 输出 ----------------
n_cls = len(tokens_used)
n_var = len(vars_used)
n_pairs = len(TEXT_PAIRS)
print(f"类名检查 {n_cls} 个 · 变量检查 {n_var} 个 · 对比度 {n_pairs} 对 × 2 主题 · 缓存戳 {expected_v}")
if errors:
    print(f"\n✗ FAIL（{len(errors)} 项）")
    for e in errors:
        print("  -", e)
    sys.exit(1)
print("✓ UI 静态闸全绿（零外链 / 类名 / 变量 / 对比度）")
