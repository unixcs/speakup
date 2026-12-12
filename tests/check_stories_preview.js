const puppeteer=require('puppeteer-core');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1080,height:700});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 await p.goto('http://127.0.0.1:8060/admin/#/stories',{waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav');
 await p.evaluate(()=>{document.querySelector('[data-action="qt-autotag"]').click();});
 await p.waitForSelector('#autotagText');
 await p.evaluate(()=>{const ta=document.querySelector('#autotagText');ta.value='标题：最后一班公交车\n正文：深夜末班车，司机等一位迟到乘客。\n小类目：日常沟通\n引导讲述关键点1：这段文字讲了什么？';ta.dispatchEvent(new Event('input',{bubbles:true}));});
 await p.evaluate(()=>{document.querySelector('[data-action="autotag-run"]').click();});
 await p.waitForSelector('#recognizePreview table.batch-tbl');
 const r=await p.evaluate(()=>{
   const t=document.querySelector('#recognizePreview table');
   return {cls:t.className, head:[...t.querySelectorAll('thead th')].map(x=>x.innerText.trim()), rows:t.querySelectorAll('tbody tr').length, overflow:document.querySelector('#recognizePreview').scrollWidth-document.querySelector('#recognizePreview').clientWidth};
 });
 console.log(JSON.stringify(r));
 console.log('errors:',errs.length?errs.join(';'):'none');
 await b.close();
})();
