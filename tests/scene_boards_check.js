const puppeteer=require('puppeteer-core');
const BOARDS=[
 ['scene_job','求职面试'],['scene_work','职场沟通'],['scene_public','公开表达'],
 ['scene_daily','日常聊天'],['scene_biz','商务对接'],['scene_conflict','冲突处理']
];
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1280,height:800});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for (const [key,label] of BOARDS){
  await p.goto('http://127.0.0.1:8060/admin/#/'+key,{waitUntil:'networkidle2',timeout:20000});
  await p.waitForSelector('#sideNav');
  await new Promise(r=>setTimeout(r,600));
  const ui=await p.evaluate(()=>{
   const q=s=>document.querySelector(s);
   const labels=[...document.querySelectorAll('.quick-topic-body .field > span')].map(x=>x.innerText.replace(/\s+/g,' ').trim());
   const heads=[...document.querySelectorAll('table.data thead th')].map(x=>x.innerText.trim());
   const filters=[...document.querySelectorAll('.filterbar .fbtn, .fbtn')].map(x=>x.innerText.trim()).filter(Boolean);
   return {title:q('h1')?q('h1').innerText.trim():'', labels, heads, filters, hasForm:!!q('#qtTitle'), hasOpener:!!q('#qtOpener'), hasRef:!!q('#qtRef'), hasCat:!!q('#qtCategory'), rows:document.querySelectorAll('table.data tbody tr').length};
  });
  // 识别弹窗文案
  await p.evaluate(()=>{document.querySelector('[data-action="qt-autotag"]').click();});
  await p.waitForSelector('#autotagText');
  const recog=await p.evaluate(()=>{const t=document.querySelector('#autotagText').placeholder;return {four:/面试官问/.test(t)&&/参考回应/.test(t), text:t.replace(/\n/g,' / ').slice(0,80)};});
  await p.evaluate(()=>{document.querySelector('.modal-foot [data-action="close-modal"]').click();});
  await new Promise(r=>setTimeout(r,250));
  // 批量模板表头（不点确认，仅打开弹窗看说明）
  await p.evaluate(()=>{document.querySelector('[data-action="qt-batch"]').click();});
  await new Promise(r=>setTimeout(r,400));
  const batch=await p.evaluate(()=>{const h=document.querySelector('.modal-head h3');return h?h.innerText.trim():'';});
  await p.evaluate(()=>{const b=document.querySelector('.modal-foot [data-action="close-modal"]');if(b)b.click();});
  await new Promise(r=>setTimeout(r,250));
  const ok=ui.title===label+'管理'&&ui.hasForm&&ui.hasOpener&&ui.hasRef&&ui.hasCat&&recog.four&&batch.includes(label);
  console.log((ok?'✅':'❌')+' '+key+' '+label, JSON.stringify({title:ui.title,fields:ui.labels,heads:ui.heads,filters:ui.filters,rows:ui.rows,recog:recog.four,batch}));
 }
 console.log('errors:',errs.length?errs.join(' | '):'none');
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
