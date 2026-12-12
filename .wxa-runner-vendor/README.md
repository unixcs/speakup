# wxa-runner 离线避难包（0.14.0 官方终版 · 2026-12-12 打包）

> wxa-runner 于 2026-11 应腾讯公司要求下线（原仓 open-wxa/wxa-runner 已掏空）。
> 本目录是作者发出的最后一版 npm 产物离线备份，供本机安装/重装，**不提交 git**（.gitignore 已含 .wxa-runner-vendor/）。
> 实测：dell 上 `npx wxa-runner dev /mnt/Projects/speakup/miniprogram` 编译 11 页面 95ms 正常启动。

## 包清单（sha256 前 12 位）

| 包 | 版本 | 作用 | sha256[0:12] |
|---|---|---|---|
| wxa-runner | 0.14.0 | CLI（dev/viewer） | de9267baf2e8 |
| @open-wxa/wxa-runner-core | 0.14.0 | dev server + 浏览器运行时 | a466c917d880 |
| @open-wxa/wxa-runner-compiler | 0.14.0 | wcc/wcsc 官方编译器封装 | bc0f5ca10549 |
| @open-wxa/wxa-runner-extractor | 0.14.0 | 基础库提取定位 | 26ad87acc752 |
| @open-wxa/wxa-baselib | 0.1.0 | 官方基础库 3.7.0（7.2MB，作为依赖自动装，未单独打包） | — |

来源：registry.npmjs.org（打包日 2026-12-12 全部 HTTP 200 可下）。

## 离线安装

```bash
cd .wxa-runner-vendor
npm init -y 2>/dev/null
npm i ./wxa-runner-0.14.0.tgz ./open-wxa-wxa-runner-core-0.14.0.tgz --no-audit --no-fund
npx wxa-runner dev ../miniprogram --no-watch   # 基础库 3.7.0 内置；--baselib 可覆盖
```

## 用法要点（对九言）

- 无头 E2E：Playwright 直连 http://localhost:<port>，可断言页面 data / 请求
- setup（wxa.setup.js）：预置登录态、mock 录音等原生 API、拦截 wx.request——murphy 里的 native 相关用例在此 mock
- 直接开任意页：URL 加 `?path=pages/xxx/xxx&参数`
- 借 DevTools 登录态：--devtools-login（需本机有 DevTools，Linux 上不可用，用 setup mock 替代）

## 已知边界

- 内置基础库 3.7.0（官方当前 3.17.x）；九言走标准 webview 渲染，3.7.0 覆盖，暂无影响
- 上游已死：无 bug 修复；遇问题看 fork（qmwxw/wxa-runner 2684KB 全量源码）或续命包 @bssn520/wxa-runner（12-02 重发）、wxa-runner-h（xch1029 11-30 重发）
- 用途红线：仅本机开发/测试自有小程序；不进公开仓、不进 CI、不分发

## 源码备份指引

```bash
git clone https://github.com/qmwxw/wxa-runner /tmp/wxa-runner-src   # fork 全量源码（0.14.0 全部提交）
```
