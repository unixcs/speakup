const puppeteer=require('puppeteer-core');
const BASE='http://127.0.0.1:8060';
(async()=>{
 const login=await fetch(BASE+'/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();await p.setViewport({width:1280,height:800});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for(const [key,expect] of [['scene_work','对方问'],['scene_public','现场要求'],['scene_biz','合作方问'],['scene_conflict','对方说']]){
  await p.goto(BASE+'/admin/#/'+key,{waitUntil:'networkidle2'});
  await p.waitForSelector('[data-action="qt-batch"]');await new Promise(r=>setTimeout(r,400));
  await p.evaluate(()=>document.querySelector('[data-action="qt-batch"]').click());
  await p.waitForSelector('[data-action="batch-template"]');
  const r=await p.evaluate(()=>{
   let cap=null;const orig=XLSX.writeFile;
   XLSX.writeFile=(wb,name)=>{cap={name,head:XLSX.utils.sheet_to_json(wb.Sheets['题目'],{header:1})[0]}};
   document.querySelector('[data-action="batch-template"]').click();
   XLSX.writeFile=orig;return cap;
  });
  console.log(key, JSON.stringify(r), r&&r.head.includes(expect)?'✅':'❌');
  await p.evaluate(()=>{const b=document.querySelector('.modal-foot [data-action="close-modal"]');if(b)b.click()});
  await new Promise(r=>setTimeout(r,200));
 }
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
