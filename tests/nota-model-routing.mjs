import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {startServer} from '../scripts/serve.mjs';

const vision='qwen-3.8-27b',textModel='gpt-oss-120b';
const upstream='https://api.cerebras.ai/v1/chat/completions';
const server=await startServer(0),browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const page=await browser.newPage({serviceWorkers:'block'});
 const source=(await readFile(new URL('../nota.js',import.meta.url),'utf8')).replace('N.nota={','N.nota={stream,');
 await page.route('**/nota.js',r=>r.fulfill({contentType:'application/javascript',body:source}));
 const calls=[];
 const modes=new Map();
 let proxyUnavailable=false;
 const chunk=delta=>'data: '+JSON.stringify({choices:[{delta}]})+'\n\n';
 const sse=delta=>chunk(delta)+'data: [DONE]\n\n';
 const image=body=>body.messages.some(m=>Array.isArray(m.content)&&m.content.some(p=>p.type==='image_url'));
 const models=()=>calls.map(c=>c.body.model);
 await page.route(/\/nota\/chat$|api\.cerebras\.ai/,async route=>{
  const request=route.request(),body=request.postDataJSON(),url=request.url();
  calls.push({body,url,authorization:request.headers().authorization});
  if(proxyUnavailable&&url.endsWith('/nota/chat'))return route.fulfill({status:501,body:'nota has no key here.'});
  switch(modes.get(body.model)){
   case 'http': return route.fulfill({status:503,body:'model unavailable'});
   case 'network': return route.abort('failed');
   case 'empty': return route.fulfill({contentType:'text/event-stream',body:'data: [DONE]\n\n'});
   case 'error': return route.fulfill({contentType:'text/event-stream',body:'data: {"error":{"message":"unavailable"}}\n\n'});
   case 'image':
    if(image(body))return route.fulfill({status:400,body:'image refused'});
    break;
   case 'daily': return route.fulfill({status:429,contentType:'application/json',body:JSON.stringify({error:{message:'model daily token limit exceeded'}})});
   case 'payment': return route.fulfill({status:402,body:'payment required'});
   case 'site': return route.fulfill({status:429,body:'nota has reached its daily allowance. try again tomorrow.'});
   case 'auth': return route.fulfill({status:401,body:'key refused'});
   case 'forbidden': return route.fulfill({status:403,body:'key refused'});
   case 'timeout':
    await new Promise(r=>setTimeout(r,300));
    return route.fulfill({contentType:'text/event-stream',body:sse({content:'late'})}).catch(()=>{});
   case 'partial':
    return route.fulfill({contentType:'text/event-stream',body:chunk({content:'partial'})+'data: {"error":{"message":"lost"}}\n\n'});
  }
  return route.fulfill({contentType:'text/event-stream',body:sse({content:'answer'})});
 });
 await page.addInitScript(()=>localStorage.setItem('notas.tut','done'));
 await page.goto(`http://127.0.0.1:${server.address().port}/notas.html`);
 await page.waitForFunction(()=>window.N?.nota?.stream);

 const run=async({pictured=true,timeout=20000,cancel=false}={})=>{
  calls.length=0;
  return page.evaluate(async({pictured,timeout,cancel})=>{
   const control=new AbortController();
   let text='',fallbacks=0;
   N.nota.config.visionWaitMs=timeout;
   if(cancel)setTimeout(()=>control.abort(),100);
   const picture=pictured?{url:'data:image/jpeg;base64,AAAA',w:1,h:1}:null;
   try{
    await N.nota.stream('what is this','page context',piece=>text+=piece,control.signal,picture,()=>fallbacks++);
    return {text,fallbacks};
   }catch(error){return {text,fallbacks,error:true};}
  },{pictured,timeout,cancel});
 };

 assert.deepEqual(await run(),{text:'answer',fallbacks:0});
 assert.deepEqual(models(),[vision]);
 assert.ok(image(calls[0].body));

 assert.deepEqual(await run({pictured:false}),{text:'answer',fallbacks:0});
 assert.deepEqual(models(),[textModel]);
 assert.ok(!image(calls[0].body));

 calls.length=0;
 const pdfReply=await page.evaluate(()=>N.nota.askText('what does this passage say?','selected PDF text',()=>{},new AbortController().signal));
 assert.equal(pdfReply,'answer');
 assert.deepEqual(models(),[textModel]);
 assert.match(calls[0].body.messages[1].content,/selected PDF text/);

 for(const failure of ['http','network','empty','error','timeout']){
  modes.set(vision,failure);
  assert.deepEqual(await run({timeout:failure==='timeout'?100:20000}),{text:'answer',fallbacks:1},failure);
  assert.deepEqual(models(),[vision,textModel],failure);
  assert.ok(!image(calls[1].body),failure);
  assert.match(calls[1].body.messages[1].content,/page context/);
 }

 modes.set(vision,'image');
 assert.deepEqual(await run(),{text:'answer',fallbacks:0});
 assert.deepEqual(models(),[vision,vision,vision]);
 assert.deepEqual(calls.map(c=>image(c.body)),[true,true,false]);

 modes.delete(vision);
 modes.set(textModel,'http');
 assert.deepEqual(await run({pictured:false}),{text:'answer',fallbacks:1});
 assert.deepEqual(models(),[textModel,vision]);
 assert.ok(calls.every(c=>!image(c.body)));
 modes.delete(textModel);

 for(const failure of ['daily','payment','site','auth','forbidden','partial']){
  modes.set(vision,failure);
  const result=await run();
  assert.equal(result.error,true,failure);
  assert.equal(result.fallbacks,0,failure);
  assert.deepEqual(models(),[vision],failure);
 }
 modes.set(vision,'timeout');
 assert.deepEqual(await run({cancel:true}),{text:'',fallbacks:0,error:true});
 assert.deepEqual(models(),[vision]);
 modes.clear();

 proxyUnavailable=true;
 await page.evaluate(()=>localStorage.setItem('notas.nota.key','csk-test-browser-only'));
 assert.deepEqual(await run(),{text:'answer',fallbacks:0});
 assert.deepEqual(models(),[vision,vision]);
 assert.ok(calls[0].url.endsWith('/nota/chat'));
 assert.equal(calls[0].authorization,undefined);
 assert.equal(calls[1].url,upstream);
 assert.equal(calls[1].authorization,'Bearer csk-test-browser-only');

 await page.evaluate(()=>localStorage.setItem('notas.nota.key','cc_test_previous_provider'));
 assert.equal((await run()).error,true);
 assert.ok(calls.every(c=>c.url.endsWith('/nota/chat')));
 proxyUnavailable=false;

 const thinking=await page.evaluate(async()=>{
  const originalFetch=window.fetch;
  window.fetch=async(url,options)=>{
   if(new URL(url,location.href).pathname!=='/nota/chat')return originalFetch(url,options);
   const encoder=new TextEncoder();
   const line=delta=>encoder.encode('data: '+JSON.stringify({choices:[{delta}]})+'\n\n');
   return new Response(new ReadableStream({async start(controller){
    controller.enqueue(line({reasoning:'thinking'}));
    await new Promise(r=>setTimeout(r,150));
    controller.enqueue(line({content:'thought'}));
    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    controller.close();
   }}));
  };
  let text='',fallbacks=0;
  N.nota.config.visionWaitMs=50;
  try{
   await N.nota.stream('what is this','page context',piece=>text+=piece,new AbortController().signal,null,()=>fallbacks++);
   return {text,fallbacks};
  }finally{window.fetch=originalFetch;}
 });
 assert.deepEqual(thinking,{text:'thought',fallbacks:0});
 console.log('Cerebras model routing passed.');
}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
