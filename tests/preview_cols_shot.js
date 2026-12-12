const path=require('path');const puppeteer=require('puppeteer-core');
const text=[
 '标题：自我介绍',
 '场景描述：面试开场，面试官请你做自我介绍。',
 '面试官问：请简单做一下自我介绍。',
 '小类目：自我介绍',
 '提示要点1：个人基础信息',
 '提示要点2：相关经历',
 '提示要点3：求职意向',
 '参考回应：您好，我叫林舟，2021 年毕业于华中科技大学计算机专业。过去三年我在一家 SaaS 公司做后端开发，主要负责订单与结算模块，把结算链路的对账差错率从千分之三降到万分之二。我平时关注工程效率，主导过一次内部脚手架改造，让新项目初始化从两天缩短到半小时。这次应聘贵司的后端岗位，是因为你们在供应链场景的深度和我过去做的结算业务很接近，我希望把这块经验继续做深。',
 '',
 '标题：你的优点和缺点',
 '场景描述：面试官想了解你的自我认知。',
 '面试官问：说说你的优点和缺点？',
 '小类目：自我介绍',
 '提示要点1：优点贴合岗位',
 '提示要点2：缺点不影响本职',
 '参考回应：优点是遇到模糊需求会主动拆解，先画清楚边界再动手；缺点是公开表达偏紧张，我在刻意练习，最近两次评审都提前准备提纲。',
 '',
 '标题：职业规划',
 '场景描述：面试官判断你是否稳定。',
 '面试官问：你未来三年的职业规划是什么？',
 '小类目：职业规划',
 '提示要点1：短期熟悉业务',
 '提示要点2：中期独立负责模块'
].join('\n');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1080,height:700});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 await p.goto('http://127.0.0.1:8060/admin/#/scene_job',{waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav');
 await new Promise(r=>setTimeout(r,700));
 await p.evaluate(()=>{const b=document.querySelector('[data-action="qt-autotag"]');if(b)b.click();});
 await p.waitForSelector('#autotagText');
 await p.evaluate(t=>{const ta=document.querySelector('#autotagText');ta.value=t;ta.dispatchEvent(new Event('input',{bubbles:true}));},text);
 await p.evaluate(()=>{const b=document.querySelector('[data-action="autotag-run"]');if(b)b.click();});
 await p.waitForSelector('#recognizePreview table.batch-tbl');
 await new Promise(r=>setTimeout(r,400));
 const info=await p.evaluate(()=>{
   const t=document.querySelector('#recognizePreview table.batch-tbl');
   return {head:[...t.querySelectorAll('thead th')].map(x=>x.innerText.trim()),rows:[...t.querySelectorAll('tbody tr')].map(tr=>[...tr.querySelectorAll('td')].map(td=>{const s=td.querySelector('select');return s?(s.options[s.selectedIndex]||{}).text:(td.innerText||'').replace(/\s+/g,' ').trim();})),scroll:{w:t.scrollWidth,box:document.querySelector('#recognizePreview').clientWidth}};
 });
 console.log(JSON.stringify(info,null,1));
 console.log('errors:',errs.length?errs.join(';'):'none');
 await p.screenshot({path:path.join(__dirname,'shots','recognize_cols.png')});
 await b.close();
})();
