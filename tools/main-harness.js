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
  const api={root,pluginId:'pixso_portable_export',ui:{on(){},postMessage(message){
    sent.push(message);
    setTimeout(()=>ui.context.receive({source:ui.parent,data:{pluginMessage:message}}),0);
  }},showUI(){},
    getImageByHash(hash){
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
  return {ui,context,core,sent,handlers,root,
    get exportCount(){return exportCount;}};
}
async function run(){
  const good=await environment({duplicates:true});
  good.ui.context.startExport();
  await waitFor(()=>!!good.ui.context.state.url,'download');
  assert.equal(good.handlers.filter(message=>message.type==='resource-list')[0].images.length,4);
  assert.ok(good.handlers.filter(message=>message.type==='resource-list')[0].images.some(image=>image.layers.join(' ').includes('imageThumbnail')));
  const blob=await (await fetch(good.ui.context.state.url)).blob();
  const result=good.core.readZip(new Uint8Array(await blob.arrayBuffer()));
  assert.equal(result.filter(entry=>/^[a-f0-9]{40}\.png$/.test(entry.name)).length,4);
  await pause(500);assert.equal(good.exportCount,1,'Delayed duplicate must not rerun an export');
  assert.equal(good.root.children[0].children.length,1);
  for(const options of [{missing:0},{corrupt:true},{invalidArchive:true}]){
    const env=await environment(options);env.ui.context.startExport();
    await waitFor(()=>!env.ui.context.state.busy,'error '+JSON.stringify(options));
    assert.equal(env.ui.context.state.url,'',JSON.stringify(options));
    assert.ok(env.ui.elements.get('status').className.includes('error'),JSON.stringify(options));
  }
  const fallback=await environment({missing:0,existing:true});fallback.ui.context.startExport();
  await waitFor(()=>!!fallback.ui.context.state.url,'existing resource fallback');
  const dropped=await environment({dropCommands:true});dropped.ui.context.startExport();
  await waitFor(()=>!dropped.ui.context.state.busy,'dropped command watchdog');
  assert.match(dropped.ui.elements.get('status').textContent,/Команда не дошла/);
  console.log('Main/UI checks passed · native document inventory including thumbnails, chunk flow, delayed duplicates, missing/corrupt resources, invalid archives, fallback and watchdog');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
