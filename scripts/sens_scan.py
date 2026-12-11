#!/usr/bin/env python3
"""sens_scan.py · 脱敏闸（2026-12-08 dell 接管开发时立）

背景：仓库 2026-12-08 起转为 GitHub 公开库（unixcs/speakup），
任何 push 都直接曝光。本闸=push 前最后一道扫描，fail-closed（有问题就退出非 0）。

用法：
  python3 scripts/sens_scan.py           # 扫描全部 git 跟踪文件（推荐挂 pre-push）
  python3 scripts/sens_scan.py --staged  # 只扫描暂存区改动（挂 pre-commit 用）

红线名单（文件名命中即报）：
  dev-base-url.js（真配置）/ .tmp-diag / research-tmp / qualification /
  营业执照 / *password* / tokenhub_key / admin-cookies / device-flow* /
  gh-token / *.pem / id_rsa / .env（example 除外）

内容正则（命中即报）：
  Tailscale 100.64/10 段、LAN 192.168/10.x/172.16-31、*.ts.net、
  手机号、邮箱（unixcs@qq.com 白名单）、常见密钥前缀（sk-/ghp_/AKIA/xox 等）
"""
import re
import subprocess
import sys

# ---- 文件名红线（tracked 路径中出现即报）----
NAME_RED = [
    re.compile(r"(^|/)dev-base-url\.js$"),
    re.compile(r"tmp-diag|research-tmp|qualification", re.I),
    re.compile(r"营业执照"),
    re.compile(r"password|passwd", re.I),
    re.compile(r"tokenhub_key|admin-cookies|device-flow|gh-token"),
    re.compile(r"\.(pem|p12|pfx|keystore)$"),
    re.compile(r"(^|/)id_(rsa|ed25519|ecdsa)"),
    re.compile(r"(^|/)\.env$"),
]

# ---- 内容正则 ----
TS_IP = re.compile(r"\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b")
LAN_IP = re.compile(r"\b(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b")
TS_NET = re.compile(r"\b[\w-]+\.ts\.net\b")
PHONE = re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)")
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
KEYS = re.compile(r"\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|xox[bp]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{30,})\b")

EMAIL_ALLOW = {"unixcs@qq.com",  # 仓署名邮箱，本来公开
               "937@qq.com",    # 备案联络邮箱，手册有意记档且已在公开快照中
               "i@izs.me"}     # npm 作者 Isaac Z. Schlueter 公开邮箱，随依赖 lock 元数据进仓（e2e-wxa 锁文件）
# 测试夹具假 IP：*_test.go 里的 10.0.0.x（rate-limit 测试用，非真实内网）
TEST_IP_OK = re.compile(r"10\.0\.0\.\d{1,3}")
# 报告/文档中允许出现的脱敏占位（含「已脱敏」字样的行跳过）
MASK_OK = re.compile(r"已脱敏|REDACTED|节点 IP")

CONTENT_RULES = [
    ("Tailscale IP", TS_IP),
    ("内网 IP", LAN_IP),
    ("ts.net 域名", TS_NET),
    ("手机号", PHONE),
    ("疑似密钥", KEYS),
]


def tracked_files():
    out = subprocess.run(["git", "ls-files", "-z"], capture_output=True, check=True)
    return [p for p in out.stdout.decode("utf-8", "replace").split("\0") if p]


def staged_files():
    out = subprocess.run(["git", "diff", "--cached", "--name-only", "-z"],
                         capture_output=True, check=True)
    return [p for p in out.stdout.decode("utf-8", "replace").split("\0") if p]


def main():
    mode_staged = "--staged" in sys.argv
    files = staged_files() if mode_staged else tracked_files()
    findings = []
    for path in files:
        for pat in NAME_RED:
            if pat.search(path):
                findings.append(f"[文件名红线] {path}  ← 命中 {pat.pattern}")
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                for i, line in enumerate(f, 1):
                    if MASK_OK.search(line):
                        continue
                    if path.endswith("_test.go") and TEST_IP_OK.search(line):
                        continue  # 测试夹具假 IP 白名单

                    for label, pat in CONTENT_RULES:
                        if pat.search(line):
                            findings.append(
                                f"[{label}] {path}:{i}  …{line.strip()[:80]}")
                    for m in EMAIL.finditer(line):
                        if m.group(0) not in EMAIL_ALLOW:
                            findings.append(
                                f"[邮箱] {path}:{i}  {m.group(0)}")
        except (OSError, PermissionError):
            pass  # 二进制/删除中的文件跳过内容扫描

    if findings:
        print(f"🔴 脱敏闸拦截：{len(findings)} 处疑似敏感内容，禁止 push/commit\n")
        for f in findings[:50]:
            print("  " + f)
        if len(findings) > 50:
            print(f"  …（还有 {len(findings)-50} 处）")
        print("\n处置：真实敏感 → 处理后重试；确认误报 → 在 MASK_OK/EMAIL_ALLOW 加白名单并说明。")
        sys.exit(1)
    print(f"✅ 脱敏闸通过：{len(files)} 个文件扫描无命中"
          + ("（staged 模式）" if mode_staged else "（全库模式）"))


if __name__ == "__main__":
    main()
