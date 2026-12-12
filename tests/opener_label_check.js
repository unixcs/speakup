const path=require('path');const puppeteer=require('puppeteer-core');
const BASE='http://127.0.0.1:8060';
const BOARDS=[
 ['scene_job','面试官问','对话中会怎么问'],['scene_work','对方问','对方会怎么问'],['scene_daily','对方问','对方会怎么问'],
 ['scene_public','现场要求','现场给出的任务或要求'],['scene_biz','合作方问','合作方提出的问题'],['scene_conflict','对方说','对方说了什么']
];
(async()=>{
 const login=await fetch(BASE+'/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1280,height:900});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for (const [key,expect,hintText] of BOARDS){
  await p.goto(BASE+'/admin/#/'+key,{waitUntil:'networkidle2'});
  await p.waitForSelector('#qtOpener');await new Promise(r=>setTimeout(r,500));
  const form=await p.evaluate(()=>{
   const spans=[...document.querySelectorAll('.quick-topic-body .field > span')].map(x=>x.innerText.replace(/\s+/g,' ').trim());
   const foot=document.querySelector('.quick-topic-body .qt-foot');
   return {openerSpan:spans.find(x=>/面试官问|对方问|现场要求|合作方问|对方说/.test(x))||'',foot:foot?foot.innerText:'',ph:document.querySelector('#qtOpener').placeholder};
  });
  await p.evaluate(()=>document.querySelector('[data-action="qt-autotag"]').click());
  await p.waitForSelector('#autotagText');
  const hint=await p.evaluate(()=>({tip:document.querySelector('.qt-tip').innerText,ph:document.querySelector('#autotagText').placeholder}));
  const text='标题：测试题目\n场景描述：交流进行到中段。\n'+expect+'：这是提问内容。\n小类目：自我介绍\n提示要点1：要点A\n参考回应：这是回应。';
  await p.evaluate(t=>{const ta=document.querySelector('#autotagText');ta.value=t;ta.dispatchEvent(new Event('input',{bubbles:true}))},text);
  await p.evaluate(()=>document.querySelector('[data-action="autotag-run"]').click());
  await p.waitForSelector('#recognizePreview table.batch-tbl');
  const pv=await p.evaluate(()=>{
   const t=document.querySelector('#recognizePreview table.batch-tbl');
   const ths=[...t.querySelectorAll('thead th')].map(x=>x.innerText.trim());
   const td=[...t.querySelectorAll('tbody tr:first-child td')];
   const idx=ths.findIndex(x=>/面试官问|对方问|现场要求|合作方问|对方说/.test(x));
   return {head:ths,ask:idx>=0?td[idx].innerText.trim():'（无此列）'};
  });
  const ok=form.openerSpan.startsWith(expect)&&form.openerSpan.includes(hintText)&&form.ph.length>4&&form.foot.includes(expect)&&hint.tip.includes(expect+'：')&&hint.ph.includes(expect+'：')&&pv.head.some(x=>x===expect)&&pv.ask.includes('这是提问内容');
  console.log((ok?'✅':'❌')+' '+key+' 期望「'+expect+'」',JSON.stringify({span:form.openerSpan,ph:form.ph,foot:form.foot.includes(expect),hint:hint.tip.includes(expect+'：'),head:pv.head,ask:pv.ask}));
  if(key==='scene_work'||key==='scene_public') await p.screenshot({path:path.join(__dirname,'shots','label_'+key+'.png')});
  await p.evaluate(()=>{const btn=document.querySelector('.modal-foot [data-action="close-modal"]');if(btn)btn.click()});
  await new Promise(r=>setTimeout(r,250));
 }
 console.log('errors:',errs.length?errs.join(' | '):'none');
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
