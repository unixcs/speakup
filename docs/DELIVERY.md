# 交付报告（晨报）· 2026-12-02 夜间施工

> 一句话：**口语表达训练系统全栈交付——Go 后端 + 原生小程序（精简版 16 页 3 Tab）+ H5 演示站 + 商家后台，冒烟 27/27 全绿，墨菲对抗审查 P0=0，6 条 P1 已全部修复；2026-12-02 功能减法施工（砍 train/structure/template/poster/plan/ref-answer 六页，首页场景宫格，五维雷达，AI 点评五维化）。**

## 现在就能看（本机 8198 端口已起，MOCK_AI 演示模式）

| 入口 | 地址 | 说明 |
|---|---|---|
| H5 演示站 | http://127.0.0.1:8198/ | 全模块流程演示（模拟录音→点评报告），含功能对照表 |
| 商家后台 | http://127.0.0.1:8198/admin/ | 密码 `final`（演示实例；生产用环境变量 ADMIN_PASSWORD） |
| 健康探针 | http://127.0.0.1:8198/healthz | 返回 mock_ai 状态 |

重启命令（数据在 /tmp/final-data，含种子内容）：
```bash
MOCK_AI=1 ALLOW_DEV_LOGIN=1 ADMIN_PASSWORD=final DATA_DIR=/tmp/final-data PORT=8198 /tmp/speakup2
```

## 四个交付物

1. **server/**（Go 1.23，单二进制，纯 Go SQLite 无 CGO）
   - 全量 API（PRD M0–M4）：内容/练习状态机/账本/成长/会员/后台
   - 配额账本为唯一真相：免费 1 次、会员每日 10 次惰性日切、失败幂等归还、退款后重试正确重扣
   - AI 点评：OpenAI 兼容网关 + 防注入 prompt + 输出钳制归一化 + 45s 预算 + 失败退款
   - janitor：reviewing 卡死 180s 回收 + failed/void 音频 24h 清理
   - 音频多段 mp3 服务端实测时长（Xing 交叉校验防伪造）+ 20MB 上限 + 0600 权限
2. **miniprogram/**（原生，精简版 16 页 3 Tab）
   - 分段录音（微信同声传译插件 60s×3 段、防双触发、onError 保文本）
   - Tab：首页（今日推荐 + 练法入口 + 场景大类 2×3 宫格）/ 成长（趋势 + 记录 + 日历）/ 我的
   - 全流程页面对标复刻：话题/准备/录音/试听/加载/报告（五维雷达）/打卡/成长日历/会员；砍掉的页面（train/structure/template/poster/plan/ref-answer）代码已删，恢复见 tag v0.9.0-pre-jianfa
3. **server/web/demo/** H5 演示站（零依赖 vanilla，接口优先/mock 兜底）
4. **server/web/admin/** 商家后台（内容 CRUD、兑换码、用户、练习记录、看板、账本对账）

## 质量关卡（全部真实跑过）

- `go test ./...` 全绿（账本并发/幂等/日切、mp3 伪造帧、LLM 降级、状态机、janitor 回收…）
- `scripts/smoke.sh` **27/27**（端到端：登录→建轮→finish 校验链→点评→重放 409→402→兑换→打卡幂等→对账）
- 方案审查（审查前）：**不通过** → 8 条 P0 全部吸收进 v1.1 文档后才开工
- 墨菲对抗审查（交付前）：**P0=0**，6 条 P1（退款重试重扣费/时长伪造三路/音频回收/后台防爆破/XFF 限流绕过/MOCK_AI 默认值）**全部修复**并补测试；另修 10 条 P2（prompt 结构越界清洗、安全响应头、XSS sink、容差 3s 等）

## 明早需要你拍板/人工办的事

**小程序上线前（微信后台，一次性）**：① 添加同声传译插件并把 `app.json` 的 version:latest 换真实版本号；② 填真实 AppID；③《用户隐私保护指引》声明麦克风；④ request/uploadFile 合法域名；⑤ 申请打卡提醒订阅模板 id 填 `miniprogram/utils/config.js`；⑥ 真机预览测试录音（**模拟器不支持插件录音**）。
**部署决策**：定部署机器后，server 用 systemd 跑（生产必须 `MOCK_AI=0` + magpie 网关 key，healthz 会显示 mock_ai 状态）；小程序 `utils/api.js` 的 BASE_URL 改生产域名。
**已知取舍**：review 失败保留音频供重试，24h 后 janitor 清理；海报小程序码是占位（上线后接 wxacode.getUnlimited）；会员价格是前端常量（无支付，兑换码开通）。

## 产物索引

- 需求/接口/库表/施工规范：`docs/{PRD,API,SCHEMA,ARCHITECTURE}.md`（v1.1，经对抗审查修订）
- 冒烟/种子/测试音频生成：`scripts/{smoke,seed.sh,gen_test_mp3.py}`
- 提交历史：6656b84 文档 → 713ae6c 实现 → 本次修复（见 git log）
