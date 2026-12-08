#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""开口练表达 题库爬虫 v3（页面状态机 + 自恢复）
铁律: 绝不点击 开始/录音/开通会员/兑换/读完了 类按钮（保护免费额度）
"""
import subprocess, time, re, json, os, sys, datetime

import os
SERIAL = os.environ.get('CRAWL_SERIAL', 'pfwwsoroeicudqb6')
OUT = '/root/miniprogram-re/crawl'
os.makedirs(OUT, exist_ok=True)
RUN_ID = datetime.datetime.now().strftime('%H%M%S')
SHOTS = f'{OUT}/shots_{RUN_ID}'
os.makedirs(SHOTS, exist_ok=True)

from rapidocr_onnxruntime import RapidOCR
ocr = RapidOCR()

DANGER = ('开始', '读完了', '开通会员', '兑换', '录音', '麦克风', '立即')

def log(msg):
    print(f'[{datetime.datetime.now().strftime("%H:%M:%S")}] {msg}', flush=True)

def adb(*args):
    return subprocess.run(['adb', '-s', SERIAL] + list(args), capture_output=True, text=True)

def _screen_size():
    out = (adb('shell', 'wm', 'size').stdout or '')
    m = re.search(r'(\d+)x(\d+)', out)
    return (int(m.group(1)), int(m.group(2))) if m else (1080, 2400)

_W, _H = _screen_size()
TAB_Y = _H - 60
TAB_X = {'首页': int(135 * _W / 1080), '训练': int(420 * _W / 1080),
         '成长': int(675 * _W / 1080), '我的': int(940 * _W / 1080)}

def tap(x, y, wait=1.6):
    adb('shell', 'input', 'tap', str(int(x)), str(int(y)))
    time.sleep(wait)

def back(wait=1.6):
    adb('shell', 'input', 'keyevent', '4')
    time.sleep(wait)

def swipe_up(px=1200, ms=350, wait=1.2):
    adb('shell', 'input', 'swipe', '540', '2050', '540', str(2050 - px), str(ms))
    time.sleep(wait)

_n = [0]
def shot(tag=None):
    _n[0] += 1
    p = f'{SHOTS}/{RUN_ID}_{_n[0]:04d}_{tag or "s"}.png'
    adb('shell', 'screencap', '-p', '/sdcard/_cap.png')
    adb('pull', '/sdcard/_cap.png', p)
    return p

def ocr_lines(path):
    res, _ = ocr(path)
    lines = []
    if not res: return lines
    for item in res:
        box, text, conf = item[0], item[1], float(item[2])
        ys = [p[1] for p in box]; xs = [p[0] for p in box]
        lines.append({'y': int(min(ys)), 'x': int(min(xs)), 'h': int(max(ys)-min(ys)),
                      'w': int(max(xs)-min(xs)), 't': text.strip(), 'c': conf})
    lines.sort(key=lambda l: (l['y'], l['x']))
    return lines

def find_text(lines, kw, start=0):
    for l in lines:
        if kw in l['t'] and l['y'] >= start:
            return l
    return None

def tap_line(l, wait=1.6):
    x, y = l['x'] + l['w']//2, l['y'] + l['h']//2
    label = l.get('t', '') + ' ' + l.get('title', '')
    for w in DANGER:
        if w in label:
            log(f'!! 拒绝点击危险目标: {label}')
            return False
    tap(x, y, wait)
    return True

def state_load(name, default):
    p = f'{OUT}/{name}.json'
    if os.path.exists(p):
        try: return json.load(open(p))
        except Exception: return default
    return default

def state_save(name, obj):
    p = f'{OUT}/{name}.json'
    tmp = p + '.tmp'
    json.dump(obj, open(tmp, 'w'), ensure_ascii=False, indent=1)
    os.replace(tmp, p)

# ---------------- 页面状态机 ----------------
def page_id(lines):
    """识别当前页面类型"""
    ts = [l['t'] for l in lines]
    joined = ' '.join(ts)
    if '免费体验已用完' in joined: return 'modal'
    if '搜索故事标题' in joined or ('故事题库' in joined and '全部' in joined): return 'bank'
    if re.search(r'(入门|初级|进阶)\s*[·•]\s*约\s*\d+\s*字', joined): return 'bank'
    if '阅读故事' in joined or '读完了' in joined: return 'story_detail'
    if '训练中心' in joined: return 'training'
    if '三大训练模块' in joined: return 'home'
    if re.search(r'第\s*\d+\s*轮表达', joined) or ('麦克风' in joined and '随机话题' in joined): return 'topic_record'
    if '随机话题' in joined and ('准备' in joined or '难度' in joined): return 'topic_prep'
    if re.search(r'第\s*\d+\s*[／/]\s*\d+\s*题', joined): return 'scene'
    if '场景模拟' in joined and ('选择场景' in joined or '600' in joined): return 'scene_list'
    if '随机一道' in joined or '未练' in joined or '已练' in joined or '·题库' in joined: return 'scene_bank'
    if '结构表达' in joined and '步骤' in joined: return 'structure'
    return 'unknown'

def cur(wait=0.5, tag='cur'):
    time.sleep(wait)
    return ocr_lines(shot(tag))

def has_real_tab(lines):
    tabs = [l['t'] for l in lines if l['y'] > 2250]
    ts = ' '.join(tabs)
    return ('首页' in ts and ('我的' in ts or '成长' in ts))

def tap_tab_by_ocr(lines):
    """OCR 找底部「训练」标签直接点; 找不到返回 False"""
    for x in lines:
        if x['t'].strip() == '训练' and x['y'] > _H * 0.82:
            return tap_line(x, 2.0)
    return False

def recover_to_tab():
    """从任意页回到 训练tab: 模块子页只按返回, 有真tab栏才点tab"""
    for attempt in range(10):
        lines = cur(0.4, f'rec{attempt}')
        pid = page_id(lines)
        log(f'  recover: {pid}')
        if pid == 'training': return True
        joined = ' '.join(l['t'] for l in lines)
        if '留下' in joined and '离开' in joined:
            # 确认离开对话框: 点离开(下方左侧按钮)
            lv = find_text(lines, '离开')
            if lv: tap(lv['x'] + lv['w']//2, lv['y'] + lv['h']//2, 1.6)
            continue
        if pid == 'modal':
            back(1.4); continue
        if has_real_tab(lines):
            if not tap_tab_by_ocr(lines):
                tap(TAB_X['训练'], TAB_Y, 2.0)
        else:
            back(1.8)
    lines = cur(0.4, 'rec_final')
    return page_id(lines) == 'training'

def goto_story_bank():
    if not recover_to_tab(): return False
    for attempt in range(4):
        lines = cur(0.4, f'sb{attempt}')
        pid = page_id(lines)
        if pid == 'bank': return True
        if pid == 'story_detail': back(1.8); continue
        if pid != 'training':
            if not recover_to_tab(): return False
            lines = cur(0.3, f'sbx{attempt}')
        card = find_text(lines, '理解故事，练习语言组织和连贯表达')
        if not card:
            card = find_text(lines, '故事复述')
            if card and card['y'] > 1500: card = None
        if card and tap_line(card, 2.6): continue
        swipe_up(700, 300, 1.0)
    lines = cur(0.4, 'sb_final')
    return page_id(lines) == 'bank'

# ---------------- 故事题库 ----------------
META_RE = re.compile(r'^(入门|初级|进阶)\s*[·•]\s*约\s*(\d+)\s*字')

def parse_cards(lines):
    cards = []
    i = 0
    while i < len(lines):
        l = lines[i]
        m = META_RE.match(l['t'])
        if m:
            title = None
            for j in range(i-1, -1, -1):
                p = lines[j]
                if p['x'] > 180 and not META_RE.match(p['t']):
                    ts = p['t']
                    if ts in ('推荐故事',) or '已加载' in ts or ts in ('全部','入门','初级','进阶'): break
                    title = ts; break
            if title:
                moral = l['t'].split('寓意：')[-1] if '寓意' in l['t'] else ''
                k = i + 1
                while k < len(lines):
                    nx = lines[k]
                    if nx['x'] > 200 and nx['y'] - lines[k-1]['y'] < 95 and not META_RE.match(nx['t']) \
                       and '已加载' not in nx['t'] and len(nx['t']) <= 25:
                        moral += nx['t']; k += 1
                    else: break
                cards.append({'title': title, 'level': m.group(1), 'words': int(m.group(2)),
                              'moral': moral.rstrip('…').rstrip('.').rstrip('·'),
                              'x': l['x'] - 150, 'y': l['y'] - 90, 'w': 700, 'h': 150})
                i = k; continue
        i += 1
    return cards

def crawl_story_detail(title):
    seen, parts, goals, stale = set(), [], [], 0
    for s in range(9):
        lines = ocr_lines(shot(f'det{s}'))
        if not lines:
            time.sleep(1.5); continue
        cur_texts = []
        for l in lines:
            t = l['t'].strip()
            if not t or t == '返回' or '读完了' in t: continue
            if '开口练表达' in t or '阅读故事' == t: continue
            if l['y'] < 130: continue
            if re.match(r'^步骤\s*\d', t) or '本次训练目标' in t: continue
            if '故事复述' in t and l['y'] < 400: continue
            if re.match(r'^[✓√]', t):
                g = re.sub(r'^[✓√]\s*', '', t).strip()
                if g and g not in goals: goals.append(g)
                continue
            cur_texts.append(t)
        new = [t for t in cur_texts if t not in seen]
        seen.update(cur_texts)
        parts += new
        if not new:
            stale += 1
            if stale >= 2 and goals: break
            if stale >= 3: break
        else:
            stale = 0
        swipe_up(950, 320, 1.0)
    return {'title': title, 'goals': goals, 'content': '\n'.join(parts)}

def crawl_stories():
    st = state_load('stories', {'order': [], 'meta': {}, 'details': {}})
    done = set(st['details'].keys())
    log(f'已有: meta={len(st["meta"])} details={len(done)}')
    if not goto_story_bank():
        log('FATAL: 进不了故事题库'); return
    log('== 阶段1: 列表爬取 ==')
    no_new = 0
    for step in range(80):
        lines = cur(0.4, f'list{step}')
        if page_id(lines) != 'bank':
            log(f'  list{step}: 不在题库页, 重新导航')
            if not goto_story_bank(): break
            lines = cur(0.4, f'relist{step}')
        prog = find_text(lines, '已加载')
        cards = parse_cards(lines)
        new = 0
        for c in cards:
            if c['title'] not in st['meta']:
                st['meta'][c['title']] = {k: v for k, v in c.items() if k not in ('x','y','w','h')}
                if c['title'] not in st['order']: st['order'].append(c['title'])
                new += 1
        n_loaded = None
        if prog:
            mm = re.search(r'共\s*(\d+)\s*篇', prog['t'])
            if mm: n_loaded = int(mm.group(1))
        log(f'list{step}: 卡{len(cards)} 新{new} 累计{len(st["meta"])} 已加载{n_loaded}')
        state_save('stories', st)
        if n_loaded and n_loaded >= 187 and len(st['meta']) >= 185: break
        if new == 0:
            no_new += 1
            if no_new >= 3: break
        else: no_new = 0
        swipe_up(1300, 400, 1.4)
    log(f'列表完成: {len(st["meta"])}/187')
    state_save('stories', st)

    log('== 阶段2: 详情爬取 ==')
    if not goto_story_bank():
        log('FATAL: 详情阶段进不了题库'); return
    adb('shell', 'input', 'swipe', '540', '600', '540', '2100', '200'); time.sleep(1.2)
    stuck = 0
    for step in range(160):
        lines = cur(0.4, f'dl{step}')
        if page_id(lines) != 'bank':
            log(f'  dl{step}: 不在题库页({page_id(lines)}), 恢复')
            if not goto_story_bank(): break
            adb('shell', 'input', 'swipe', '540', '600', '540', '2100', '200'); time.sleep(1.0)
            lines = cur(0.4, f'redl{step}')
        cards = parse_cards(lines)
        todo = [c for c in cards if c['title'] in st['meta'] and c['title'] not in done]
        if not todo:
            stuck += 1
            if stuck >= 4: break
            swipe_up(1300, 400, 1.4)
            continue
        stuck = 0
        c = todo[0]
        log(f'detail {len(done)+1}/{len(st["meta"])}: {c["title"]}')
        if tap_line(c, 2.5):
            det = crawl_story_detail(c['title'])
            st['details'][c['title']] = det
            done.add(c['title'])
            state_save('stories', st)
        back(1.9)
        lines = cur(0.3, 'afterback')
        if page_id(lines) == 'story_detail':
            back(1.9)
    log(f'详情完成: {len(st["details"])}/{len(st["meta"])}')
    state_save('stories', st)

# ---------------- 场景模拟 ----------------
SCENE_CATS = ['日常聊天', '职场沟通', '冲突处理', '公开表达', '商务对接', '求职面试']

def goto_scene_list():
    if not recover_to_tab(): return False
    for attempt in range(4):
        lines = cur(0.4, f'sl{attempt}')
        pid = page_id(lines)
        if pid in ('scene_list', 'scene', 'scene_bank'): return True
        card = find_text(lines, '6个实战场景')
        if not card:
            card = [x for x in lines if x['t'].strip() == '场景模拟' and x['y'] < 1600]
            card = card[0] if card else None
        if card and card['y'] < 1600:
            if tap_line(card, 2.6): continue
        swipe_up(700, 300, 1.0)
    lines = cur(0.3, 'sl_final')
    return page_id(lines) in ('scene_list', 'scene', 'scene_bank')

def goto_scene_bank(cat):
    """训练tab -> 场景模拟 -> 分类题库列表页"""
    if not goto_scene_list(): return False
    for attempt in range(5):
        lines = cur(0.4, f'sb{attempt}')
        pid = page_id(lines)
        if pid == 'scene_bank':
            if cat in ' '.join(l['t'] for l in lines): return True
            back(1.8); continue
        if pid == 'scene':
            back(1.8); continue
        c = find_text(lines, cat)
        if c and c['y'] > 150:
            if tap_line(c, 2.8): continue
        swipe_up(700, 300, 1.0)
    return False

NO_RE = re.compile(r'第\s*(\d+)\s*[／/]\s*(\d+)\s*题')

def parse_scene_detail(lines, cat):
    """解析场景详情页(一屏全容)"""
    it = {'cat': cat}
    for l in lines:
        m = NO_RE.search(l['t'])
        if m and l['y'] < 400:
            it['no'] = int(m.group(1)); it['total'] = int(m.group(2))
    if 'no' not in it: return None
    y_say = [l for l in lines if l['t'].strip() == '对方说']
    y_think = [l for l in lines if '推荐表达思路' in l['t']]
    y_hint = [l for l in lines if '以上是思路提示' in l['t']]
    y_dur = [l for l in lines if '建议时长' in l['t']]
    big = [l for l in lines if l['h'] >= 50 and 400 < l['y'] < 700 and l['x'] > 60]
    title = big[0]['t'] if big else ''
    title_y = big[0]['y'] if big else 0
    subcat = ''
    for l in lines:
        if 200 < l['y'] < 380 and l['x'] > 400 and len(l['t']) <= 16:
            subcat = l['t']; break
    desc, opener, steps, notes, dur = [], [], [], [], []
    for l in lines:
        t, y, x = l['t'], l['y'], l['x']
        if y <= title_y + 15 or t == title: continue
        if t.strip() in ('对方说', '收起') or '推荐表达思路' in t: continue
        in_say = bool(y_say) and y > y_say[0]['y'] and (not y_think or y < y_think[0]['y'] - 8)
        in_desc = (not y_say) or (y > title_y and y < y_say[0]['y'] - 8)
        after_think = bool(y_think) and y > y_think[0]['y']
        if in_say: opener.append(t)
        elif in_desc: desc.append(t)
        elif after_think:
            if '建议时长' in t:
                dur.append(t); continue
            if y_dur and y > y_dur[0]['y'] + 30:
                continue  # 建议时长以下的类目说明/底部按钮是静态样板, 全丢弃
            if y_hint and y > y_hint[0]['y']:
                notes.append(t)
            else:
                if x > 140: steps.append(t)
    it.update({'title': title, 'subcat': subcat,
               'desc': ''.join(desc), 'opener': ''.join(opener),
               'steps': steps, 'notes': notes, 'duration': ''.join(dur)})
    return it

def crawl_scene_bank_list(st, cat):
    """阶段A: 滚动爬题库列表, 收 {title, preview}"""
    got = st[cat].get('list', {})
    no_new = 0
    for step in range(40):
        lines = cur(0.4, f'bl{step}')
        if page_id(lines) != 'scene_bank':
            if not goto_scene_bank(cat): break
            lines = cur(0.4, f'rebl{step}')
        new = 0
        # 列表项: 小标题(h>=34) + 预览(下方) + 标签行; 逐行扫描
        i = 0
        while i < len(lines):
            l = lines[i]
            if l['h'] >= 30 and l['x'] > 140 and l['y'] > 700 and 3 <= len(l['t']) <= 16 \
               and l['t'] not in ('换一题', '收起') and '已练' not in l['t'] and '未练' not in l['t']:
                title = l['t']
                preview = ''
                k = i + 1
                while k < len(lines) and lines[k]['y'] - lines[k-1]['y'] < 90:
                    if lines[k]['x'] > 140 and len(lines[k]['t']) > 15:
                        preview += lines[k]['t']
                    k += 1
                if title not in got:
                    got[title] = preview
                    new += 1
                i = k; continue
            i += 1
        log(f'{cat} 列表{step}: 新{new} 累计{len(got)}')
        state_save('scenes', st)
        if new == 0:
            no_new += 1
            if no_new >= 3: break
        else: no_new = 0
        swipe_up(1300, 400, 1.4)
    st[cat]['list'] = got
    state_save('scenes', st)
    return len(got)

def crawl_scene_details(st, cat):
    """阶段B: 逐题进详情抓全文; 详情按题号no去重"""
    lst = st[cat].get('list', {})
    det = st[cat].setdefault('details', {})
    done_nos = {d.get('no') for d in det.values() if d.get('no')}
    done_titles = set(det.keys())
    log(f'{cat} 详情: 已{len(done_nos)}/{len(lst)}')
    if not goto_scene_bank(cat): return
    adb('shell', 'input', 'swipe', '540', '600', '540', '2100', '200'); time.sleep(1.0)
    stuck = 0
    for step in range(160):
        lines = cur(0.4, f'dl{step}')
        if page_id(lines) != 'scene_bank':
            if not goto_scene_bank(cat): break
            adb('shell', 'input', 'swipe', '540', '600', '540', '2100', '200'); time.sleep(1.0)
            lines = cur(0.4, f'redl{step}')
        todo = []
        i = 0
        while i < len(lines):
            l = lines[i]
            if l['h'] >= 30 and l['x'] > 140 and l['y'] > 700 and 3 <= len(l['t']) <= 16 \
               and l['t'] in lst and l['t'] not in done_titles:
                todo.append(l)
            i += 1
        if not todo:
            stuck += 1
            if stuck >= 5: break
            swipe_up(1300, 400, 1.5)
            continue
        stuck = 0
        for it in todo:
            if it['t'] in done_titles: continue
            if not tap_line(it, 2.6): continue
            d = cur(0.4, 'det')
            parsed = parse_scene_detail(d, cat)
            if parsed and parsed.get('title'):
                no = parsed.get('no')
                if no and no in done_nos:
                    pass
                else:
                    key = str(no) if no else it['t']
                    det[key] = parsed
                    det[key]['list_title'] = it['t']
                    if no: done_nos.add(no)
                    done_titles.add(it['t'])
                    det.pop(it['t'], None) if (it['t'] in det and no and str(no) != it['t']) else None
                    state_save('scenes', st)
                    log(f'{cat} #{no}: {parsed["title"]} 收{len(det)}')
            back(1.9)
            chk = cur(0.2, 'bk')
            if page_id(chk) == 'scene': back(1.9)
        swipe_up(1300, 400, 1.5)
        # 尾部: 已到底且本屏无未抓项 -> 退出由 stuck 逻辑处理

def crawl_scenes():
    st = state_load('scenes', {})
    for cat in SCENE_CATS:
        st.setdefault(cat, {'list': {}, 'details': {}})
        log(f'== 场景: {cat} ==')
        if not goto_scene_bank(cat):
            log(f'FAIL 进不了 {cat}'); continue
        n = crawl_scene_bank_list(st, cat)
        log(f'{cat} 列表完成: {n} 题')
        crawl_scene_details(st, cat)
        log(f'{cat} 详情完成: {len(st[cat].get("details", {}))}/{n}')
        back(1.8)
    state_save('scenes', st)
    log('场景爬取结束')

# ---------------- 随机话题（经准备页进录音页, 原地换题采样） ----------------
def tap_prep_start(lines):
    """准备页点「开始准备」: 仅启动倒计时, 不录音不耗额度; 绕过 DANGER 黑名单"""
    b = find_text(lines, '开始准备')
    if not b: return False
    tap(b['x'] + b['w']//2, b['y'] + b['h']//2, 1.6)
    return True

def wait_record_page(max_wait=40):
    for i in range(max_wait // 2):
        lines = cur(2.0, f'wr{i}')
        pid = page_id(lines)
        if pid == 'topic_record': return lines
        if pid == 'topic_prep':
            # 可能有「跳过准备」按钮
            skip = find_text(lines, '跳过')
            if skip: tap_line(skip, 1.6)
            continue
    return None

def crawl_topics(max_taps=400, max_dup=80):
    st = state_load('topics', {'items': []})
    got = {it['q'] for it in st['items'] if 'q' in it}
    if not recover_to_tab():
        log('FATAL: 回不到训练tab'); return
    # 进入随机话题模块(准备页)
    prep = None
    for attempt in range(4):
        lines = cur(0.4, f'tp_in{attempt}')
        pid = page_id(lines)
        if pid in ('topic_record', 'topic_prep'):
            prep = lines; break
        card = find_text(lines, '面对一个新话题，独立组织语言')
        if card and card['y'] < 1500:
            if tap_line(card, 2.6): continue
        swipe_up(700, 300, 1.0)
    lines = cur(0.4, 'tp_page')
    pid = page_id(lines)
    log(f'话题页类型: {pid}')
    if pid == 'topic_prep':
        if not tap_prep_start(lines):
            log('FATAL: 准备页无开始准备按钮'); return
        lines = wait_record_page()
        if lines is None:
            log('FATAL: 没等到录音页'); return
    elif pid == 'topic_record':
        pass
    else:
        log('FATAL: 不在话题页'); return
    log('进入录音页, 开始采样')
    consec = 0
    for tapn in range(max_taps):
        lines = cur(0.5, f'tp{tapn}')
        pid = page_id(lines)
        if pid != 'topic_record':
            log(f'  tp{tapn}: 页面异常({pid}), 尝试恢复到录音页')
            if not recover_to_tab(): break
            card = find_text(cur(0.3, 'rer'), '面对一个新话题，独立组织语言')
            if card and tap_line(card, 2.6):
                l2 = cur(0.4, 'rer2')
                if page_id(l2) == 'topic_prep' and tap_prep_start(l2):
                    lines = wait_record_page()
                    if lines is None: break
                else:
                    continue
            else:
                continue
        # 题目文本: 题目卡片内文字(y700-1010), 按内容排除固定提示语
        topic_lines = [l for l in lines if l['h'] >= 30 and 700 < l['y'] < 1010
                       and l['x'] > 60 and l['t'] not in ('换一题', '话题')]
        topic_lines = [l for l in topic_lines
                       if '说出你的想法' not in l['t'] and not re.match(r'^5[一-]10秒', l['t'])
                       and '秒内开口' not in l['t'] and '卡住时' not in l['t']
                       and not l['t'].startswith('出。')]
        q = ''.join(l['t'] for l in topic_lines).strip()
        if q and len(q) >= 6 and q not in got:
            got.add(q)
            st['items'].append({'q': q})
            consec = 0
            state_save('topics', st)
            log(f'tp{tapn}: {q[:30]} 累计{len(got)}')
        else:
            consec += 1
            if consec >= max_dup:
                log(f'连续{consec}重复/空, 停止'); break
        sw = find_text(lines, '换一题')
        if not sw or not tap_line(sw, 1.8):
            log('找不到换一题, 尝试恢复')
            back(1.8)
            if not recover_to_tab(): break
            card = find_text(cur(0.3, 'rer3'), '面对一个新话题，独立组织语言')
            if not card or not tap_line(card, 2.6): break
            l2 = cur(0.4, 'rer4')
            if page_id(l2) == 'topic_prep' and tap_prep_start(l2):
                lines = wait_record_page()
                if lines is None: break
    state_save('topics', st)
    log(f'话题收集完成: {len(st["items"])}')

# ---------------- 结构表达 ----------------
def crawl_structure():
    st = {'pages': []}
    if not recover_to_tab():
        log('FATAL: 回不到训练tab'); return
    for attempt in range(3):
        lines = cur(0.4, f'st_in{attempt}')
        if page_id(lines) == 'structure': break
        card = find_text(lines, '学会有重点、有顺序地讲清观点') or find_text(lines, '结构表达')
        if card and card['y'] < 1500:
            if tap_line(card, 2.6): continue
        swipe_up(700, 300, 1.0)
    seen_all = set(); stale = 0
    for s in range(8):
        lines = cur(0.4, f'st{s}')
        pid = page_id(lines)
        cur_t = [x['t'] for x in lines if x['t'] and x['y'] > 130 and '开口练表达' not in x['t']]
        new = [t for t in cur_t if t not in seen_all]
        seen_all.update(cur_t)
        st['pages'].append(new)
        if not new:
            stale += 1
            if stale >= 2: break
        else: stale = 0
        swipe_up(1000, 320, 1.1)
    state_save('structure', st)
    back(1.8)
    log('结构页完成')

if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'stories'
    if cmd == 'scenes' and len(sys.argv) > 2:
        SCENE_CATS[:] = sys.argv[2].split(',')
    log(f'设备:{SERIAL} 命令:{cmd} 类目:{",".join(SCENE_CATS) if cmd == "scenes" and len(sys.argv) > 2 else "全部"}')
    adb('shell', 'svc', 'power', 'stayon', 'usb')
    if cmd == 'stories': crawl_stories()
    elif cmd == 'scenes': crawl_scenes()
    elif cmd == 'topics': crawl_topics()
    elif cmd == 'structure': crawl_structure()
    else: log('unknown cmd')
