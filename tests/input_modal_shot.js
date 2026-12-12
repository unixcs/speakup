const path=require('path');const puppeteer=require('puppeteer-core');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();
 await p.setViewport({width:1080,height:760});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for (const k of ['scene_job','topics']) {
  await p.goto('http://127.0.0.1:8060/admin/#/'+k,{waitUntil:'networkidle2'});
  await p.waitForSelector('#sideNav');
  await new Promise(r=>setTimeout(r,500));
  await p.evaluate(()=>{document.querySelector('[data-action="qt-autotag"]').click();});
  await p.waitForSelector('#autotagText');
  await new Promise(r=>setTimeout(r,350));
  const m=await p.evaluate(()=>{const r=document.querySelector('.modal').getBoundingClientRect();const ta=document.querySelector('#autotagText').getBoundingClientRect();return {modal:{w:Math.round(r.width),h:Math.round(r.height)},textarea:{w:Math.round(ta.width),h:Math.round(ta.height)}}});
  console.log(k, JSON.stringify(m));
  await p.screenshot({path:path.join(__dirname,'shots','input_'+k+'.png')});
  await p.evaluate(()=>{document.querySelector('.modal-foot [data-action="close-modal"]').click();});
  await new Promise(r=>setTimeout(r,250));
 }
 await b.close();
})();
