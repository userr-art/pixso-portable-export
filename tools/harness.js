'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const ROOT = path.resolve(__dirname, '..');
function loadUI() {
  const html = fs.readFileSync(path.join(ROOT, 'ui.html'), 'utf8');
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), match => match[1]);
  const parent = { postMessage() {} };
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, { value:'Макет.pix',textContent:'',disabled:false,href:'',download:'',className:'',
        classList:{ add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c),toggle(c,force){ const on=force===undefined?!classes.has(c):force;on?classes.add(c):classes.delete(c);return on; } },
        setAttribute(){},removeAttribute(){},addEventListener(){},click(){} });
    }
    return elements.get(id);
  }
  const sandbox = { Blob, Response, DecompressionStream, CompressionStream, TextEncoder, TextDecoder,
    Uint8Array, Uint32Array, Int32Array, DataView, ArrayBuffer, Map, Set, console, URL, setTimeout, clearTimeout,
    document:{getElementById:element},window:{parent,top:parent,location:{origin:'null'},addEventListener(){}} };
  const context = vm.createContext(sandbox);
  scripts.forEach(code=>vm.runInContext(code,context));
  return { context, core:context.PortablePix, elements, parent };
}
async function testArchive() {
  const {core} = loadUI();
  for (const length of [0,1,55,56,63,64,65,4096,250000]) {
    const bytes=crypto.randomBytes(length);
    assert.equal(core.sha1(bytes),crypto.createHash('sha1').update(bytes).digest('hex'));
  }
  assert.equal(core.crc32(new TextEncoder().encode('123456789')),0xcbf43926);
  const original=await require('./fixture').loadFixture(core);
  const index=await core.analyzeNative(original);
  assert.equal(index.images.length,4);
  assert.ok(index.images.every(image=>image.hash!=='0'.repeat(40)));
  assert.equal(index.embeddedCount,4);
  assert.equal(index.requiredImages.length,0);
  assert.ok(index.images.some(image=>image.layers.join(' ').includes('imageThumbnail')));
  const entries=core.readZip(original);
  assert.equal(entries.length,8);
  const originals=new Map();
  for(const entry of entries) originals.set(entry.name,Buffer.from(await core.unpack(entry)));
  const imageEntries=entries.filter(entry=>/^[a-f0-9]{40}\.png$/.test(entry.name));
  assert.equal(imageEntries.length,4);
  const inventory=imageEntries.map(entry=>({hash:entry.name.slice(0,40),layers:['Страница / Фрейм / '+entry.name]}));
  const images=new Map(imageEntries.map(entry=>[entry.name.slice(0,40),new Uint8Array(originals.get(entry.name))]));
  // Reproduce API export without its image resources, then repair it.
  const stripped=core.writeZip(entries.filter(entry=>!imageEntries.includes(entry)));
  const cache=new Map();
  const cachedIndex=await core.analyzeNative(original,cache);
  assert.equal(cache.size,4);
  assert.equal(cachedIndex.requiredImages.length,0);
  const strippedIndex=await core.analyzeNative(new Uint8Array(await stripped.arrayBuffer()));
  assert.equal(strippedIndex.requiredImages.length,4);
  const damagedEntries=entries.map(entry=>entry===imageEntries[0]?core.stored(entry.name,new Uint8Array([137,80,78,71])):entry);
  const damagedIndex=await core.analyzeNative(new Uint8Array(await core.writeZip(damagedEntries).arrayBuffer()));
  assert.equal(damagedIndex.requiredImages.length,1);
  assert.equal(damagedIndex.warnings.length,1);
  const repaired=await core.assemble(new Uint8Array(await stripped.arrayBuffer()),inventory,images);
  assert.equal(repaired.added,4);assert.equal(repaired.verified,4);
  const repairedEntries=core.readZip(new Uint8Array(await repaired.blob.arrayBuffer()));
  assert.equal(repairedEntries.length,8);
  for(const entry of repairedEntries) assert.deepEqual(Buffer.from(await core.unpack(entry)),originals.get(entry.name),entry.name);
  // Existing images remain usable even when getBytesAsync is unavailable.
  const existing=await core.assemble(original,inventory,new Map());assert.equal(existing.verified,4);
  await assert.rejects(core.assemble(new Uint8Array(await stripped.arrayBuffer()),inventory,new Map()),/Не сохранено изображение/);
  const corrupt=new Map(images);corrupt.set(inventory[0].hash,new Uint8Array([137,80,78,71]));
  await assert.rejects(core.assemble(original,inventory,corrupt),/не соответствуют/);
  assert.throws(()=>core.readZip(original.subarray(0,original.length-4)),/контейнера/);
  const duplicate=core.writeZip([core.stored('a',new Uint8Array([1])),core.stored('a',new Uint8Array([2]))]);
  assert.throws(()=>core.readZip(new Uint8Array()),/контейнера/);
  const duplicateBytes=new Uint8Array(await duplicate.arrayBuffer());
  assert.throws(()=>core.readZip(duplicateBytes),/Повторяющееся/);
  const traversal=core.writeZip([core.stored('../escape',new Uint8Array([1]))]);
  const traversalBytes=new Uint8Array(await traversal.arrayBuffer());
  assert.throws(()=>core.readZip(traversalBytes),/Некорректный путь/);
  // Deflated resources retain CRC and can be verified without a Pixso session.
  const deflated=Object.assign({},imageEntries[0],{method:8,data:new Uint8Array(zlib.deflateRawSync(originals.get(imageEntries[0].name)))});
  assert.deepEqual(Buffer.from(await core.unpack(deflated)),originals.get(deflated.name));
  assert.equal(core.filename('a/b:*?.pix'),'a_b___.pix');
  const output=path.join(ROOT,'.checks');fs.mkdirSync(output,{recursive:true});
  fs.writeFileSync(path.join(output,'restored-fixture.pix'),Buffer.from(await repaired.blob.arrayBuffer()));
  console.log('Archive checks passed · binary Kiwi/Zstd resource inventory, thumbnails, SHA-1, CRC, four restored resources, unchanged document/schema, corrupt input and missing resources');
}
if(require.main===module) testArchive().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={loadUI,testArchive};
