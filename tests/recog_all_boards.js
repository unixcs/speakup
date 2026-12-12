const path=require('path');const puppeteer=require('puppeteer-core');
const cases=[
 {key:'daily_pool',text:'压力最大的时候，你会怎么给自己减压？，情绪、观点\n说说一部你看了不止一遍的电影，兴趣、故事'},
 {key:'topics',text:'压力最大的时候，你会怎么给自己减压？，情绪、观点\n说说一部你看了不止一遍的电影，兴趣、故事'},
 {key:'stories',text:'标题：最后一班公交车\n正文：深夜末班车，司机等一位迟到乘客，车上的人都在看表。\n小类目：日常沟通\n引导讲述关键点1：这段文字讲了什么？\n引导讲述关键点2：你最想复述哪一处？\n\n标题：雨夜的门\n正文：他敲了三下门，没人应。\n小类目：日常沟通\n引导讲述关键点1：主角当时在想什么？'},
 {key:'scene_job',text:'标题：自我介绍\n场景描述：面试开场，面试官请你做自我介绍。\n面试官问：请简单做一下自我介绍。\n小类目：自我介绍\n提示要点1：个人基础信息\n提示要点2：相关经历\n参考回应：您好，我叫林舟，过去三年做后端开发，主要负责订单与结算模块。这次应聘是因为贵司在供应链场景的深度和我过去做的业务很接近，希望继续做深。\n\n标题：职业规划\n场景描述：面试官判断你是否稳定。\n面试官问：你未来三年的规划是什么？\n小类目：职业规划\n提示要点1：短期熟悉业务'}
];
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1080,height:700});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 for (const c of cases){
  await p.goto('http://127.0.0.1:8060/admin/#/'+c.key,{waitUntil:'networkidle2'});
  await p.waitForSelector('#sideNav');
  await new Promise(r=>setTimeout(r,600));
  await p.evaluate(()=>{const b=document.querySelector('[data-action="qt-autotag"]');if(b)b.click();});
  await p.waitForSelector('#autotagText');
  const inputSize=await p.evaluate(()=>{const m=document.querySelector('.modal');const r=m.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)}});
  await p.evaluate(t=>{const ta=document.querySelector('#autotagText');ta.value=t;ta.dispatchEvent(new Event('input',{bubbles:true}));},c.text);
  await p.evaluate(()=>{document.querySelector('[data-action="autotag-run"]').click();});
  await p.waitForSelector('#recognizePreview');
  await new Promise(r=>setTimeout(r,400));
  const info=await p.evaluate(()=>{
   const m=document.querySelector('.modal.recog');const mr=m.getBoundingClientRect();
   const pv=document.querySelector('#recognizePreview');
   return {modal:{w:Math.round(mr.width),h:Math.round(mr.height)},preview:{w:Math.round(pv.getBoundingClientRect().width),h:Math.round(pv.getBoundingClientRect().height)},head:[...document.querySelectorAll('#recognizePreview thead th')].map(x=>x.innerText.trim()),rows:document.querySelectorAll('#recognizePreview tbody tr').length,overflowX:pv.scrollWidth-pv.clientWidth};
  });
  console.log(c.key, JSON.stringify({inputSize,...info}));
  await p.screenshot({path:path.join(__dirname,'shots','recog_'+c.key+'.png')});
  await p.evaluate(()=>{document.querySelector('.modal-foot [data-action="close-modal"]').click();});
  await new Promise(r=>setTimeout(r,300));
 }
 console.log('errors:',errs.length?errs.join(';'):'none');
 await b.close();
})();
