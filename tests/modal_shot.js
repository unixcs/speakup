const path=require('path');const puppeteer=require('puppeteer-core');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];
 p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1280,height:820});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 await p.goto('http://127.0.0.1:8060/admin/#/scene_job',{waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav');
 await new Promise(r=>setTimeout(r,600));
 await p.evaluate(()=>{const b=document.querySelector('[data-action="qt-autotag"]');if(b)b.click();});
 await p.waitForSelector('#autotagText');
 await new Promise(r=>setTimeout(r,400));
 await p.screenshot({path:path.join(__dirname,'shots','modal.png')});
 console.log('errors:',errs.length?errs.join(';'):'none');
 await b.close();
})();
