const path=require('path');const puppeteer=require('puppeteer-core');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();await p.setViewport({width:1280,height:820});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for(const k of ['scene_public','scene_biz']){
  await p.goto('http://127.0.0.1:8060/admin/#/'+k,{waitUntil:'networkidle2'});
  await p.waitForSelector('#qtOpener');await new Promise(r=>setTimeout(r,600));
  await p.screenshot({path:path.join(__dirname,'shots','label_form_'+k+'.png')});
 }
 await b.close();console.log('ok');
})();
