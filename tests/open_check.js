const path=require('path');const puppeteer=require('puppeteer-core');
const BASE='http://127.0.0.1:8060';
(async()=>{
 const login=await fetch(BASE+'/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));p.on('requestfailed',r=>errs.push('REQ FAIL '+r.url()));
 await p.setViewport({width:1280,height:800});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 const out=[];
 for (const k of ['dashboard','daily_pool','topics','stories','scene_job']) {
  const t0=Date.now();
  await p.goto(BASE+'/admin/#/'+k,{waitUntil:'networkidle2',timeout:20000});
  await p.waitForSelector('#sideNav',{timeout:10000});
  await new Promise(r=>setTimeout(r,700));
  const info=await p.evaluate(()=>{
    const rows=document.querySelectorAll('table.data tbody tr').length;
    const title=document.querySelector('.page-title, h1, .view-head h2');
    return {rows, title:title?title.innerText.trim():'', version:(document.querySelector('link[href*="admin.css"]')||{}).href||''};
  });
  out.push({board:k, ms:Date.now()-t0, ...info});
  if(k==='scene_job') await p.screenshot({path:path.join(__dirname,'shots','open_scene_job.png')});
  if(k==='dashboard') await p.screenshot({path:path.join(__dirname,'shots','open_dashboard.png')});
 }
 console.log(JSON.stringify(out,null,1));
 console.log('errors:',errs.length?errs.join(' | '):'none');
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
