# speakup · 口语表达训练（复刻项目）

- 需求正本：docs/PRD.md；接口口径：docs/API.md；库表：docs/SCHEMA.sql；施工规范：docs/ARCHITECTURE.md；H5 UI 规范：docs/UI-GUIDELINES.md（改样式先查它，验收闸 scripts/ui_gate.py）。改任何一处先对齐文档。
- server/ = Go 单二进制（API + embed 静态）；server/web/demo = H5 演示站；server/web/admin = 商家后台；miniprogram/ = 原生小程序。
- 冒烟：MOCK_AI=1 bash scripts/smoke.sh 必须全绿；单测 go test ./... 。
- 不要 mock 微信 code2session；未配 WX_APPID 时 wx-login 返回 503。
- 账本（quota_ledger）是配额唯一真相，users 缓存列可由 /admin/api/reconcile 比对。
