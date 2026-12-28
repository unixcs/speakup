#!/usr/bin/env python3
"""商家后台 UI 验收截图（2026-12-28 手机端卡片化）。

- 手机 360×780：6 页 + 交互态（汉堡菜单展开 / 编辑弹窗 / 批量勾选条）
- 桌面 1280×800：6 页回归对照（电脑端应与改动前一致）
- 断言：每页 document.documentElement.scrollWidth <= 视口宽（横向溢出零容忍）

用法：python3 scripts/admin_ui_shots.py [输出目录] [--base URL]
默认输出 scripts/ui-shots/admin/<日期>/，默认 BASE http://127.0.0.1:8199
"""
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:8199"
OUT = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith("--") else \
    os.path.join(os.path.dirname(__file__), "ui-shots", "admin")
PAGES = ["dashboard", "scene_biz", "stories", "topics", "codes", "users", "rounds"]
MOBILE = ("mobile", 360, 780, 2)
DESKTOP = ("desktop", 1280, 800, 1)
os.makedirs(OUT, exist_ok=True)

overflow = []  # (tag, page, docW, viewportW)


def snap(page, tag, name):
    page.screenshot(path=os.path.join(OUT, f"{tag}-{name}.png"), full_page=(tag == "mobile"))


def login(page):
    page.goto(f"{BASE}/admin/", wait_until="networkidle")
    time.sleep(1)
    page.click("#loginBtn", timeout=5000)
    time.sleep(1.5)


def check_overflow(page, tag, name, vw):
    w = page.evaluate("document.documentElement.scrollWidth")
    if w > vw:
        overflow.append((tag, name, w, vw))
        print(f"  [OVERFLOW] {tag}/{name}: docW={w} > viewport={vw}")


with sync_playwright() as p:
    browser = p.chromium.launch()
    for tag, w, h, dpr in (MOBILE, DESKTOP):
        ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=dpr,
                                  is_mobile=(tag == "mobile"), has_touch=(tag == "mobile"))
        page = ctx.new_page()
        page.goto(f"{BASE}/admin/", wait_until="networkidle")
        time.sleep(1)
        snap(page, tag, "00-login")
        login(page)
        for key in PAGES:
            page.goto(f"{BASE}/admin/#/{key}", wait_until="networkidle")
            time.sleep(1.2)
            snap(page, tag, key)
            check_overflow(page, tag, key, w)
        if tag == "mobile":
            # 交互态：汉堡菜单展开
            page.goto(f"{BASE}/admin/#/dashboard", wait_until="networkidle")
            time.sleep(1)
            try:
                page.click(".nav-toggle", timeout=3000)
                time.sleep(0.6)
                snap(page, "mobile", "x1-nav-open")
                page.click(".nav-toggle", timeout=3000)  # 收起
                time.sleep(0.4)
            except Exception as e:
                print(f"  [nav] skip: {e}")
            # 交互态：编辑弹窗（题库行）
            page.goto(f"{BASE}/admin/#/scene_biz", wait_until="networkidle")
            time.sleep(1.2)
            try:
                page.click('button[data-action="edit-item"]', timeout=3000)
                time.sleep(1)
                snap(page, "mobile", "x2-edit-modal")
                page.keyboard.press("Escape")
                time.sleep(0.5)
            except Exception as e:
                print(f"  [modal] skip: {e}")
            # 交互态：批量勾选条
            try:
                page.goto(f"{BASE}/admin/#/scene_biz", wait_until="networkidle")
                time.sleep(1)
                page.click('input.sel-row', timeout=3000)
                time.sleep(0.8)
                snap(page, "mobile", "x3-bulk-bar")
            except Exception as e:
                print(f"  [bulk] skip: {e}")
        ctx.close()
    browser.close()

if overflow:
    print(f"\nFAIL: {len(overflow)} 页横向溢出")
    sys.exit(1)
print(f"\nPASS: 全部页面无横向溢出，截图见 {OUT}")
