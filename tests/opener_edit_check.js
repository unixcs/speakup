const puppeteer=require('puppeteer-core');const BASE='http://127.0.0.1:8060';
(async()=>{
 const login=await fetch(BASE+'/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();await p.setViewport({width:1280,height:850});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for(const [key,expect] of [['scene_work','对方问'],['scene_public','现场要求'],['scene_conflict','对方说']]){
  await p.goto(BASE+'/admin/#/'+key,{waitUntil:'networkidle2'});
  await p.waitForSelector('table.data tbody tr');await new Promise(r=>setTimeout(r,500));
  const clicked=await p.evaluate(()=>{const btn=document.querySelector('[data-action="edit-item"]');if(btn){btn.click();return true}return false});
  if(!clicked){console.log(key,'无题目可编辑，跳过');continue}
  await p.waitForSelector('#storyEditForm');await new Promise(r=>setTimeout(r,300));
  const label=await p.evaluate(()=>[...document.querySelectorAll('#storyEditForm .field > span')].map(x=>x.innerText.replace(/\s+/g,' ').trim()).find(x=>/面试官问|对方问|现场要求|合作方问|对方说/.test(x))||'');
  console.log(key,label,label.startsWith(expect)?'✅':'❌');
  await p.evaluate(()=>document.querySelector('.modal-foot [data-action="close-modal"]').click());
  await new Promise(r=>setTimeout(r,200));
 }
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
