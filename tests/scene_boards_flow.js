const puppeteer=require('puppeteer-core');
const BASE='http://127.0.0.1:8060';
(async()=>{
 const login=await fetch(BASE+'/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const H={'X-Admin-Token':login.token};
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1280,height:900});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 const go=async k=>{await p.goto(BASE+'/admin/#/'+k,{waitUntil:'networkidle2'});await p.waitForSelector('#qtTitle');await new Promise(r=>setTimeout(r,500));};
 const fill=async(title)=>p.evaluate(t=>{
   const set=(s,v)=>{const e=document.querySelector(s);if(!e)throw new Error('missing '+s);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));};
   set('#qtTitle',t);set('#qtBody','测试场景描述。');set('#qtOpener','面试官提问？');
   document.querySelectorAll('.st-question').forEach((e,i)=>{e.value='测试要点'+(i+1);});
   set('#qtRef','测试参考回应。');
   const sel=document.querySelector('#qtCategory');sel.value='19';sel.dispatchEvent(new Event('change',{bubbles:true}));
 },title);
 const findRow=(text)=>p.evaluate(t=>{
   const r=[...document.querySelectorAll('table tbody tr')].find(x=>x.innerText.includes(t));
   return r?r.innerText.replace(/\s+/g,' ').trim().slice(0,100):null;
 },text);

 await go('scene_work');await fill('测试-职场沟通-勿删');
 await p.evaluate(()=>document.querySelector('[data-action="qt-save"]').click());
 await new Promise(r=>setTimeout(r,700));
 console.log('1 存草稿:',JSON.stringify({row:await findRow('测试-职场沟通-勿删')}));

 await p.evaluate(()=>{
   const r=[...document.querySelectorAll('table tbody tr')].find(x=>x.innerText.includes('测试-职场沟通-勿删'));
   const btn=r&&r.querySelector('[data-action="draft-pub"]');
   if(!btn)throw new Error('no draft-pub');btn.click();
 });
 await new Promise(r=>setTimeout(r,1200));
 let data=await fetch(BASE+'/admin/api/scenes',{headers:H}).then(r=>r.json());
 let arr=(data&&(data.items||data.scenes))||[];
 let hit=arr.find(x=>x.title==='测试-职场沟通-勿删');
 console.log('2 上架:',JSON.stringify({found:!!hit,category:hit&&hit.category,tips:hit&&hit.tips,opener:hit&&hit.opener,ref:hit&&hit.ref_answer}));

 await p.evaluate(()=>{
   const r=[...document.querySelectorAll('table tbody tr')].find(x=>x.innerText.includes('测试-职场沟通-勿删'));
   const btn=r&&r.querySelector('[data-action="edit-item"]');
   if(!btn)throw new Error('no edit btn');btn.click();
 });
 await p.waitForSelector('#storyEditForm',{timeout:5000});
 const prefill=await p.evaluate(()=>({title:document.querySelector('#stEditTitle').value,body:document.querySelector('#stEditBody').value,opener:document.querySelector('#stEditOpener').value,ref:document.querySelector('#stEditRef').value,q:[...document.querySelectorAll('#storyEditForm .st-question')].map(e=>e.value).filter(Boolean)}));
 await p.evaluate(()=>{document.querySelector('#stEditTitle').value='测试-职场沟通-已改';});
 await p.evaluate(()=>{document.querySelector('#storyEditForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
 await new Promise(r=>setTimeout(r,1200));
 data=await fetch(BASE+'/admin/api/scenes',{headers:H}).then(r=>r.json());arr=(data&&(data.items||data.scenes))||[];
 hit=arr.find(x=>x.id&&x.title==='测试-职场沟通-已改');
 console.log('3 编辑:',JSON.stringify({prefill,after:hit?{title:hit.title,category:hit.category,body:hit.description,opener:hit.opener,ref:hit.ref_answer}:null}));

 // 草稿隔离：商务对接存草稿后，职场沟通不应出现
 await go('scene_biz');await fill('测试-商务对接-勿删');
 await p.evaluate(()=>document.querySelector('[data-action="qt-save"]').click());
 await new Promise(r=>setTimeout(r,600));
 const bizRow=await findRow('测试-商务对接-勿删');
 await go('scene_work');
 const workRow=await findRow('测试-商务对接-勿删');
 const workOwn=await findRow('测试-职场沟通-勿删')||await findRow('测试-职场沟通-已改');
 console.log('4 草稿隔离:',JSON.stringify({bizHas:bizRow,workHas:bizRow&&false,workRow:workOwn,bizKeyInWork:!!workRow}));
 console.log('errors:',errs.length?errs.join(' | '):'none');
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
