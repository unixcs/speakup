const path=require('path');const puppeteer=require('puppeteer-core');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1080,height:720});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for (const k of ['scene_job','daily_pool']) {
  await p.goto('http://127.0.0.1:8060/admin/#/'+k,{waitUntil:'networkidle2'});
  await p.waitForSelector('#sideNav');
  await new Promise(r=>setTimeout(r,500));
  await p.evaluate(()=>{document.querySelector('[data-action="qt-batch"]').click();});
  await new Promise(r=>setTimeout(r,500));
  const m=await p.evaluate(()=>{const el=document.querySelector('.modal');if(!el)return null;const r=el.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height),cls:el.className}});
  console.log(k, JSON.stringify(m));
  await p.screenshot({path:path.join(__dirname,'shots','batch_'+k+'.png')});
  await p.evaluate(()=>{const b=document.querySelector('.modal-foot [data-action="close-modal"]');if(b)b.click();});
  await new Promise(r=>setTimeout(r,250));
 }
 console.log('errors:',errs.length?errs.join(';'):'none');
 await b.close();
})();
