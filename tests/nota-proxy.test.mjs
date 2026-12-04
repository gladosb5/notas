import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {startServer} from '../scripts/serve.mjs';
import {MODEL,MAX_TOKENS,bodyTokens,notaBody} from '../server/nota-body.mjs';
const originalFetch=globalThis.fetch;
const workerURL=new URL('../deploy/cloudflare/worker.js',import.meta.url);
const source=(await readFile(workerURL,'utf8')).replace(/^export \{ NoteRoom \}.*$/m,'')
 .replace(/from '([^']+)'/g,(_,specifier)=>`from '${new URL(specifier,workerURL).href}'`);
const {default:worker}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const OLD_TEXT_MODEL='gpt-oss-120b';
const jpeg='data:image/jpeg;base64,AAAA';
const ask=model=>({model,stream:true,max_tokens:99999,reasoning_effort:'low',messages:[{role:'user',content:model===OLD_TEXT_MODEL?'question':[{type:'text',text:'question'},{type:'image_url',image_url:{url:jpeg}}]}],tools:[{}]});
const sse='data: {"choices":[{"delta":{"content":"answer"}}]}\n\ndata: [DONE]\n\n';
const settings={DEEPSEEK_API_KEY:'sk-test-deepseek'};
const upstream='https://api.deepseek.com/chat/completions';

test('F17/F75: chunked bodies are cancelled at the limit and rate checks precede body reads',async()=>{
  let cancelled=false,pulls=0,rooms=0;
  const oversized=()=>new ReadableStream({pull(c){pulls++;c.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}});
  const response=await worker.fetch(new Request('https://notas.test/nota/chat',{method:'POST',body:oversized(),duplex:'half'}),{},{});
  assert.equal(response.status,413);assert.equal(cancelled,true);assert.ok(pulls<=5);
  cancelled=false;pulls=0;
  const denied=await worker.fetch(new Request('https://notas.test/nota/chat',{method:'POST',body:oversized(),duplex:'half'}),{NOTA_LIMIT:{limit:async()=>({success:false})}},{});
  assert.equal(denied.status,429);assert.ok(pulls<=1);
  const smallLimit=await worker.fetch(new Request('https://notas.test/collab/abcdefgh/nota',{method:'POST',body:'x'.repeat(33000)}),{ROOMS:{idFromName:x=>x,get:()=>({fetch(){rooms++;}})}},{});
  assert.equal(smallLimit.status,413);assert.equal(rooms,0);
});

test('F72: text budgets have a distinct 413 response, including requests carrying pictures',async()=>{
  const body=ask(MODEL);body.messages[0].content[0].text='x'.repeat(65537);
  const response=await worker.fetch(new Request('https://notas.test/nota/chat',{method:'POST',body:JSON.stringify(body)}),{},{});
  assert.equal(response.status,413);assert.equal(response.headers.get('X-Notas-Error'),'text-budget');
});

test('Node proxy sends DeepSeek Flash with the correct credentials, sanitizes bodies, and handles missing configuration',async t=>{
 const saved=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));
 Object.assign(process.env,settings);
 t.after(()=>{for(const [k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
 const server=await startServer(0);
 t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,options)=>{calls.push({url,options});return new Response(sse,{headers:{'Content-Type':'text/event-stream'}});});
 const request=(body,key='sk-browser-deepseek')=>originalFetch(`http://127.0.0.1:${server.address().port}/nota/chat`,{method:'POST',headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},body:JSON.stringify(body)});
 for(const model of [MODEL,OLD_TEXT_MODEL]){
  const response=await request(ask(model));assert.equal(response.status,200);assert.equal(await response.text(),sse);
  const {url,options}=calls.at(-1),body=JSON.parse(options.body);
  assert.equal(url,upstream);
  assert.equal(options.headers.Authorization,'Bearer sk-test-deepseek');
  assert.equal(body.max_tokens,MAX_TOKENS);assert.equal(body.model,MODEL);assert.equal(body.reasoning_effort,'none');assert.equal(body.tools[0].function.name,'list_notes');
  if(model!==OLD_TEXT_MODEL)assert.equal(body.messages[0].content[1].image_url.url,jpeg);
 }
 const count=calls.length;
 delete process.env.DEEPSEEK_API_KEY;
 let response=await request(ask(OLD_TEXT_MODEL),null);assert.equal(response.status,501);await response.text();
 response=await request(ask(OLD_TEXT_MODEL),'csk-old-browser-key');assert.equal(response.status,501);await response.text();
 response=await request(ask('claude-opus-5.5'));assert.equal(response.status,400);await response.text();
 assert.equal(calls.length,count);
 response=await request(ask(OLD_TEXT_MODEL));assert.equal(response.status,200);await response.text();
 assert.equal(calls.at(-1).url,upstream);
 assert.equal(calls.at(-1).options.headers.Authorization,'Bearer sk-browser-deepseek');
});

test('Worker routing protects the site token, reserves each request, and preserves upstream SSE/errors',async t=>{
 const calls=[],reservations=[];
 const env={...settings,NOTA_LIMIT:{limit:async()=>({success:true})},ROOMS:{idFromName:x=>x,get:()=>({fetch:async r=>{reservations.push(await r.json());return new Response('ok');}})}};
 let status=200;
 t.mock.method(globalThis,'fetch',async(url,options)=>{calls.push({url,options});return new Response(status===200?sse:'provider unavailable',{status,headers:{'Content-Type':status===200?'text/event-stream':'text/plain'}});});
 const request=(model,origin='https://notas.test',key='sk-browser-deepseek')=>worker.fetch(new Request('https://notas.test/nota/chat',{method:'POST',headers:{...(origin?{Origin:origin}:{}),'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},body:JSON.stringify(ask(model))}),env,{});
 for(const model of [MODEL,OLD_TEXT_MODEL]){
  const response=await request(model);assert.equal(response.status,200);assert.equal(await response.text(),sse);
  const {url,options}=calls.at(-1),body=JSON.parse(options.body);
  assert.equal(url,upstream);
  assert.equal(options.headers.Authorization,'Bearer sk-test-deepseek');
  assert.equal(reservations.at(-1).tokens,bodyTokens(notaBody(ask(model))));
  assert.equal(body.model,MODEL);assert.equal(body.reasoning_effort,'none');assert.equal(body.max_tokens,MAX_TOKENS);
 }
 let response=await request(OLD_TEXT_MODEL,null);
 assert.equal(response.status,200);await response.text();
 assert.equal(calls.at(-1).options.headers.Authorization,'Bearer sk-browser-deepseek');
 assert.equal(reservations.length,2);
 const count=calls.length;
 assert.equal((await request(MODEL,'https://other.test')).status,403);
 assert.equal((await request(MODEL,null,null)).status,501);
 assert.equal((await request(OLD_TEXT_MODEL,null,'csk-old-browser-key')).status,501);
 assert.equal((await request('@cf/qwen/qwen3.8-27b')).status,400);
 assert.equal(calls.length,count);
 env.NOTA_LIMIT.limit=async()=>({success:false});
 assert.equal((await request(MODEL)).status,429);assert.equal(calls.length,count);
 env.NOTA_LIMIT.limit=async()=>({success:true});
 env.ROOMS.get=()=>({fetch:async()=>new Response('limit',{status:429})});
 assert.equal((await request(MODEL)).status,429);assert.equal(calls.length,count);
 env.ROOMS.get=()=>({fetch:async()=>new Response('ok')});
 status=503;
 response=await request(MODEL);assert.equal(response.status,503);assert.equal(await response.text(),'provider unavailable');
});
