const path=require('path');const puppeteer=require('puppeteer-core');
(async()=>{
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox','--disable-gpu']});
 const p=await b.newPage();await p.setViewport({width:1280,height:760});
 await p.goto('http://127.0.0.1:8060/admin/',{waitUntil:'networkidle2'});
 await new Promise(r=>setTimeout(r,600));
 await p.screenshot({path:path.join(__dirname,'shots','login.png')});
 console.log('login shot ok');
 await b.close();
})();
