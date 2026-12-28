#!/usr/bin/env bash
# speakup 端到端冒烟（MOCK_AI=1）。用法: BASE=http://127.0.0.1:8177 ADMIN_PW=test123 bash scripts/smoke.sh
set -u
BASE="${BASE:-http://127.0.0.1:8177}"
PW="${ADMIN_PW:-smoke-admin-12345}"
# 后台挂载前缀（主人需求 3 隐藏路径）：生产设 ADMIN_PATH 后，回归脚本用 ADMIN_BASE 对齐
ADMIN_BASE="${ADMIN_BASE:-/admin}"
# 临时音频目录：勿用 sk-smoke（与本地 DATA_DIR 同名会被 rm 误删服务运行目录）。
# 取 TEMP 而非写死 /tmp：Git Bash 里 /tmp 只有 MSYS 工具认识，Windows 原生 Python 打不开（gen_test_mp3 会 FileNotFoundError）；
# cygpath -m 转成 C:/... 混合斜杠格式，bash 与 python/curl 双方都能解析。
T="${TMPDIR:-${TEMP:-/tmp}}/sk-smoke-fx"
command -v cygpath >/dev/null 2>&1 && T=$(cygpath -m "$T")
rm -rf "$T" && mkdir -p "$T"
PASS=0; FAIL=0
ck() { # ck <desc> <expected> <actual>
  if [ "$2" = "$3" ]; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1: expect $2 got $3"; fi
}
jget() { python3 -c "import sys,json;d=json.load(sys.stdin);print(d$1)" 2>/dev/null; }

# Windows 上 python3 常是 WindowsApps 空壳（静默退出码 9009），真身叫 python：探测失败就用同名函数兜底转发
if ! python3 -c "import sys" >/dev/null 2>&1; then
  python3() { python "$@"; }
fi
gen() { python3 "$(dirname "$0")/gen_test_mp3.py" "$@" || exit 1; }
gen 65 "$T/a.mp3" 128
gen 62 "$T/b.mp3" 128

# 1 dev-login
R=$(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"smoke-'$RANDOM'"}')
TOKEN=$(echo "$R" | jget "['token']")
[ -n "$TOKEN" ] && ck dev-login ok ok || ck dev-login ok fail
A="Authorization: Bearer $TOKEN"

# 2 需要一个 topic：admin 登录并造一条
AT=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"password":"'$PW'"}' | jget "['token']")
ck admin-login ok $([ -n "$AT" ] && echo ok || echo fail)
# 2a-1 账号+密码新路径（2026-12-28 admin_users 改造）：显式 username 也能登
AT2=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"username":"admin","password":"'$PW'"}' | jget "['token']")
ck admin-login-username ok $([ -n "$AT2" ] && echo ok || echo fail)

# 2b 重置门禁三键（脚本须对脏库可重跑：gate 用例会把 free_trial_total 留成 0 且 settings 落盘持久化，
# 下一次运行的新 dev-login 用户免费额度为 0，review 链路会 402）
curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/settings -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"gate_enabled":false,"review_mode":false,"free_trial_total":1}' >/dev/null
curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟话题","body":"说说最近一件让你开心的小事","tags":"日常","hint":"从今天早上说起","ref_answer":"结论—原因—例子—回扣 的示范稿。","enabled":1}' >/dev/null
# 第二条话题：批2 换一题用例需要池内至少两条，否则 swap 回落无题可换
# 批3 PRD §9：未归类不能上架 → 先建话题小类目，两条话题都挂它
TCAT=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/categories -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"topic","name":"冒烟话题类目","description":"冒烟用话题小类目"}' | jget "['id']")
curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟话题","body":"说说最近一件让你开心的小事","tags":"日常","hint":"从今天早上说起","ref_answer":"结论—原因—例子—回扣 的示范稿。","category_id":'$TCAT',"enabled":1}' >/dev/null
curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟话题乙","body":"说说你最近学会的一件小事","tags":"日常","hint":"从怎么学会说起","ref_answer":"事件—过程—感受—收尾 的示范稿。","category_id":'$TCAT',"enabled":1}' >/dev/null
TID=$(curl -s $BASE/v1/topics/random -H "$A" | jget "['topic']['id']")
ck topic-exists ok $([ -n "$TID" ] && [ "$TID" != "None" ] && echo ok || echo fail)

# 3 建 round；重复建返回同一轮
RID=$(curl -s -X POST $BASE/v1/practice/rounds -H "$A" -H 'Content-Type: application/json' -d '{"module":"topic","ref_id":'$TID'}' | jget "['round']['id']")
RID2=$(curl -s -X POST $BASE/v1/practice/rounds -H "$A" -H 'Content-Type: application/json' -d '{"module":"topic","ref_id":'$TID'}' | jget "['round']['id']")
ck round-reuse "$RID" "$RID2"

# 4 无音频 finish → 422 audio_required
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID/finish -H "$A" -F 'transcript=这是一段足够长的转写文本内容用于测试。')
ck finish-noaudio 422 "$C"

# 5 短音频 → 422 too_short（2026-12-08 PRD v2：门槛 30s→10s，短音频改用 6s）
python3 "$(dirname "$0")/gen_test_mp3.py" 6 "$T/short.mp3" 128 || true
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID/finish -H "$A" -F 'audio=@'$T'/short.mp3' -F 'transcript=这是一段足够长的转写文本内容用于测试。' -F 'client_duration_sec=6')
ck finish-short 422 "$C"

# 5.5 wav 上传（需求 13/T3.2）：客户端录音 mp3→pcm+44B WAV 头，服务端必须按容器解析时长
#     （12s wav = 384,044B；若不认 wav 会被 48kbps 估算成 64s → duration_mismatch 误拒）
python3 "$(dirname "$0")/gen_test_wav.py" 12 "$T/seg.wav" || true
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID/finish -H "$A" -F 'audio=@'$T'/seg.wav' -F 'transcript=这是一段足够长的转写文本内容用于测试，验证wav链路。' -F 'client_duration_sec=12')
ck finish-wav-ok 200 "$C"
W=$(curl -s -X POST $BASE/v1/practice/rounds/$RID/finish -H "$A" -F 'audio=@'$T'/seg.wav' -F 'transcript=这是一段足够长的转写文本内容用于测试，验证wav链路。' -F 'client_duration_sec=12')
WDUR=$(echo "$W" | jget "['round']['duration_sec']")
ck finish-wav-duration 12 "$WDUR"

# 6 时长虚报 → 422 duration_mismatch
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID/finish -H "$A" -F 'audio=@'$T'/a.mp3' -F 'transcript=这是一段足够长的转写文本内容用于测试，验证时长一致性校验。' -F 'client_duration_sec=120')
ck finish-mismatch 422 "$C"

# 7 合规提交（双段 65+62=127s）
R=$(curl -s -X POST $BASE/v1/practice/rounds/$RID/finish -H "$A" -F 'audio=@'$T'/a.mp3' -F 'audio=@'$T'/b.mp3' -F 'transcript=我觉得今天的开心来自早上的一杯咖啡。具体来说，是我排队的时候前面那位阿姨多买了一个面包送给我。这件小事让我觉得人和人之间的善意一直都在。所以开心其实很简单。' -F 'client_duration_sec=127')
STATUS=$(echo "$R" | jget "['round']['status']")
ck finish-ok recorded "$STATUS"
DUR=$(echo "$R" | jget "['round']['duration_sec']")
ck server-duration 127 "$DUR"

# 8 review → reviewing；立即重放 → 409 且 quota 只扣 1
R=$(curl -s -X POST $BASE/v1/practice/rounds/$RID/review -H "$A")
ST=$(echo "$R" | jget "['round']['status']")
ck review-start reviewing "$ST"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID/review -H "$A")
ck review-replay 409 "$C"
Q=$(curl -s $BASE/v1/quota -H "$A")
FREE=$(echo "$Q" | jget "['free_remaining']")
ck quota-charged 0 "$FREE"

# 9 轮询到 reviewed + 报告字段齐全
for i in $(seq 1 20); do
  R=$(curl -s $BASE/v1/practice/rounds/$RID -H "$A")
  ST=$(echo "$R" | jget "['round']['status']")
  [ "$ST" = "reviewed" ] && break
  sleep 0.5
done
ck report-status reviewed "$ST"
TOTAL=$(echo "$R" | jget "['report']['total']")
ck report-total-0-100 ok "$(python3 -c "print('ok' if 0<=$TOTAL<=100 else 'bad')")"
NDIMS=$(echo "$R" | python3 -c "import sys,json;print(len(json.load(sys.stdin)['report']['dims']))")
ck report-dims 5 "$NDIMS"
RA=$(echo "$R" | jget "['report']['ref_answer']")
ck report-ref-snap ok $([ -n "$RA" ] && [ "$RA" != "None" ] && echo ok || echo fail)

# 9.5 已练口径（需求 15/T3.3）：reviewed 未打卡也进 practiced；checkins 只认打卡（日历用）
P=$(curl -s "$BASE/v1/growth/practiced?module=topic" -H "$A")
HAS=$(echo "$P" | python3 -c "import sys,json;print(1 if $TID in json.load(sys.stdin)['ref_ids'] else 0)")
ck practiced-reviewed-in "1" "$HAS"
K=$(curl -s "$BASE/v1/growth/checkins?module=topic" -H "$A")
HASK=$(echo "$K" | python3 -c "import sys,json;print(1 if $TID in json.load(sys.stdin)['ref_ids'] else 0)")
ck checkins-no-checkin "0" "$HASK"

# 10 免费额度用尽后再 review 新轮次 → 402
RID3=$(curl -s -X POST $BASE/v1/practice/rounds -H "$A" -H 'Content-Type: application/json' -d '{"module":"topic","ref_id":'$TID'}' | jget "['round']['id']")
curl -s -X POST $BASE/v1/practice/rounds/$RID3/finish -H "$A" -F 'audio=@'$T'/a.mp3' -F 'transcript=第二次提交的转写文本，同样要足够长才能通过校验，这里继续写一些内容把字数补上去。' -F 'client_duration_sec=65' >/dev/null
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID3/review -H "$A")
ck no-quota-402 402 "$C"

# 11 兑换码 → 会员 → member 路径可 review；码重放 409
CODE=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/codes/generate -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"days":365,"count":1}' | jget "['codes'][0]")
R=$(curl -s -X POST $BASE/v1/member/redeem -H "$A" -H 'Content-Type: application/json' -d '{"code":"'$CODE'"}')
M=$(echo "$R" | jget "['member_until']")
ck redeem ok "$(python3 -c "print('ok' if '$M' not in ('None','','error') else 'fail')")"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/member/redeem -H "$A" -H 'Content-Type: application/json' -d '{"code":"'$CODE'"}')
ck code-replay 409 "$C"
R=$(curl -s -X POST $BASE/v1/practice/rounds/$RID3/review -H "$A")
ST=$(echo "$R" | jget "['round']['status']")
ck member-review reviewing "$ST"
for i in $(seq 1 20); do
  R=$(curl -s $BASE/v1/practice/rounds/$RID3 -H "$A"); ST=$(echo "$R" | jget "['round']['status']")
  [ "$ST" = "reviewed" ] && break; sleep 0.5
done
ck member-review-done reviewed "$ST"

# 12 checkin 幂等
R1=$(curl -s -X POST $BASE/v1/practice/rounds/$RID/checkin -H "$A")
R2=$(curl -s -X POST $BASE/v1/practice/rounds/$RID/checkin -H "$A")
AL1=$(echo "$R1" | jget "['already']"); AL2=$(echo "$R2" | jget "['already']")
ck checkin-idempotent False "$AL1"; ck checkin-twice True "$AL2"

# 12.5 PRDv2 批2：未打卡报告不进历史（committed=0）；打卡后进入历史（committed=1）
H1=$(curl -s $BASE/v1/growth/history -H "$A")
IN1=$(echo "$H1" | python3 -c "import sys,json;d=json.load(sys.stdin);print('1' if any(str(r['id'])=='$RID3' for r in d.get('history',[])) else '0')")
ck uncommitted-not-in-history 0 "$IN1"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID3/checkin -H "$A")
ck checkin-member-round 200 "$C"
H2=$(curl -s $BASE/v1/growth/history -H "$A")
IN2=$(echo "$H2" | python3 -c "import sys,json;d=json.load(sys.stdin);print('1' if any(str(r['id'])=='$RID3' for r in d.get('history',[])) else '0')")
ck committed-in-history 1 "$IN2"

# 12.6 PRDv2 批2：今日推荐 per-user + 换一题保持到次日
D0=$(curl -s $BASE/v1/home -H "$A" | jget "['daily_topic']['id']")
D1=$(curl -s -X POST $BASE/v1/content/daily/swap -H "$A" | jget "['daily']['id']")
ck daily-swap ok $(python3 -c "print('ok' if '$D1' not in ('None','','error') else 'fail')")
ck daily-swap-diff False $([ "$D1" = "$D0" ] && echo True || echo False)
D2=$(curl -s $BASE/v1/home -H "$A" | jget "['daily_topic']['id']")
ck daily-swap-keeps ok $([ "$D2" = "$D1" ] && echo ok || echo fail)
D3=$(curl -s -X POST $BASE/v1/content/daily/swap -H "$A" | jget "['daily']['id']")
ck daily-swap-no-repeat False $([ "$D3" = "$D2" ] && echo True || echo False)

# 13 成长/海报
R=$(curl -s $BASE/v1/growth/summary -H "$A")
ck summary ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);print('ok' if 'calendar' in d and 'streak' in d else 'bad')")"
R=$(curl -s $BASE/v1/growth/poster -H "$A")
ck poster ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);print('ok' if len(d.get('badges',[]))==3 else 'bad')")"
R=$(curl -s $BASE/v1/growth/history -H "$A")
ck growth-history ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);print('ok' if len(d.get('history',[]))>=2 else 'bad')")"

# 13.6 PRDv2 批3：小类目体系 —— 未归类不能上架 / 每库≤10 / 删前迁移 / 空类目前台隐藏
# ① 未归类不能上架
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"无类目话题","body":"未归类不上架","enabled":1}')
ck uncategorized-reject 400 "$C"
# ② 每库最多 10 个（用 story 库试：建满 10 后第 11 个 409，测完全部下架清场）
LIM=200
for i in $(seq 1 11); do
  C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/categories -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
    -d '{"module":"story","name":"冒烟故事类目-'"$i"'","description":"限制测试"}')
  [ "$C" = "409" ] && LIM=409 && break
done
ck category-limit 409 "$LIM"
for cid in $(curl -s "$BASE${ADMIN_BASE:-/admin}/api/categories?module=story" -H "X-Admin-Token: $AT" | python3 -c "import sys,json;print(' '.join(str(c['id']) for c in json.load(sys.stdin).get('categories',[])))"); do
  curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/categories/$cid -H "X-Admin-Token: $AT" >/dev/null
done
# ③ 删含题类目 → 409 先迁移
C=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE $BASE${ADMIN_BASE:-/admin}/api/categories/$TCAT -H "X-Admin-Token: $AT")
ck category-in-use 409 "$C"
# ④ C 端可见性：话题库有已上架题 → 类目可见；story 库空 → 前台隐藏
R=$(curl -s "$BASE/v1/categories?module=topic" -H "$A")
ck c-end-topic-cats ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);print('ok' if any(c.get('name')=='冒烟话题类目' for c in d.get('categories',[])) else 'bad')")"
R=$(curl -s "$BASE/v1/categories?module=story" -H "$A")
ck c-end-empty-hidden 0 "$(echo "$R" | python3 -c "import sys,json;print(len(json.load(sys.stdin).get('categories',[])))")"
# ⑤ 老面板别名：scene-categories 读写落到 categories（同一条数据）
SCAT=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/scene-categories -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"name":"冒烟别名类目","emoji":"🔬","description":"别名写入测试"}' | jget "['id']")
ALIAS=$(curl -s "$BASE${ADMIN_BASE:-/admin}/api/categories?module=scene" -H "X-Admin-Token: $AT" | python3 -c "import sys,json;d=json.load(sys.stdin);print('1' if any(c.get('name')=='冒烟别名类目' for c in d.get('categories',[])) else '0')")
ck scene-cat-alias 1 "$ALIAS"
curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/categories/$SCAT -H "X-Admin-Token: $AT" >/dev/null

# 13.5 场景宫格：大类 CRUD + scenes.category + /v1/home 结构
# 幂等：同名大类/场景已存在就复用（POST 是纯 INSERT 无唯一约束，重跑会堆 6 个「冒烟大类」脏数据，M36 宫格口径随之翻车）
SCID=$(curl -s "$BASE${ADMIN_BASE:-/admin}/api/scene-categories" -H "X-Admin-Token: $AT" | python3 -c "
import sys,json
for c in json.load(sys.stdin).get('scene_categories',[]):
    if c.get('name')=='冒烟大类': print(c['id']); break")
if [ -z "$SCID" ]; then
  SCID=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/scene-categories -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
    -d '{"name":"冒烟大类","emoji":"🧪","description":"打完招呼，就没话了？练练怎么开口","enabled":1}' | python3 -c "import sys,json;print(json.load(sys.stdin).get('id',''))")
fi
HAS_SCENE=$(curl -s "$BASE${ADMIN_BASE:-/admin}/api/scenes" -H "X-Admin-Token: $AT" | python3 -c "
import sys,json
print('1' if any(s.get('title')=='冒烟场景' for s in json.load(sys.stdin).get('scenes',[])) else '0')")
if [ "$HAS_SCENE" != "1" ]; then
  curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/scenes -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
    -d '{"title":"冒烟场景","description":"冒烟用场景描述","opener":"周末过得怎么样？","category":"冒烟大类","tips":["先回应再反问"],"enabled":1}' >/dev/null
fi
R=$(curl -s $BASE/v1/scene-categories -H "$A")
ck scene-categories ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);cats=d.get('scene_categories',[]);print('ok' if cats and cats[0].get('description') else 'bad')")"
R=$(curl -s $BASE/v1/scenes -H "$A")
ck scenes-category ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);ss=d.get('scenes',[]);print('ok' if any(s.get('category')=='冒烟大类' for s in ss) else 'bad')")"
R=$(curl -s $BASE/v1/home -H "$A")
ck home-grid ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);print('ok' if d.get('scene_categories') and 'modules' in d and 'daily_topic' in d else 'bad')")"

# 13.8 PRDv2 批4：题库换血配套 —— 专属题池管理 + 场景两级小类目
# ① 题池：入池/重复/无效/下架题校验 + 列表回显 + 抽题不紧邻重复 + 出池
PT2=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟池题二","body":"第二道池题","tags":"池","hint":"提示","ref_answer":"示范","category_id":'$TCAT',"enabled":1}' | jget "['id']")
DIS=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟下架题","body":"下架的","tags":"池","hint":"","ref_answer":"","category_id":'$TCAT',"enabled":0}' | jget "['id']")
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"topic","ref_id":'$TID'}')
ck pool-add 200 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"topic","ref_id":'$TID'}')
ck pool-duplicate 409 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"topic","ref_id":999999}')
ck pool-invalid-ref 404 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"topic","ref_id":'$DIS'}')
ck pool-disabled-reject 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"topic","ref_id":'$PT2'}')
ck pool-add-second 200 "$C"
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT")
ck pool-list ok "$(echo "$R" | python3 -c "
import sys,json
items=json.load(sys.stdin)['items']
t=[i for i in items if i.get('title')=='冒烟池题二']
print('ok' if len(items)>=2 and t else 'bad')")"
# 池内抽题：swap 结果必须落在池内（不再走话题库随机）
POOLD=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT" | python3 -c "import sys,json;print(' '.join(str(i['ref_id']) for i in json.load(sys.stdin)['items'] if i['module']=='topic'))")
SD1=$(curl -s -X POST $BASE/v1/content/daily/swap -H "$A" | jget "['daily']['id']")
ck pool-swap-in-pool ok "$(python3 -c "print('ok' if '$SD1' in '$POOLD'.split() else 'bad')")"
SD2=$(curl -s $BASE/v1/home -H "$A" | jget "['daily_topic']['id']")
ck pool-swap-keeps ok $([ "$SD2" = "$SD1" ] && echo ok || echo fail)
SD3=$(curl -s -X POST $BASE/v1/content/daily/swap -H "$A" | jget "['daily']['id']")
ck pool-swap-no-repeat False $([ "$SD3" = "$SD2" ] && echo True || echo False)
# 出池后池空 → 回落随机话题（仍 200）
for pp in $(curl -s $BASE${ADMIN_BASE:-/admin}/api/daily-pool -H "X-Admin-Token: $AT" | python3 -c "import sys,json;print(' '.join(str(i['id']) for i in json.load(sys.stdin)['items']))"); do
  curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/daily-pool/$pp -H "X-Admin-Token: $AT" >/dev/null
done
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/content/daily/swap -H "$A")
ck pool-empty-fallback 200 "$C"
# ② 场景两级小类目：建子类目 → 必挂小类目 / 跨库拒绝 / 三级拒绝 / C 端可见 / 删前迁移
SUBCAT=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/categories -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"scene","name":"冒烟子类-'"$RANDOM"'","description":"两级测试","parent_id":'$SCID'}' | jget "['id']")
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/categories -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"module":"scene","name":"三级类目","description":"不许三级","parent_id":'$SUBCAT'}')
ck subcategory-three-level 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/scenes -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟缺子类场景","description":"必须挂小类目","opener":"你好","category":"冒烟大类","tips":[],"enabled":1}')
ck subcategory-required 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/scenes -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟跨库子类场景","description":"小类目属于别的库","opener":"你好","category":"冒烟大类","tips":[],"sub_category_id":'$TCAT',"enabled":1}')
ck subcategory-bad-parent 400 "$C"
NEWTITLE="冒烟子类场景-$(date +%s)"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/scenes -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"'$NEWTITLE'","description":"挂上小类目","opener":"你好","category":"冒烟大类","tips":[],"sub_category_id":'$SUBCAT',"enabled":1}')
ck subcategory-scene-ok 200 "$C"
R=$(curl -s $BASE/v1/scenes -H "$A")
ck subcategory-c-end ok "$(echo "$R" | python3 -c "
import sys,json
ss=json.load(sys.stdin)['scenes']
m=[s for s in ss if s.get('title')=='$NEWTITLE']
print('ok' if m and m[0].get('sub_category_id')==$SUBCAT else 'bad')")"
R=$(curl -s "$BASE/v1/categories?module=scene&parent=$SCID" -H "$A")
ck subcategory-c-end-list ok "$(echo "$R" | python3 -c "
import sys,json
cs=json.load(sys.stdin)['categories']
print('ok' if len(cs)==1 and cs[0].get('id')==$SUBCAT else 'bad')")"
# 删挂题子类目 → 409；场景下架后再删 → 成功
SUBSCENE_ID=$(curl -s $BASE/v1/scenes -H "$A" | python3 -c "
import sys,json
for s in json.load(sys.stdin)['scenes']:
    if s.get('title')=='$NEWTITLE': print(s['id']); break")
C=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE $BASE${ADMIN_BASE:-/admin}/api/categories/$SUBCAT -H "X-Admin-Token: $AT")
ck subcategory-in-use 409 "$C"
curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/scenes/$SUBSCENE_ID -H "X-Admin-Token: $AT" >/dev/null
C=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE $BASE${ADMIN_BASE:-/admin}/api/categories/$SUBCAT -H "X-Admin-Token: $AT")
ck subcategory-delete-after-migrate 200 "$C"

# 13.9 PRDv2 批5：草稿流（已上架改先落草稿→预览确认→发布）+ 标签≤5 + 题目复制
DT=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟草稿题原题","body":"原正文","tags":"草稿","hint":"原提示","ref_answer":"原示范","category_id":'$TCAT',"enabled":1}' | jget "['id']")
# ① 已上架改标题 → 存草稿不生效
R=$(curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"草稿改后的标题"}')
ck draft-save True "$(echo "$R" | jget "['draft_saved']")"
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT")
ck draft-not-live ok "$(echo "$R" | python3 -c "
import sys,json
items=json.load(sys.stdin)['items']
m=[i for i in items if i['id']==$DT][0]
print('ok' if m['title']=='冒烟草稿题原题' and m.get('draft_json') else 'bad')")"
# ② 发布草稿 → 正式字段生效 + 草稿清空
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"publish_draft":1}')
ck draft-publish 200 "$C"
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT")
ck draft-published-live ok "$(echo "$R" | python3 -c "
import sys,json
m=[i for i in json.load(sys.stdin)['items'] if i['id']==$DT][0]
print('ok' if m['title']=='草稿改后的标题' and not m.get('draft_json') else 'bad')")"
# ③ 丢弃草稿 → 正式内容不变
curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"hint":"草稿提示2"}' >/dev/null
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"discard_draft":1}')
ck draft-discard 200 "$C"
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT")
ck draft-discard-clean ok "$(echo "$R" | python3 -c "
import sys,json
m=[i for i in json.load(sys.stdin)['items'] if i['id']==$DT][0]
print('ok' if m['hint']=='原提示' and not m.get('draft_json') else 'bad')")"
# ④ 标签≤5：PUT/POST 超限 400
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"tags":"一,二,三,四,五,六"}')
ck tags-limit-put 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"超标签","body":"x","tags":"一,二,三,四,五,六","enabled":0}')
ck tags-limit-post 400 "$C"
# ⑤ 未上架题直接保存不走草稿
DT2=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟下架可改","body":"x","category_id":'$TCAT',"enabled":0}' | jget "['id']")
R=$(curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT2 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"title":"直接生效"}')
ck draft-disabled-direct ok "$(python3 -c "print('ok' if '$R'.find('draft_saved')<0 else 'bad')")"
# ⑥ 只改运营开关（enabled）不走草稿
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"enabled":0}')
ck draft-toggle-direct 200 "$C"
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT")
ck draft-toggle-no-draft ok "$(echo "$R" | python3 -c "
import sys,json
m=[i for i in json.load(sys.stdin)['items'] if i['id']==$DT][0]
print('ok' if m['enabled']==0 and not m.get('draft_json') else 'bad')")"
# ⑦ 题目复制：副本下架态 + 标题后缀
R=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics/$DT/copy -H "X-Admin-Token: $AT")
CPID=$(echo "$R" | jget "['id']")
ck copy-created ok "$(python3 -c "print('ok' if int('$CPID' or 0)>0 else 'bad')")"
echo "DBG_COPY_R=[$R] DBG_CPID=[$CPID]" >&2
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT")
ck copy-fields ok "$(echo "$R" | python3 -c "
import sys,json
m=[i for i in json.load(sys.stdin)['items'] if i['id']==$CPID]
print('ok' if m and m[0]['enabled']==0 and '副本' in m[0]['title'] else 'bad')")"
# ⑧ 场景也可复制；复制不存在的 id → 404（注意 13.8 的 DELETE 是软下架，行还在，copy 仍 201）
LIVESC=$(curl -s $BASE/v1/scenes -H "$A" | python3 -c "import sys,json;ss=json.load(sys.stdin)['scenes'];print(ss[0]['id'] if ss else '')")
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/scenes/$LIVESC/copy -H "X-Admin-Token: $AT")
ck copy-scene 201 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/scenes/999999/copy -H "X-Admin-Token: $AT")
ck copy-missing 404 "$C"
curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"enabled":1}' >/dev/null
curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/topics/$DT -H "X-Admin-Token: $AT" >/dev/null
curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/topics/$DT2 -H "X-Admin-Token: $AT" >/dev/null
curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/topics/$CPID -H "X-Admin-Token: $AT" >/dev/null

# 13.7 商家后台 P0 四件套：每日精选 / 抽检台 / 额度看板 / 用户下钻
TODAY=$(date +%F)
# ④ 每日精选：POST 排期（冒烟话题）→ 同日 upsert → C 端 /v1/home 跟随 → DELETE 回落
R=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-picks -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"pick_date":"'$TODAY'","module":"topic","ref_id":'$TID',"note":"冒烟排期"}')
PID0=$(echo "$R" | jget "['id']")
ck pick-create ok "$(python3 -c "print('ok' if int('$PID0' or 0)>0 else 'bad')")"
R=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-picks -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"pick_date":"'$TODAY'","module":"topic","ref_id":'$TID',"note":"覆盖同日"}')
PID1=$(echo "$R" | jget "['id']")
ck pick-upsert-same-id "$PID0" "$PID1"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-picks -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"pick_date":"'$TODAY'","module":"topic","ref_id":999999}')
ck pick-invalid-ref 400 "$C"
# 排期对新用户生效；原 token 已在 13.8 swap 过（用户选择优先于排期），换新 token 验证
NT=$(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"picksess-'$RANDOM'"}' | jget "['token']")
R=$(curl -s $BASE/v1/home -H "Authorization: Bearer $NT")
ck pick-follow ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);dt=d.get('daily_topic') or {};print('ok' if dt.get('module')=='topic' and dt.get('id')==$TID else 'bad')")"
curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/daily-picks/$PID1 -H "X-Admin-Token: $AT" >/dev/null
# 已看过排期题的用户当日保持（user_daily 固定）；排期删除对新进用户生效
R=$(curl -s $BASE/v1/home -H "Authorization: Bearer $NT")
ck pick-follow-keep ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);dt=d.get('daily_topic') or {};print('ok' if dt.get('module')=='topic' and dt.get('id')==$TID else 'bad')")"
# 删除后新用户不再被排期强制：改用「同日换题覆盖」做确定性验证（年日轮换有 1/N 概率撞 TID，!= 断言不稳）
ALT=$(curl -s $BASE/v1/topics -H "$A" | python3 -c "import sys,json;ts=json.load(sys.stdin)['topics'];print(next((t['id'] for t in ts if t['id']!=$TID), ''))")
R=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-picks -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' \
  -d '{"pick_date":"'$TODAY'","module":"topic","ref_id":'$ALT',"note":"覆盖同日"}')
PID2=$(echo "$R" | jget "['id']")
NT2=$(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"picksess2-'$RANDOM'"}' | jget "['token']")
R=$(curl -s $BASE/v1/home -H "Authorization: Bearer $NT2")
ck pick-follow-override ok "$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);dt=d.get('daily_topic') or {};print('ok' if dt.get('module')=='topic' and dt.get('id')==$ALT else 'bad')")"
curl -s -X DELETE $BASE${ADMIN_BASE:-/admin}/api/daily-picks/$PID2 -H "X-Admin-Token: $AT" >/dev/null

# ② 抽检台：flag 标注 → 筛选 → 清除（轮 $RID3 已 reviewed）
R=$(curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/rounds/$RID3/flag -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"flag":"ok"}')
ck audit-flag ok "$(echo "$R" | jget "['flag']")" ok
R=$(curl -s "$BASE${ADMIN_BASE:-/admin}/api/audit/rounds?flag=ok" -H "X-Admin-Token: $AT")
ck audit-filter-ok ok "$(echo "$R" | python3 -c "
import sys,json
rs=json.load(sys.stdin)['rounds']
m=[r for r in rs if r['id']==$RID3]
print('ok' if m and m[0]['admin_flag']=='ok' and m[0].get('report') else 'bad')")"
R=$(curl -s "$BASE${ADMIN_BASE:-/admin}/api/audit/rounds?flag=none" -H "X-Admin-Token: $AT")
ck audit-filter-none ok "$(echo "$R" | python3 -c "
import sys,json
rs=json.load(sys.stdin)['rounds']
print('ok' if all(r['id']!=$RID3 for r in rs) else 'bad')")"
curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/rounds/$RID3/flag -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"flag":""}' >/dev/null

# ③ 额度与兑换看板
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/quota-stats -H "X-Admin-Token: $AT")
ck quota-stats ok "$(echo "$R" | python3 -c "
import sys,json
d=json.load(sys.stdin)
print('ok' if all(k in d for k in ('today','codes','users','heavy_users','recent_redeems')) and d['today'].get('charges',0)>=2 else 'bad')")"

# ① 用户下钻：服务端搜索 + 详情（轮次史 + 额度流水）
R=$(curl -s "$BASE${ADMIN_BASE:-/admin}/api/users?q=smoke-" -H "X-Admin-Token: $AT")
ck user-search ok "$(echo "$R" | python3 -c "
import sys,json
us=json.load(sys.stdin)['users']
print('ok' if len(us)==1 else 'bad')")"
DUID=$(echo "$R" | jget "['users'][0]['id']")
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/users/$DUID -H "X-Admin-Token: $AT")
ck user-detail ok "$(echo "$R" | python3 -c "
import sys,json
d=json.load(sys.stdin)
u=d.get('user') or {}
print('ok' if u.get('id')==$DUID and d.get('stats',{}).get('rounds_total',0)>=2 and len(d.get('ledger',[]))>=1 and len(d.get('rounds',[]))>=1 else 'bad')")"

# 14 reconcile 对账
R=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/reconcile -H "X-Admin-Token: $AT")
OK=$(echo "$R" | python3 -c "import sys,json;d=json.load(sys.stdin);print('ok' if d.get('ok', d.get('consistent', True)) in (True,'ok',1) else 'bad')")
ck reconcile ok "$OK"

# 15 abandon
RID4=$(curl -s -X POST $BASE/v1/practice/rounds -H "$A" -H 'Content-Type: application/json' -d '{"module":"topic","ref_id":'$TID'}' | jget "['round']['id']")
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/practice/rounds/$RID4/abandon -H "$A")
ck abandon 200 "$C"

# 16 门禁三键与 403 gate_locked（批次D；收尾必须把门禁还原为关，别影响后续重跑）
# python jget 打印布尔是 True/False（首字母大写），与 JSON 字面量比对时统一 tr 转小写
GATE=$(curl -s $BASE/v1/gate -H "$A")
ck gate-default-off false "$(echo "$GATE" | jget "['gate_enabled']" | tr 'A-Z' 'a-z')"
# 试用次数后台可配（批次D），库里可能有上次运行的残留值：先归位 1 再断言默认口径
curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/settings -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"free_trial_total":1}' >/dev/null
GATE=$(curl -s $BASE/v1/gate -H "$A")
ck gate-trial-total 1 "$(echo "$GATE" | jget "['free_trial_total']")"
R=$(curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/settings -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"gate_enabled":true,"free_trial_total":0}')
ck admin-settings-put true "$(echo "$R" | jget "['gate_enabled']" | tr 'A-Z' 'a-z')"
# 锁定态断言用全新用户：主用户 $A 在 §11 已兑换会员（activated=true 永远放行）
B="Authorization: Bearer $(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"smoke-gate-'$RANDOM'"}' | jget "['token']")"
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE/v1/topics -H "$B")
ck gate-locked-403 403 "$C"
# 批1 v2（2026-12-16）：/v1/home 摘出门禁——首页是橱窗，未激活也 200 正常下发
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE/v1/home -H "$B")
ck gate-home-storefront 200 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE/v1/quota -H "$B")
ck gate-quota-open 200 "$C"
# 已激活会员的主用户不受门禁影响
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE/v1/topics -H "$A")
ck gate-member-pass 200 "$C"
R=$(curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/settings -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"gate_enabled":false}')
ck gate-restore-off false "$(echo "$R" | jget "['gate_enabled']" | tr 'A-Z' 'a-z')"
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE/v1/topics -H "$A")
ck gate-restore-topics 200 "$C"

# 17 任务A 审核联动：member_ui_visible 第四键（2026-12-10）
# 默认显示（老库无该行时 Ensure 预种 true）
GATE=$(curl -s $BASE/v1/gate -H "$A")
ck gate-member-ui-default true "$(echo "$GATE" | jget "['member_ui_visible']" | tr 'A-Z' 'a-z')"
# 关 → /v1/gate 下发 false（小程序据此隐藏会员 UI），服务端放行逻辑不变
curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/settings -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"member_ui_visible":false}' >/dev/null
GATE=$(curl -s $BASE/v1/gate -H "$A")
ck gate-member-ui-hidden false "$(echo "$GATE" | jget "['member_ui_visible']" | tr 'A-Z' 'a-z')"
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE/v1/topics -H "$A")
ck gate-member-ui-no-lock 200 "$C"
# 归位 + 原子回包带新值
curl -s -X PUT $BASE${ADMIN_BASE:-/admin}/api/settings -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"member_ui_visible":true}' >/dev/null
GATE=$(curl -s $BASE/v1/gate -H "$A")
ck gate-member-ui-restored true "$(echo "$GATE" | jget "['member_ui_visible']" | tr 'A-Z' 'a-z')"

# 18 订阅与次数管理：PATCH /admin/api/users/{id}（2026-12-10）
# 自定义天数（+45）叠加续期 + 赠送次数落账 + 撤销会员 + 请求校验
U18=$(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"smoke-sub-admin"}' | jget "['user']['id']")
T18=$(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"smoke-sub-admin"}' | jget "['token']")
B18="Authorization: Bearer $T18"
# ① 月卡语义用自定义天数表达：+45 天 → is_member=true 且 member_until 非空
R=$(curl -s -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"member_days":45}')
ck sub-days-45 true "$(echo "$R" | jget "['user']['is_member']" | tr 'A-Z' 'a-z')"
U45=$(echo "$R" | jget "['user']['member_until']")
TODAY=$(date +%F)
ck sub-days-45-future true "$([ "$U45" \> "$TODAY" ] && echo true || echo false)"
# ② 赠送次数已退役（grant_quota 显式 400 quota_retired，2026-12-17）：落账能力删除
C=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"grant_quota":7}')
ck sub-grant-retired-400 400 "$C"
# ③ /v1/quota 对 C 端可见 bonus_remaining：赠送退役后恒 0
ck sub-quota-bonus-zero 0 "$(curl -s $BASE/v1/quota -H "$B18" | jget "['bonus_remaining']")"
# ④ 追加 31 天（月卡）：member_until 再顺延
U1=$(curl -s -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"member_days":31}' | jget "['user']['member_until']")
ck sub-stack-31 true "$([ "$U1" \> "$U45" ] && echo true || echo false)"
# ⑤ 撤销会员 → is_member=false
R=$(curl -s -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"member_revoke":true}')
ck sub-revoke false "$(echo "$R" | jget "['user']['is_member']" | tr 'A-Z' 'a-z')"
ck sub-revoke-bonus 0 "$(echo "$R" | jget "['quota']['bonus_remaining']")"
# ⑥ 空请求 400 / days 与 set 冲突 400 / 越界 400
C=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{}')
ck sub-empty-400 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"member_days":31,"member_set":"2027-01-01"}')
ck sub-conflict-400 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"member_days":5000}')
ck sub-range-400 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"grant_quota":0}')
ck sub-zero-400 400 "$C"
# ⑦ 无 token 401
C=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH $BASE${ADMIN_BASE:-/admin}/api/users/$U18 -H 'Content-Type: application/json' -d '{"grant_quota":1}')
ck sub-auth-401 401 "$C"

# 19 导入材料违规预检（龙哥需求 12，2026-12-10）：预检与建轮次同一套 checkModeration
T19=$(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"smoke-mat-check"}' | jget "['token']")
B19="Authorization: Bearer $T19"
# ① 干净材料 200 ok
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/materials/check -H "$B19" -H 'Content-Type: application/json' -d '{"title":"材料标题","article":"这是一段完全正常的训练材料正文，字数超过三十个非空白字符即可通过预检接口的检查。"}')
ck mat-ok 200 "$C"
# ② 违规材料 422 material_violation（色情低俗词表命中；公开仓库不用真敏感词做测试）
R=$(curl -s -X POST $BASE/v1/materials/check -H "$B19" -H 'Content-Type: application/json' -d '{"title":"材料标题","article":"这是一个测试材料，正文里包含援交相关的违规词汇，应该被预检拦下来。"}')
ck mat-violation material_violation "$(echo "$R" | jget "['error']['code']")"
ck mat-has-excerpt true "$([ -n "$(echo "$R" | jget "['error']['details']['excerpt']")" ] && echo true || echo false)"
# ③ 无 token 401
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/materials/check -H 'Content-Type: application/json' -d '{"title":"x","article":"y"}')
ck mat-auth-401 401 "$C"

# 20 首页 New 提示（龙哥需求 11，2026-12-10）：new_modules + modules/visit 基准
# ① 先把基准 visit 到「现在」（模拟用户进过模块；避免注册与建题同秒导致 created_at>base 不命中）
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/modules/visit -H "$B19" -H 'Content-Type: application/json' -d '{"module":"topic"}')
ck new-visit-200 200 "$C"
sleep 1
# ② 后台上架一道新 topic 题 → topic 出现（题 created_at 晚于 visit 基准）
R=$(curl -s -X POST $BASE${ADMIN_BASE:-/admin}/api/topics -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"title":"New 提示冒烟题","body":"这是一道用于验证首页 New 提示的冒烟题，正文凑足最少字数要求。","category_id":'$TCAT',"enabled":1}')
NT=$(echo "$R" | jget "['id']")
ck new-topic-present true "$(curl -s $BASE/v1/home -H "$B19" | jget "['new_modules']" | grep -q topic && echo true || echo false)"
# ③ 再次进入模块（visit）后消失
ck new-topic-cleared false "$(curl -s -X POST $BASE/v1/modules/visit -H "$B19" -H 'Content-Type: application/json' -d '{"module":"topic"}' >/dev/null; curl -s $BASE/v1/home -H "$B19" | jget "['new_modules']" | grep -q topic && echo true || echo false)"
# ④ visit 白名单外的 module 400
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/modules/visit -H "$B19" -H 'Content-Type: application/json' -d '{"module":"hacker"}')
ck new-bad-module-400 400 "$C"
# ⑤ 清理冒烟题（下架即从判定消失）
C=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE $BASE${ADMIN_BASE:-/admin}/api/topics/$NT -H "X-Admin-Token: $AT")
ck new-cleanup 200 "$C"

# 21 后台改密码（主人需求 3，2026-12-10）：改密 → 旧失效/新生效 → 会话吊销 → 改回原密码
# ① 无 token 401
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/password -H 'Content-Type: application/json' -d '{"old_password":"'$PW'","new_password":"smoke-new-pw-963"}')
ck pw-auth-401 401 "$C"
# ② 改密成功（用 env 密码作旧密码）→ 新密码可登录，旧密码 401
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/password -H "X-Admin-Token: $AT" -H 'Content-Type: application/json' -d '{"old_password":"'$PW'","new_password":"smoke-new-pw-963"}')
ck pw-change-200 200 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"password":"'$PW'"}')
ck pw-old-401 401 "$C"
AT2=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"password":"smoke-new-pw-963"}' | jget "['token']")
ck pw-new-login true "$([ -n "$AT2" ] && [ "$AT2" != "None" ] && echo true || echo false)"
# ③ 旧 token 已被吊销 → 401
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE${ADMIN_BASE:-/admin}/api/stats -H "X-Admin-Token: $AT")
ck pw-revoked-401 401 "$C"
# ④ 改回原密码（脚本可重复执行；结束后 env 引导密码仍有效）
AT3=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"password":"smoke-new-pw-963"}' | jget "['token']")
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/password -H "X-Admin-Token: $AT3" -H 'Content-Type: application/json' -d '{"old_password":"smoke-new-pw-963","new_password":"'$PW'"}')
ck pw-restore-200 200 "$C"
AT4=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"password":"'$PW'"}' | jget "['token']")
ck pw-restore-login true "$([ -n "$AT4" ] && [ "$AT4" != "None" ] && echo true || echo false)"

# 22 隐藏路径（主人需求 3，2026-12-10）：旧 /admin/api/login 在默认前缀下仍可达（本地默认 /admin）
# （生产 ADMIN_PATH 后由部署验收单独验证旧路径 404，此处验证默认路径不回退）
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE${ADMIN_BASE:-/admin}/api/stats -H "X-Admin-Token: $AT4")
ck admin-path-stats 200 "$C"

# 23 今日推荐预取队列（2026-12-13 沉浸式滑动）
# 契约：GET queue 只读预取（不动 user_daily）→ POST commit 才落库。
# 关键红线：预取即落库会导致卡面与服务端当前题不一致（12-11 审查 A3），必须断言预取后当前题不变。
ATQ=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"password":"'$PW'"}' | jget "['token']")
for i in 1 2 3; do
  curl -s -o /dev/null -X POST $BASE${ADMIN_BASE:-/admin}/api/daily-pool/publish -H "X-Admin-Token: $ATQ" \
    -H 'Content-Type: application/json' -d '{"title":"队列冒烟题 '$i'","body":"预取队列冒烟用题目正文 '$i'","tags":"测试","hint":"慢慢说"}'
done
TKD=$(curl -s $BASE/v1/auth/dev-login -H 'Content-Type: application/json' -d '{"device_id":"dq-smoke-'$RANDOM'"}' | jget "['token']")
BKD="Authorization: Bearer $TKD"
DQCUR=$(curl -s $BASE/v1/home -H "$BKD" | jget "['daily_topic']['id']")
ck dq-home-has-daily true "$([ -n "$DQCUR" ] && [ "$DQCUR" != "None" ] && echo true || echo false)"
DQN=$(curl -s "$BASE/v1/content/daily/queue?n=3" -H "$BKD" | jget "['queue']" | grep -c "id")
ck dq-queue-nonempty true "$([ "${DQN:-0}" -gt 0 ] && echo true || echo false)"
DQAFTER=$(curl -s $BASE/v1/home -H "$BKD" | jget "['daily_topic']['id']")
ck dq-prefetch-no-side-effect true "$([ "$DQCUR" = "$DQAFTER" ] && echo true || echo false)"
DQID=$(curl -s "$BASE/v1/content/daily/queue?n=1" -H "$BKD" | jget "['queue'][0]['id']")
if [ -n "$DQID" ] && [ "$DQID" != "None" ]; then
  DQOK=$(curl -s -X POST $BASE/v1/content/daily/commit -H "$BKD" -H 'Content-Type: application/json' -d "{\"module\":\"topic\",\"id\":$DQID}" | jget "['ok']")
  ck dq-commit-ok true "$([ "$DQOK" = "True" ] && echo true || echo false)"
  DQHOME=$(curl -s $BASE/v1/home -H "$BKD" | jget "['daily_topic']['id']")
  ck dq-commit-applied true "$([ "$DQHOME" = "$DQID" ] && echo true || echo false)"
else
  ck dq-commit-ok true false
  ck dq-commit-applied true false
fi
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/content/daily/commit -H "$BKD" -H 'Content-Type: application/json' -d '{"module":"topic","id":999999999}')
ck dq-commit-reject-unknown true "$([ "$C" = "400" ] || [ "$C" = "404" ] && echo true || echo false)"
C=$(curl -s -o /dev/null -w '%{http_code}' $BASE/v1/content/daily/queue)
ck dq-queue-auth-401 401 "$C"

# 24 小程序内容（批B 2026-12-16）：界面文案 override / 公告版本号 / 协议内容
# 契约：app-config 与 agreements 公开无鉴权（未登录用户也要渲染弹卡文案与公告）；
# 内容键不进 snapshot 缓存，后台 PUT 后下一请求即生效。写入落临时库（dev_smoke mktemp）。
ATB=$(curl -s $BASE${ADMIN_BASE:-/admin}/api/login -H 'Content-Type: application/json' -d '{"password":"'$PW'"}' | jget "['token']")
ck ac-admin-login ok $([ -n "$ATB" ] && echo ok || echo fail)

# 默认态：ui_copy 空对象 + 公告 null + 三协议播种（口径：硅基流动/兑换码/麦克风，宁少勿多）
AC0=$(curl -s $BASE/v1/app-config)
ck ac-default-ui-copy-empty true "$([ "$(echo "$AC0" | jget "['ui_copy']")" = "{}" ] && echo true || echo false)"
ck ac-default-ann-null None "$(echo "$AC0" | jget "['announcement']")"
AG0=$(curl -s $BASE/v1/agreements)
ck agr-privacy-seeded true "$(echo "$AG0" | jget "['privacy']" | grep -q 硅基流动 && echo true || echo false)"
ck agr-user-seeded true "$(echo "$AG0" | jget "['user_agreement']" | grep -q 兑换码 && echo true || echo false)"
ck agr-voice-seeded true "$(echo "$AG0" | jget "['voice']" | grep -q 麦克风 && echo true || echo false)"
ck agr-updated-at-present true "$([ "$(echo "$AG0" | jget "['updated_at']")" != "None" ] && echo true || echo false)"

# PUT ui-copy → 公开端点下一请求即生效（gate.title / home.hero_chip 两个代表键）
curl -s -o /dev/null -X PUT $BASE${ADMIN_BASE:-/admin}/api/ui-copy -H "X-Admin-Token: $ATB" -H 'Content-Type: application/json' \
  -d '{"ui_copy":{"gate":{"title":"冒烟弹卡标题"},"home":{"hero_chip":"冒烟角标"}}}'
AC1=$(curl -s $BASE/v1/app-config)
ck ac-override-gate true "$([ "$(echo "$AC1" | jget "['ui_copy']['gate']['title']")" = "冒烟弹卡标题" ] && echo true || echo false)"
ck ac-override-chip true "$([ "$(echo "$AC1" | jget "['ui_copy']['home']['hero_chip']")" = "冒烟角标" ] && echo true || echo false)"
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/ui-copy -H "X-Admin-Token: $ATB" -H 'Content-Type: application/json' -d '{}')
ck ui-copy-empty-obj-400 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/ui-copy -H 'Content-Type: application/json' -d '{"ui_copy":{}}')
ck ui-copy-auth-401 401 "$C"

# PUT announcement 启用 → version>0 且下发；停用 → 回 null（版本号保留但客户端拿不到）
curl -s -o /dev/null -X PUT $BASE${ADMIN_BASE:-/admin}/api/announcement -H "X-Admin-Token: $ATB" -H 'Content-Type: application/json' \
  -d '{"title":"冒烟公告","body":"第一行\n第二行","enabled":true}'
ANN=$(curl -s $BASE/v1/app-config)
ck ann-enabled true "$([ "$(echo "$ANN" | jget "['announcement']['enabled']")" = "True" ] && echo true || echo false)"
ck ann-version-bumped true "$(echo "$ANN" | jget "['announcement']['version']" | grep -qE '^[1-9][0-9]*$' && echo true || echo false)"
ck ann-title true "$([ "$(echo "$ANN" | jget "['announcement']['title']")" = "冒烟公告" ] && echo true || echo false)"
LONG=$(python3 -c "print('长'*61)")
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/announcement -H "X-Admin-Token: $ATB" -H 'Content-Type: application/json' -d "{\"title\":\"$LONG\",\"enabled\":false}")
ck ann-title-too-long-400 400 "$C"
curl -s -o /dev/null -X PUT $BASE${ADMIN_BASE:-/admin}/api/announcement -H "X-Admin-Token: $ATB" -H 'Content-Type: application/json' \
  -d '{"enabled":false}'
ck ann-disabled-null None "$(curl -s $BASE/v1/app-config | jget "['announcement']")"

# PUT agreements：省略字段不覆盖（privacy 不动）、写入即刷 updated_at=今天、超长 400
curl -s -o /dev/null -X PUT $BASE${ADMIN_BASE:-/admin}/api/agreements -H "X-Admin-Token: $ATB" -H 'Content-Type: application/json' \
  -d '{"voice":"冒烟声纹授权协议正文"}'
AG1=$(curl -s $BASE/v1/agreements)
ck agr-voice-updated true "$([ "$(echo "$AG1" | jget "['voice']")" = "冒烟声纹授权协议正文" ] && echo true || echo false)"
ck agr-privacy-kept true "$(echo "$AG1" | jget "['privacy']" | grep -q 硅基流动 && echo true || echo false)"
ck agr-updated-at-today true "$([ "$(echo "$AG1" | jget "['updated_at']")" = "$(date +%F)" ] && echo true || echo false)"
python3 -c "import json;open(r'$T/long_agr.json','w').write(json.dumps({'voice':'字'*50001}))"
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/agreements -H "X-Admin-Token: $ATB" -H 'Content-Type: application/json' --data-binary @$T/long_agr.json)
ck agr-too-long-400 400 "$C"
C=$(curl -s -o /dev/null -w '%{http_code}' -X PUT $BASE${ADMIN_BASE:-/admin}/api/agreements -H 'Content-Type: application/json' -d '{"voice":"x"}')
ck agreements-auth-401 401 "$C"

# ---- 意见反馈（2026-12-18 需求三）+ 用户身份（需求一）----
# 1) 提交校验：短内容 400
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/v1/feedback -H "$A" -H 'Content-Type: application/json' -d '{"type":"bug","category":"卡顿","content":"太短了"}')
ck fb-short-400 400 "$C"
# 2) 合法提交（三类之一 bug/功能异常子类）
C=$(curl -s -X POST $BASE/v1/feedback -H "$A" -H 'Content-Type: application/json' -d '{"type":"bug","category":"无法打开小程序","content":"点开就白屏，重启两次都没好","contact":"","allow_contact":true,"images":[]}')
ck fb-submit-ok 200 "$([ -n "$(echo "$C" | jget "['id']")" ] && echo 200 || echo 500)"
# 3) 后台列表可见（含提交者昵称快照）
C=$(curl -s "$BASE${ADMIN_BASE:-/admin}/api/feedback?limit=10" -H "X-Admin-Token: $ATB")
ck fb-admin-list true "$(echo "$C" | python3 -c "import sys,json;d=json.load(sys.stdin);print('true' if len(d.get('feedbacks',[]))>0 else 'false')" 2>/dev/null || echo false)"
# 4) 随机昵称接口（改名弹层「换一个」）
C=$(curl -s $BASE/v1/nickname/random -H "$A")
ck fb-nickname-random true "$([ -n "$(echo "$C" | jget "['nickname']")" ] && echo true || echo false)"

echo; echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
