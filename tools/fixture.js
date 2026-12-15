'use strict';
/** Synthetic Kiwi/Zstandard/ZIP fixture for tests. Contains generated pixels only. */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const definitions = [
  { name:'PaintType', kind:0, fields:[{name:'IMAGE',type:0,array:false,id:0}] },
  { name:'ImageResource', kind:1, fields:[
    {name:'hash',type:-2,array:true,id:0},
    {name:'name',type:-6,array:false,id:1},
    {name:'dataBlob',type:-4,array:false,id:2}
  ] },
  { name:'Paint', kind:2, fields:[
    {name:'type',type:0,array:false,id:1},
    {name:'image',type:1,array:false,id:2},
    {name:'imageThumbnail',type:1,array:false,id:3}
  ] },
  { name:'NodeType', kind:0, fields:[
    {name:'CANVAS',type:0,array:false,id:0},
    {name:'RECTANGLE',type:0,array:false,id:1}
  ] },
  { name:'Node', kind:2, fields:[
    {name:'type',type:3,array:false,id:1},
    {name:'name',type:-6,array:false,id:2},
    {name:'fillPaints',type:2,array:true,id:3}
  ] },
  { name:'PixsoMsg', kind:2, fields:[{name:'pixsoNodes',type:4,array:true,id:1}] }
];
function integer(value) {
  const bytes = [];
  do {
    const next = value >>> 7;
    bytes.push((value & 127) | (next ? 128 : 0));
    value = next;
  } while (value);
  return Buffer.from(bytes);
}
function signed(value) { return integer(((value << 1) ^ (value >> 31)) >>> 0); }
function string(value) { return Buffer.concat([Buffer.from(value,'utf8'),Buffer.from([0])]); }
function fieldValue(field,value) {
  if (!field.array) return encode(field.type,value);
  return Buffer.concat([integer(value.length),...value.map(item=>encode(field.type,item))]);
}
function encode(type,value) {
  if (type === -2) return Buffer.from([value]);
  if (type === -4) return integer(value);
  if (type === -6) return string(value);
  const definition = definitions[type];
  if (definition.kind === 0) return integer(definition.fields.find(field=>field.name===value).id);
  const parts = [];
  for (const field of definition.fields) {
    if (definition.kind === 2 && value[field.name] === undefined) continue;
    if (definition.kind === 2) parts.push(integer(field.id));
    parts.push(fieldValue(field,value[field.name]));
  }
  if (definition.kind === 2) parts.push(integer(0));
  return Buffer.concat(parts);
}
function schema() {
  const parts = [integer(definitions.length)];
  for (const definition of definitions) {
    parts.push(string(definition.name),Buffer.from([definition.kind]),integer(definition.fields.length));
    for (const field of definition.fields) {
      parts.push(string(field.name),signed(field.type),Buffer.from([field.array?1:0]),integer(field.id));
    }
  }
  return Buffer.concat(parts);
}
function png(core,rgba) {
  function chunk(name,data) {
    const type = Buffer.from(name), size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length); crc.writeUInt32BE(core.crc32(Buffer.concat([type,data])));
    return Buffer.concat([size,type,data,crc]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('IDAT',zlib.deflateSync(Buffer.from([0,...rgba]))),chunk('IEND',Buffer.alloc(0))
  ]);
}
async function createFixture(core) {
  const colors = [[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,0,255]];
  const images = colors.map(color=>png(core,color));
  const hashes = images.map(bytes=>crypto.createHash('sha1').update(bytes).digest('hex'));
  const resource = index=>({hash:Array.from(Buffer.from(hashes[index],'hex')),name:'generated-'+index+'.png',dataBlob:0});
  const nodes = [{type:'CANVAS',name:'Synthetic test page'}];
  for (let i=0;i<2;i++) nodes.push({
    type:'RECTANGLE',name:'Generated image '+(i+1),
    fillPaints:[{type:'IMAGE',image:resource(i*2),imageThumbnail:resource(i*2+1)}]
  });
  // Pixso uses this value for an absent thumbnail, including on visible images.
  nodes.push({
    type:'RECTANGLE',name:'Image with empty thumbnail',
    fillPaints:[{type:'IMAGE',image:resource(0),
      imageThumbnail:{hash:Array(20).fill(0),name:'',dataBlob:0}}]
  });
  const payload = encode(5,{pixsoNodes:nodes});
  const header = Buffer.concat([Buffer.from('pixso-kw'),Buffer.from([0,2,13]),Buffer.from('compress:zstd')]);
  const document = Buffer.concat([header,zlib.zstdCompressSync(payload)]);
  const cover = png(core,[200,200,200,255]);
  const coverHash = crypto.createHash('sha1').update(cover).digest('hex');
  const entries = [
    core.stored(coverHash+'.thumb.png',cover),core.stored('Synthetic.pix',document),
    ...images.map((image,index)=>core.stored(hashes[index]+'.png',image)),
    core.stored('VERSION',Buffer.from(JSON.stringify({fixture:'synthetic-parser-test'}))),
    core.stored('pixso.binary',schema())
  ];
  return Buffer.from(await core.writeZip(entries).arrayBuffer());
}
async function loadFixture(core) {
  if (process.env.PIXSO_TEST_FIXTURE) return fs.readFileSync(path.resolve(process.env.PIXSO_TEST_FIXTURE));
  return createFixture(core);
}
module.exports = {loadFixture};
