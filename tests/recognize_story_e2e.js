// 求职面试「自动识别题目」端到端测试（真实后台页面 + 无头 Chrome）
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const BASE = 'http://127.0.0.1:8060';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const inputs = [
  {
    name: 'E2E-1 参考回应分多段（空行分隔）',
    text: [
      '标题：说说你最大的缺点',
      '场景描述：面试官想看你是否有自我认知。',
      '面试官问：说说你最大的缺点？',
      '小类目：自我介绍',
      '提示要点1：挑真实但不致命的缺点',
      '参考回应：我过去在公开表达上比较紧张，开会发言容易准备过度。',
      '',
      '后来我主动承担了两次项目汇报，把发言拆成提纲，情况有明显改善。'
    ].join('\n')
  },
  {
    name: 'E2E-2 一行竖线（含面试官问）',
    text: '标题：你怎么看待加班｜场景描述：面试尾声，聊到工作强度。｜面试官问：你怎么看待加班？｜小类目：薪资与反问｜提示要点1：先确认岗位节奏｜提示要点2：说明自己的边界'
  }
];

(async () => {
  const login = await fetch(BASE + '/admin/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  }).then((r) => r.json());

  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--window-size=1440,1000']
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: 1440, height: 1000 });
  await page.evaluateOnNewDocument((t) => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, login.token);
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2', timeout: 30000 });
  await page.waitForSelector('#sideNav', { timeout: 15000 });

  const report = [];
  for (const input of inputs) {
    // 打开「自动识别题目」弹窗
    await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('[data-action="qt-autotag"]'))[0];
      if (btn) btn.click();
    });
    await page.waitForSelector('#autotagText', { timeout: 8000 });
    await page.evaluate((txt) => {
      const ta = document.querySelector('#autotagText');
      ta.value = txt;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }, input.text);
    await page.evaluate(() => {
      const b = document.querySelector('[data-action="autotag-run"]');
      if (b) b.click();
    });
    await page.waitForSelector('#recognizePreview table.batch-tbl', { timeout: 8000 });
    const table = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('#recognizePreview table.batch-tbl tbody tr'));
      return rows.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => {
        const sel = td.querySelector('select');
        return sel ? '［' + (sel.options[sel.selectedIndex] || {}).text + '］' : (td.innerText || '').replace(/\s+/g, ' ').trim();
      }));
    });
    const head = await page.evaluate(() =>
      Array.from(document.querySelectorAll('#recognizePreview table.batch-tbl thead th')).map((th) => th.innerText.trim()));
    report.push({ name: input.name, head, table, rows: table.length });
    // 关闭弹窗，进入下一个用例
    await page.evaluate(() => {
      const b = document.querySelector('.modal-foot [data-action="close-modal"]');
      if (b) b.click();
    });
    await new Promise((r) => setTimeout(r, 400));
  }

  await browser.close();

  const lines = ['# 求职面试 · 自动识别题目 界面实测', '', '页面：' + BASE + '/admin/#/scene_job', ''];
  report.forEach((r) => {
    lines.push('## ' + r.name);
    lines.push('');
    lines.push('- 识别出 **' + r.rows + '** 条（表头：' + r.head.join(' | ') + '）');
    lines.push('');
    lines.push('| # | ' + r.head.join(' | ') + ' |');
    lines.push('|' + '---|'.repeat(r.head.length + 1));
    r.table.forEach((cells, i) => {
      lines.push('| ' + (i + 1) + ' | ' + cells.map((c) => String(c).replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |');
    });
    lines.push('');
  });
  lines.push('JS 报错：' + (errors.length ? errors.join('; ') : '无'));
  fs.writeFileSync(path.join(__dirname, 'recognize_story_e2e_result.md'), lines.join('\n'), 'utf8');
  console.log(lines.join('\n'));
})().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
