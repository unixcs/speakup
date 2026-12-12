const path=require('path');const puppeteer=require('puppeteer-core');
const parts=[];
parts.push(['标题：自我介绍','场景描述：面试开场，面试官请你做自我介绍。','面试官问：请简单做一下自我介绍。','小类目：自我介绍','提示要点1：个人基础信息','提示要点2：相关经历','提示要点3：求职意向','参考回应：您好，我叫林舟，2021 年毕业于华中科技大学计算机专业。过去三年我在一家 SaaS 公司做后端开发，主要负责订单与结算模块，把结算链路的对账差错率从千分之三降到万分之二。这次应聘贵司的后端岗位，是因为你们在供应链场景的深度和我过去做的结算业务很接近。'].join('\n'));
for(let i=2;i<=10;i++){
 parts.push(['标题：面试题 '+i,'场景描述：这是第 '+i+' 道题的场景描述，用来占用两行左右的高度。','面试官问：这是第 '+i+' 个问题吗？','小类目：专业能力','提示要点1：要点 A'+i,'提示要点2：要点 B'+i,'提示要点3：要点 C'+i,'参考回应：第 '+i+' 题的参考回应内容，长度中等，用于验证长表格在有限高度内的滚动表现是否自然、表头是否粘住。'].join('\n'));
}
const text=parts.join('\n\n');
(async()=>{
 const login=await fetch('http://127.0.0.1:8060/admin/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));
 await p.setViewport({width:1080,height:700});
 await p.evaluateOnNewDocument(t=>{try{localStorage.setItem('speakup_admin_token',t)}catch(e){}},login.token);
 await p.goto('http://127.0.0.1:8060/admin/#/scene_job',{waitUntil:'networkidle2'});
 await p.waitForSelector('#sideNav');
 await new Promise(r=>setTimeout(r,600));
 await p.evaluate(()=>{document.querySelector('[data-action="qt-autotag"]').click();});
 await p.waitForSelector('#autotagText');
 await p.evaluate(t=>{const ta=document.querySelector('#autotagText');ta.value=t;ta.dispatchEvent(new Event('input',{bubbles:true}));},text);
 await p.evaluate(()=>{document.querySelector('[data-action="autotag-run"]').click();});
 await p.waitForSelector('#recognizePreview table');
 await new Promise(r=>setTimeout(r,500));
 const info=await p.evaluate(()=>{
   const m=document.querySelector('.modal.recog').getBoundingClientRect();
   const pv=document.querySelector('#recognizePreview');
   const th=document.querySelector('#recognizePreview thead th').getBoundingClientRect();
   const foot=document.querySelector('.modal-foot').getBoundingClientRect();
   return {modal:{w:Math.round(m.width),h:Math.round(m.height),top:Math.round(m.top),bottom:Math.round(m.bottom)},rows:document.querySelectorAll('#recognizePreview tbody tr').length,preview:{w:Math.round(pv.clientWidth),h:Math.round(pv.clientHeight),scrollH:pv.scrollHeight,overflowX:pv.scrollWidth-pv.clientWidth},headTop:Math.round(th.top-pv.getBoundingClientRect().top),footVisible:foot.bottom<=innerHeight};
 });
 console.log(JSON.stringify(info));
 console.log('errors:',errs.length?errs.join(';'):'none');
 await p.screenshot({path:path.join(__dirname,'shots','recog_10rows.png')});
 await b.close();
})();
