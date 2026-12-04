import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {startServer} from '../scripts/serve.mjs';

const model='deepseek-flash',upstream='https://api.deepseek.com/chat/completions';
const server=await startServer(0),browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL,headless:true});
try{
 const page=await browser.newPage({serviceWorkers:'block'});
 const source=(await readFile(new URL('../nota.js',import.meta.url),'utf8')).replace('N.nota={','N.nota={stream,');
 await page.route('**/nota.js',route=>route.fulfill({contentType:'application/javascript',body:source}));
 const calls=[];
 let mode,proxyUnavailable=false;
 const chunk=delta=>'data: '+JSON.stringify({choices:[{delta}]})+'\n\n';
 const sse=delta=>chunk(delta)+'data: [DONE]\n\n';
 const image=body=>body.messages.some(m=>Array.isArray(m.content)&&m.content.some(part=>part.type==='image_url'));
 await page.route(/\/nota\/chat$|api\.deepseek\.com/,async route=>{
  const request=route.request(),url=request.url();
  if(request.method()==='OPTIONS')return route.fulfill({status:204,headers:{
   'Access-Control-Allow-Origin':request.headers().origin,
   'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'authorization,content-type'
  }});
  const body=request.postDataJSON();
  calls.push({body,url,authorization:request.headers().authorization});
  if(proxyUnavailable&&url.endsWith('/nota/chat'))return route.fulfill({status:501,body:'nota has no key here.'});
  if(mode==='image'&&image(body))return route.fulfill({status:400,body:'image refused'});
  if(mode==='image-size'&&image(body))return route.fulfill({status:413,body:'image too large'});
  if(mode==='text-budget')return route.fulfill({status:413,headers:{'X-Notas-Error':'text-budget'},body:'text too long'});
  if(typeof mode==='number')return route.fulfill({status:mode,body:'request refused'});
  if(mode==='empty')return route.fulfill({contentType:'text/event-stream',body:'data: [DONE]\n\n'});
  if(mode==='partial')return route.fulfill({contentType:'text/event-stream',body:chunk({content:'partial'})+'data: {"error":{"message":"lost"}}\n\n'});
  if(mode==='slow')await new Promise(resolve=>setTimeout(resolve,300));
  return route.fulfill({contentType:'text/event-stream',body:sse({content:'answer'})}).catch(error=>{if(mode!=='slow')throw error;});
 });
 await page.addInitScript(()=>localStorage.setItem('notas.tut','done'));
 await page.goto('http://127.0.0.1:'+server.address().port+'/notas.html',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>window.N?.nota?.stream);

 const run=async({pictured=true,cancel=false}={})=>{
  calls.length=0;
  return page.evaluate(async({pictured,cancel})=>{
   const control=new AbortController();
   let text='',fallbacks=0;
   if(cancel)setTimeout(()=>control.abort(),100);
   const picture=pictured?{url:'data:image/jpeg;base64,AAAA',w:1,h:1}:null;
   try{
    await N.nota.stream('what is this','page context',piece=>text+=piece,control.signal,picture,()=>fallbacks++);
    return {text,fallbacks};
   }catch(error){return {text,fallbacks,error:true};}
  },{pictured,cancel});
 };
 const checkCalls=expectedImages=>{
  assert.deepEqual(calls.map(({body})=>[body.model,body.reasoning_effort,image(body)]),
   expectedImages.map(pictured=>[model,'none',pictured]));
 };

 assert.deepEqual(await run(),{text:'answer',fallbacks:0});
 checkCalls([true]);
 assert.deepEqual(await run({pictured:false}),{text:'answer',fallbacks:0});
 checkCalls([false]);

 calls.length=0;
 assert.equal(await page.evaluate(()=>N.nota.askText('what does this passage say?','selected PDF text',()=>{},new AbortController().signal)),'answer');
 checkCalls([false]);
 assert.match(calls[0].body.messages[1].content,/selected PDF text/);

 for(const failure of ['image','image-size']){
  mode=failure;
  assert.deepEqual(await run(),{text:'answer',fallbacks:1});
  checkCalls([true,false]);
  assert.match(calls[1].body.messages[1].content,/page context/);
 }
 for(const failure of [401,402,403,429,503,'empty','partial','text-budget']){
  mode=failure;
  const result=await run();
  assert.equal(result.error,true,String(failure));
  assert.equal(result.fallbacks,0,String(failure));
  checkCalls([true]);
 }
 mode='slow';
 assert.deepEqual(await run({cancel:true}),{text:'',fallbacks:0,error:true});
 checkCalls([true]);
 mode=undefined;

 proxyUnavailable=true;
 await page.evaluate(()=>localStorage.setItem('notas.nota.key','sk-test-browser-only'));
 assert.deepEqual(await run(),{text:'answer',fallbacks:0});
 checkCalls([true,true]);
 assert.ok(calls[0].url.endsWith('/nota/chat'));
 assert.equal(calls[0].authorization,undefined);
 assert.equal(calls[1].url,upstream);
 assert.equal(calls[1].authorization,'Bearer sk-test-browser-only');

 await page.evaluate(()=>localStorage.setItem('notas.nota.key','csk-test-previous-provider'));
 assert.equal((await run()).error,true);
 checkCalls([true]);
 assert.ok(calls[0].url.endsWith('/nota/chat'));
 console.log('DeepSeek Flash image, text, and direct API routing passed.');
}finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
