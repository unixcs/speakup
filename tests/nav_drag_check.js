const path=require('path');const puppeteer=require('puppeteer-core');
const BASE='http://127.0.0.1:8060';
const readOrder=p=>p.evaluate(()=>[...document.querySelectorAll('#sideNav .nav-item[data-nav]')].map(e=>e.getAttribute('data-nav')));
(async()=>{
 const login=await fetch(BASE+'/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1280,height:900});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t);localStorage.removeItem('speakup_nav_order_v1')}catch(e){}},login.token);
 await p.goto(BASE+'/admin/#/dashboard',{waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav .nav-item[data-nav]');
 await new Promise(r=>setTimeout(r,600));
 const before=await readOrder(p);
 console.log('1 初始顺序:',JSON.stringify(before));

 await p.setDragInterception(true);
 const from=await p.evaluate(()=>{const e=document.querySelector('.nav-item[data-nav="scene_conflict"]');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});
 const to=await p.evaluate(()=>{const e=document.querySelector('.nav-item[data-nav="daily_pool"]');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+4}});
 await p.mouse.move(from.x,from.y);
 await p.mouse.down();
 await p.mouse.move(from.x,from.y-10,{steps:4});
 await p.mouse.move(to.x,to.y,{steps:12});
 await new Promise(r=>setTimeout(r,200));
 const mark=await p.evaluate(()=>{const e=document.querySelector('.nav-item[data-nav="daily_pool"]');return e.className});
 await p.mouse.up();
 await new Promise(r=>setTimeout(r,500));
 const after=await readOrder(p);
 console.log('2 拖拽后:',JSON.stringify(after),'标记:',mark);
 const saved=await p.evaluate(()=>localStorage.getItem('speakup_nav_order_v1'));
 console.log('3 持久化:',saved);
 await p.screenshot({path:path.join(__dirname,'shots','nav_dragged.png')});

 await p.reload({waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav .nav-item[data-nav]');
 await new Promise(r=>setTimeout(r,500));
 const reloaded=await readOrder(p);
 console.log('4 刷新后:',JSON.stringify(reloaded),'保持:',JSON.stringify(reloaded)===JSON.stringify(after));

 // 拖完后单击菜单应能正常跳转
 await p.evaluate(()=>document.querySelector('.nav-item[data-nav="scene_work"]').click());
 await new Promise(r=>setTimeout(r,1200));
 console.log('5 点击跳转:',await p.evaluate(()=>({hash:location.hash,title:document.querySelector('h1')?document.querySelector('h1').innerText.trim():''})));

 // 恢复默认
 await p.evaluate(()=>document.querySelector('[data-action="nav-reset"]').click());
 await new Promise(r=>setTimeout(r,500));
 const reset=await readOrder(p);
 console.log('6 恢复默认:',JSON.stringify(reset),'一致:',JSON.stringify(reset)===JSON.stringify(before));
 console.log('errors:',errs.length?errs.join(' | '):'none');
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
