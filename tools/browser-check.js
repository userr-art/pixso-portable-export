'use strict';
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {openBrowser}=require('./browser');
const {loadUI}=require('./harness');
const ROOT=path.resolve(__dirname,'..');
async function run(){
  const {core}=loadUI();
  const original=await require('./fixture').loadFixture(core);
  const entries=core.readZip(original),images={};
  for(const entry of entries.filter(entry=>/^[a-f0-9]{40}\.png$/.test(entry.name)))images[entry.name.slice(0,40)]=Buffer.from(await core.unpack(entry)).toString('base64');
  const stripped=core.writeZip(entries.filter(entry=>!/^[a-f0-9]{40}\.png$/.test(entry.name)));
  const fixture=JSON.stringify({document:Buffer.from(await stripped.arrayBuffer()).toString('base64'),images});
  const server=http.createServer((request,response)=>{
    const pathname=new URL(request.url,'http://localhost').pathname;
    if(pathname==='/fixture'){response.setHeader('content-type','application/json');response.end(fixture);return;}
    const file=path.resolve(ROOT,'.'+pathname);
    if(!file.startsWith(ROOT+path.sep)){response.writeHead(403);response.end();return;}
    try{response.setHeader('content-type',file.endsWith('.html')?'text/html; charset=utf-8':'application/javascript; charset=utf-8');response.end(fs.readFileSync(file));}
    catch(error){response.writeHead(404);response.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await openBrowser({width:700,height:620,offline:false});
    const port=server.address().port;
    let contextId;
    async function ui(expression){
      const result=await browser.cdp('Runtime.evaluate',{contextId,expression,returnByValue:true,awaitPromise:true});
      if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
      return result.result.value;
    }
    async function wait(predicate){for(let i=0;i<200;i++){if(await ui(predicate))return;await browser.sleep(50);}throw Error('Timed out '+predicate);}
    async function load(query=''){
      const eventOffset=browser.events.length;
      await browser.navigate('http://127.0.0.1:'+port+'/tools/mock-ui.html'+query);
      const contexts=browser.events.slice(eventOffset).filter(event=>event.method==='Runtime.executionContextCreated').map(event=>event.params.context);
      contextId=contexts.filter(context=>context.auxData?.isDefault&&context.origin==='://').at(-1)?.id;
      if(!contextId){
        for(const candidate of contexts.filter(context=>context.auxData?.isDefault)){
          contextId=candidate.id;
          try{if(await ui('typeof PortablePix !== "undefined"'))break;}catch(error){}
        }
      }
      await wait('state.connected');
    }
    fs.mkdirSync(path.join(ROOT,'.checks'),{recursive:true});
    async function shot(name){fs.writeFileSync(path.join(ROOT,'.checks',name+'.png'),Buffer.from((await browser.cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));}
    await load();await shot('ready');
    assert.equal(await ui('window.origin'),'null');
    await browser.cdp('Browser.setDownloadBehavior',{behavior:'deny'});
    await ui('startExport()');await wait('!state.busy');
    assert.equal(await ui('!!state.url'),true);
    assert.equal(await ui('document.getElementById("download").classList.contains("hidden")'),false);
    const restored=await ui('(async()=>Array.from(new Uint8Array(await (await fetch(state.url)).arrayBuffer())))()');
    const repairedEntries=core.readZip(new Uint8Array(restored));
    assert.equal(repairedEntries.filter(entry=>/^[a-f0-9]{40}\.png$/.test(entry.name)).length,4);
    await shot('success');
    await load('?missing=1');await ui('startExport()');await wait('!state.busy');
    assert.equal(await ui('state.url'),'');assert.match(await ui('document.getElementById("status").textContent'),/Не удалось встроить все изображения/);await shot('missing');
    await load('?silent=1');await ui('startExport()');await wait('!state.busy');
    assert.match(await ui('document.getElementById("status").textContent'),/Команда не дошла/);await shot('silent');
    const errors=browser.events.filter(event=>event.method==='Runtime.exceptionThrown').map(event=>event.params.exceptionDetails.text);
    assert.deepEqual(errors,[]);
    console.log('Browser checks passed · packaged origin-null UI, four embedded resources, blocked automatic download fallback, missing resources and channel watchdog');
  }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
