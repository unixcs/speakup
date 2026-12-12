const puppeteer=require('puppeteer-core');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for (const w of [1080,1280,1440,1920]) {
   await p.setViewport({width:w,height:760});
   await p.goto('http://127.0.0.1:8060/admin/#/scene_job',{waitUntil:'networkidle2'});
   await p.waitForSelector('#sideNav');
   await p.evaluate(()=>{const b=document.querySelector('[data-action="qt-autotag"]');if(b)b.click();});
   await p.waitForSelector('#autotagText');
   await p.evaluate(()=>{const ta=document.querySelector('#autotagText');ta.value='标题：自我介绍\n场景描述：开场\n小类目：自我介绍';ta.dispatchEvent(new Event('input',{bubbles:true}));});
   await p.evaluate(()=>{document.querySelector('[data-action="autotag-run"]').click();});
   await p.waitForSelector('#recognizePreview table.batch-tbl');
   const r=await p.evaluate(()=>{
     const pv=document.querySelector('#recognizePreview'), t=pv.querySelector('table');
     return {vw:innerWidth, modal:Math.round(document.querySelector('.modal').getBoundingClientRect().width), preview:pv.clientWidth, table:t.getBoundingClientRect().width, overflow:pv.scrollWidth-pv.clientWidth};
   });
   console.log(JSON.stringify(r));
   await p.evaluate(()=>{document.querySelector('.modal-foot [data-action="close-modal"]').click();});
   await new Promise(r=>setTimeout(r,200));
 }
 await b.close();
})();
