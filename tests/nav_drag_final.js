const path=require('path');const puppeteer=require('puppeteer-core');
const BASE='http://127.0.0.1:8060';
const readOrder=p=>p.evaluate(()=>[...document.querySelectorAll('#sideNav .nav-item[data-nav]')].map(e=>e.getAttribute('data-nav')));
const point=(p,key,where)=>p.evaluate((k,w)=>{const e=document.querySelector('.nav-item[data-nav="'+k+'"]');const r=e.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(w==='before'?r.y+5:r.bottom-5)}},key,where);
(async()=>{
 const login=await fetch(BASE+'/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1280,height:900});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 await p.goto(BASE+'/admin/#/dashboard',{waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav .nav-item[data-nav]');
 await p.evaluate(()=>localStorage.removeItem('speakup_nav_order_v1'));
 await p.reload({waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav .nav-item[data-nav]');
 await new Promise(r=>setTimeout(r,400));
 const initial=await readOrder(p);
 console.log('1 初始:',initial.join(','));

 await p.setDragInterception(true);
 // A：冲突处理 → 今日推荐之前
 await p.mouse.up().catch(()=>{});
 let from=await point(p,'scene_conflict','mid'),to=await point(p,'daily_pool','before');
 let dt=await p.mouse.drag(from,to);await p.mouse.dragEnter(to,dt);await p.mouse.dragOver(to,dt);
 const mark1=await p.evaluate(()=>document.querySelector('[data-nav="daily_pool"]').className);
 await p.mouse.drop(to,dt);await p.mouse.up().catch(()=>{});await new Promise(r=>setTimeout(r,350));
 const afterA=await readOrder(p);
 console.log('2 A拖到上方:',afterA.join(','),'| 插入线:',mark1.includes('nav-drop-before'));
 await p.reload({waitUntil:'networkidle2'});await p.waitForSelector('#sideNav .nav-item[data-nav]');await new Promise(r=>setTimeout(r,350));
 console.log('3 刷新保持:',JSON.stringify(await readOrder(p))===JSON.stringify(afterA));

 // B：随机话题 → 求职面试之后（验证 after 分支）
 await p.mouse.up().catch(()=>{});
 from=await point(p,'topics','mid');to=await point(p,'scene_job','after');
 dt=await p.mouse.drag(from,to);await p.mouse.dragEnter(to,dt);await p.mouse.dragOver(to,dt);
 const mark2=await p.evaluate(()=>document.querySelector('[data-nav="scene_job"]').className);
 await p.mouse.drop(to,dt);await p.mouse.up().catch(()=>{});await new Promise(r=>setTimeout(r,350));
 const afterB=await readOrder(p);
 const iTopic=afterB.indexOf('topics'),iJob=afterB.indexOf('scene_job');
 console.log('4 B拖到下方:',afterB.join(','),'| 插入线:',mark2.includes('nav-drop-after'),'| 随机话题紧随求职面试:',iTopic===iJob+1);
 await p.screenshot({path:path.join(__dirname,'shots','nav_dragged.png')});

 // 拖完后点击仍可跳转
 await new Promise(r=>setTimeout(r,400));
 await p.evaluate(()=>document.querySelector('[data-nav="scene_work"]').click());
 await new Promise(r=>setTimeout(r,1200));
 console.log('5 点击跳转:',JSON.stringify(await p.evaluate(()=>({hash:location.hash,title:(document.querySelector('h1')||{}).innerText||''}))));

 // 恢复默认
 await p.evaluate(()=>document.querySelector('[data-action="nav-reset"]').click());
 await new Promise(r=>setTimeout(r,400));
 console.log('6 恢复默认:',JSON.stringify(await readOrder(p))===JSON.stringify(initial));
 console.log('errors:',errs.length?errs.join(' | '):'none');
 await b.close();
})().catch(e=>{console.error('FAIL',e.message);process.exit(1)});
