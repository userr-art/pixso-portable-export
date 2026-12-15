/** Read-only Pixso exporter. Transport adapted from pixso-plugin-base. */
'use strict';
var API = (function () {
  try { if (typeof pixso !== 'undefined' && pixso) { return pixso; } } catch (e) {}
  try { if (typeof figma !== 'undefined' && figma) { return figma; } } catch (e) {}
  return null;
})();
var UI_HTML = typeof INLINE_UI === 'string' ? INLINE_UI : (typeof __html__ === 'string' ? __html__ : '');
var PLUGIN_ID = String(prop(API, 'pluginId') || 'pixso_portable_export');
var channels = [], seenIds = Object.create(null), seenOrder = [];
var ready = false, running = false, activeRun = '', waiting = null;
var CHUNK_SIZE = 128 * 1024;
var VERSION = '0.2.0';

function prop(object, key) {
  try { return object && object[key]; } catch (e) { return undefined; }
}
function errorText(error) { return String(error && error.message || error); }
function send(message) { API.ui.postMessage(message); }
function timed(attempt, ms, label) {
  return new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error(label + ' — превышено время ожидания')); }, ms);
    Promise.resolve(attempt).then(function (value) {
      clearTimeout(timer); resolve(value);
    }, function (error) { clearTimeout(timer); reject(error); });
  });
}
function checkCancelled(runId) {
  if (activeRun !== runId) { throw new Error('Экспорт остановлен'); }
}
function handled(message) {
  // ACKs are already matched by run and offset. Keep them out of the command history.
  if (message.type === 'chunk-ack') { return false; }
  if (typeof message.__id !== 'string' && typeof message.__id !== 'number') { return false; }
  var key = String(message.__id);
  if (seenIds[key]) { return true; }
  seenIds[key] = true; seenOrder.push(key);
  if (seenOrder.length > 1000) { delete seenIds[seenOrder.shift()]; }
  return false;
}
function hello(via) {
  send({ type: 'hello', via: via, pluginId: PLUGIN_ID, channels: channels,
    version: VERSION,
    name: String(prop(prop(API, 'root'), 'name') || 'Макет'),
    supported: typeof prop(API, 'exportFileAsync') === 'function' });
}
function handleMessage(message) {
  try {
    if (!message || typeof message.type !== 'string' || handled(message)) { return; }
    if (message.type === 'ui-ready') { ready = true; hello(message.via); }
    if (message.type === 'export') { runExport(String(message.__id)); }
    if (message.type === 'cancel') {
      activeRun = '';
      if (waiting) { waiting.reject(new Error('Экспорт остановлен')); }
    }
    if (message.type === 'resource-list' && waiting && waiting.key === 'resource-list' && message.runId === waiting.runId) {
      var images = message.images;
      if (!Array.isArray(images) || images.some(function (image) { return !image || !/^[a-f0-9]{40}$/.test(image.hash) || !Array.isArray(image.layers); })) {
        waiting.reject(new Error('Некорректный список ресурсов'));
      } else { waiting.resolve(images); }
    }
    if (message.type === 'chunk-ack' && waiting && message.runId === waiting.runId && message.key === waiting.key) {
      waiting.resolve();
    }
  } catch (error) { send({ type: 'error', message: errorText(error) }); }
}
function registerHandler(stage) {
  try { API.ui.onmessage = handleMessage; channels.push('onmessage/' + stage); } catch (e) {}
  try {
    if (typeof API.ui.on === 'function') { API.ui.on('message', handleMessage); channels.push('ui.on/' + stage); }
  } catch (e) {}
}
registerHandler('до');
try { API.showUI(UI_HTML, { width: 540, height: 500 }); } catch (e) { API.showUI(UI_HTML); }
registerHandler('после');
function announce(attempt) {
  if (ready || attempt > 4) { return; }
  hello('auto');
  setTimeout(function () { announce(attempt + 1); }, 400 + attempt * 400);
}
setTimeout(function () { announce(0); }, 150);

async function loadPages() {
  if (typeof prop(API, 'loadAllPagesAsync') === 'function') {
    await timed(API.loadAllPagesAsync(), 60000, 'Загрузка страниц');
  }
  var root = prop(API, 'root');
  if (!root) { throw new Error('Документ недоступен'); }
  var stack = [root], visited = new Set();
  while (stack.length) {
    var node = stack.pop();
    if (visited.has(node)) { continue; }
    visited.add(node);
    if (prop(node, 'type') === 'PAGE' && typeof prop(node, 'loadAsync') === 'function') {
      await timed(node.loadAsync(), 60000, 'Страница ' + String(prop(node, 'name') || ''));
    }
    var type = prop(node, 'type');
    if (type === 'DOCUMENT' || type === 'FOLDER') {
      var children = node.children;
      if (!children || typeof children.length !== 'number') { throw new Error('Недоступен список страниц'); }
      for (var i = 0; i < children.length; i++) { stack.push(children[i]); }
    }
  }
}

/** The exported binary is authoritative, including thumbnail and style resources. */
async function requestResources(runId) {
  var result = new Promise(function (resolve,reject) {
    waiting = { runId:runId,key:'resource-list',resolve:resolve,reject:reject };
    send({type:'analyze-document',runId:runId});
  });
  try { return await timed(result,120000,'Проверка структуры Pixso'); }
  finally { waiting = null; }
}

async function transfer(bytes, kind, id, runId) {
  bytes = new Uint8Array(bytes);
  if (!bytes.length) { throw new Error('Пустые данные ' + id); }
  send({ type: 'binary-start', runId: runId, kind: kind, id: id, size: bytes.length });
  for (var offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    checkCancelled(runId);
    var key = kind + ':' + id + ':' + offset;
    await new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { finish(new Error('Окно плагина не подтвердило получение данных')); }, 20000);
      function finish(error) {
        clearTimeout(timer); waiting = null;
        if (error) { reject(error); } else { resolve(); }
      }
      waiting = { key: key, runId: runId, resolve: function () { finish(); }, reject: finish };
      send({ type: 'binary-chunk', runId: runId, kind: kind, id: id, key: key,
        offset: offset, bytes: Array.from(bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.length))) });
    });
  }
  send({ type: 'binary-end', runId: runId, kind: kind, id: id });
}

async function runExport(runId) {
  if (running) { send({ type: 'error', message: 'Предыдущий экспорт ещё завершается' }); return; }
  running = true; activeRun = runId;
  send({ type: 'export-start', runId: runId });
  try {
    if (typeof prop(API, 'exportFileAsync') !== 'function') { throw new Error('Эта версия Pixso не предоставляет exportFileAsync'); }
    send({ type: 'progress', runId: runId, stage:'pages', message: 'Загружаются страницы документа' });
    await loadPages(); checkCancelled(runId);
    send({ type: 'progress', runId: runId, stage:'export', message: 'Экспортируется структура макета' });
    var nativeFile = await timed(API.exportFileAsync(), 120000, 'Экспорт Pixso');
    checkCancelled(runId);
    await transfer(nativeFile, 'document', 'native', runId);
    nativeFile = null;
    var images = await requestResources(runId);
    for (var i = 0; i < images.length; i++) {
      checkCancelled(runId);
      var image = images[i];
      send({ type: 'progress', runId: runId, stage:'images', done:i, total:images.length,
        message: 'Читаются изображения · ' + (i + 1) + ' / ' + images.length });
      try {
        var handle = API.getImageByHash(image.hash);
        if (!handle || typeof handle.getBytesAsync !== 'function') { throw new Error('Ресурс недоступен в исходном документе'); }
        var bytes = await timed(handle.getBytesAsync(), 30000, image.hash);
        checkCancelled(runId);
        await transfer(bytes, 'image', image.hash, runId);
      } catch (error) {
        checkCancelled(runId);
        send({ type: 'image-error', runId: runId, hash: image.hash, message: errorText(error), layers: image.layers });
      }
      send({ type:'progress', runId:runId, stage:'images', done:i+1, total:images.length,
        message:'Прочитано изображений · ' + (i+1) + ' / ' + images.length });
    }
    checkCancelled(runId);
    send({ type: 'export-done', runId: runId });
  } catch (error) {
    send({ type: 'error', runId: runId, message: errorText(error) });
  } finally { running = false; activeRun = ''; }
}
