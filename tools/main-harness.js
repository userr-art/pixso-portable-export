'use strict';
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const {loadUI}=require('./harness');
const ROOT=path.resolve(__dirname,'..');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(predicate,label){
  for(let i=0;i<500;i++){if(predicate())return;await pause(10);}
  throw Error('Timed out · '+label);
}
async function environment(options={}){
  const ui=loadUI(), core=ui.core;
  const original=await require('./fixture').loadFixture(core);
  const entries=core.readZip(original);
  const resources=entries.filter(entry=>/^[a-f0-9]{40}\.png$/.test(entry.name));
  const data=new Map();
  for(const entry of resources)data.set(entry.name.slice(0,40),await core.unpack(entry));
  const hashes=Array.from(data.keys());
  let loaded=false;
  const page={id:'page',type:'PAGE',name:'Страница',loadAsync:async()=>{loaded=true;}};
  const root={id:'root',type:'DOCUMENT',name:'Макет',children:[{id:'folder',type:'FOLDER',name:'Папка',children:[page]}]};
  const native=new Uint8Array(await core.writeZip(entries.filter(entry=>!resources.includes(entry))).arrayBuffer());
  const sent=[], handlers=[];
  let exportCount=0;
  const imageRequests=[];
  const api={root,pluginId:'pixso_portable_export',ui:{on(){},postMessage(message){
    sent.push(message);
    setTimeout(()=>ui.context.receive({source:ui.parent,data:{pluginMessage:message}}),0);
  }},showUI(){},
    getImageByHash(hash){
      imageRequests.push(hash);
      if(options.missing===hashes.indexOf(hash))return null;
      return {getBytesAsync:async()=>options.corrupt?new Uint8Array([137,80,78,71]):data.get(hash)};
    },exportFileAsync:async()=>{
      exportCount++;assert.equal(loaded,true,'Pages must be loaded before export');
      return options.invalidArchive?new Uint8Array([1,2,3]):options.existing?original:native;
    }};
  const context=vm.createContext({pixso:api,__html__:'',console,Set,Map,Uint8Array,Array,Promise,setTimeout,clearTimeout});
  vm.runInContext(fs.readFileSync(path.join(ROOT,'main.js'),'utf8'),context);
  ui.parent.postMessage=envelope=>{
    const message=envelope.pluginMessage;
    if(options.dropCommands && message.type!=='ui-ready')return;
    setTimeout(()=>context.handleMessage(message),0);
    if(options.duplicates)setTimeout(()=>context.handleMessage(message),250);
    handlers.push(message);
  };
  await waitFor(()=>ui.context.state.connected,'hello');
  return {ui,context,core,sent,handlers,root,imageRequests,
    get exportCount(){return exportCount;}};
}
async function run(){
  const good=await environment({duplicates:true});
  const progressValues=[];
  const progressElement=good.ui.context.document.getElementById('progressBar');
  Object.defineProperty(progressElement,'value',{get(){return progressValues.at(-1)||0;},set(value){progressValues.push(value);}});
  good.ui.context.startExport();
  assert.equal(good.ui.elements.get('download').disabled,true);
  await waitFor(()=>!!good.ui.context.state.url,'download');
  assert.equal(good.handlers.filter(message=>message.type==='resource-list')[0].images.length,4);
  assert.ok(good.handlers.filter(message=>message.type==='resource-list')[0].images.some(image=>image.layers.join(' ').includes('imageThumbnail')));
  const blob=await (await fetch(good.ui.context.state.url)).blob();
  const result=good.core.readZip(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(result.filter(entry=>/^[a-f0-9]{40}\.png$/.test(entry.name)).length,4);
  assert.equal(good.ui.elements.get('download').disabled,false);
  assert.equal(good.ui.context.state.percent,100);
  assert.equal(good.ui.elements.get('percentage').textContent,'100%');
  assert.ok(progressValues.some(value=>value>0&&value<100));
  assert.ok(progressValues.every((value,index)=>index===0||value>=progressValues[index-1]));
  assert.ok(good.imageRequests.every(hash=>hash!=='0'.repeat(40)));
  const resultUrl=good.ui.context.state.url;
  let downloads=0;
  const link=good.ui.context.document.getElementById('downloadLink');link.click=()=>{downloads++;};
  good.ui.context.document.getElementById('filename').value='Повторное скачивание.pix';
  good.ui.context.downloadFile();good.ui.context.downloadFile();
  assert.equal(downloads,2);assert.equal(good.ui.context.state.url,resultUrl);
  assert.equal(link.download,'Повторное скачивание.pix');
  await pause(500);assert.equal(good.exportCount,1,'Downloads and delayed duplicates must not rerun an export');
  assert.equal(good.root.children[0].children.length,1);
  for(const options of [{missing:0},{corrupt:true},{invalidArchive:true}]){
    const env=await environment(options);env.ui.context.startExport();
    await waitFor(()=>!env.ui.context.state.busy,'error '+JSON.stringify(options));
    assert.equal(env.ui.context.state.url,'',JSON.stringify(options));
    assert.equal(env.ui.elements.get('download').disabled,true);
    assert.ok(env.ui.context.state.percent<100);
    assert.ok(env.ui.elements.get('status').className.includes('error'),JSON.stringify(options));
  }
  const fallback=await environment({missing:0,existing:true});fallback.ui.context.startExport();
  await waitFor(()=>!!fallback.ui.context.state.url,'existing resource fallback');
  assert.equal(fallback.imageRequests.length,0,'Embedded images must not be fetched again');
  const dropped=await environment({dropCommands:true});dropped.ui.context.startExport();
  await waitFor(()=>!dropped.ui.context.state.busy,'dropped command watchdog');
  assert.match(dropped.ui.elements.get('status').textContent,/Команда не дошла/);
  console.log('Main/UI checks passed · native document inventory including thumbnails, chunk flow, delayed duplicates, missing/corrupt resources, invalid archives, fallback and watchdog');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
