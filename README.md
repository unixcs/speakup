# speakup · 口语表达训练（复刻系统）

Go 单二进制后端 + 原生微信小程序 + H5 演示站 + 商家后台。需求正本 docs/PRD.md，接口 docs/API.md，库表 docs/SCHEMA.sql，施工规范 docs/ARCHITECTURE.md。验收晨报 docs/DELIVERY.md。

## 快速跑

```bash
cd server && go build -o speakup ./cmd/speakup
MOCK_AI=1 ALLOW_DEV_LOGIN=1 ADMIN_PASSWORD=dev123 DATA_DIR=./data PORT=8060 ./speakup
# 演示站 http://127.0.0.1:8060/  后台 http://127.0.0.1:8060/admin/  探针 /healthz
bash ../scripts/seed.sh      # 灌种子内容
bash ../scripts/smoke.sh     # 端到端冒烟 27 项
```

生产：`MOCK_AI=0 AI_BASE_URL=… AI_API_KEY=… AI_MODEL=… ADMIN_PASSWORD=… WX_APPID=… WX_SECRET=…`（healthz 的 mock_ai 必须为 false）。

小程序：用微信开发者工具打开 miniprogram/；上线前人工事项清单见 miniprogram/README.md §4。
