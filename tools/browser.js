/* Отдельный профиль не трогает вкладки и настройки рабочего браузера. */
'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function openBrowser({width = 1920, height = 1000, offline = true} = {}) {
  const candidates = [process.env.PIXSO_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe')].filter(Boolean);
  let executable;
  for (const file of candidates) { try { await fs.access(file); executable = file; break; } catch (_) {} }
  if (!executable) throw new Error('Не найден Chrome. Укажите путь в PIXSO_CHROME');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'dais-pixso-'));
  const child = spawn(executable, ['--headless=new', '--disable-site-isolation-trials', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile, 'about:blank'], {stdio:'ignore'});
  let socket;
  const close = async () => {
    socket?.close(); child.kill('SIGTERM');
    await Promise.race([new Promise(r => child.once('exit', r)), sleep(1500)]);
    try { await fs.rm(profile, {recursive:true, force:true, maxRetries:3}); } catch (_) {}
  };
  try {
    let port;
    for (let i = 0; i < 80; i++) {
      try { port = Number((await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); break; } catch (_) { await sleep(100); }
    }
    if (!port) throw new Error('Chrome не запустился или запуск заблокирован системой');
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
    socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve,reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const pending = new Map(), events = [];
    let seq = 0;
    socket.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id) { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result); }
      else events.push(m);
    };
    const cdp = (method, params = {}) => new Promise((resolve,reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {pending.delete(id); reject(Error('Не ответил браузер: ' + method));}, 20000);
      pending.set(id,{resolve,reject,timer}); socket.send(JSON.stringify({id,method,params}));
    });
    const evaluate = async expression => {
      const r = await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
    await cdp('Network.emulateNetworkConditions',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    const navigate = async url => {
      await cdp('Page.navigate',{url});
      for (let i=0;i<80;i++) { await sleep(100); if (await evaluate('document.readyState === "complete"')) break; }
      await evaluate('document.fonts.ready.then(() => true)'); await sleep(500);
    };
    return {cdp,evaluate,navigate,events,close,sleep};
  } catch (e) { await close(); throw e; }
}
module.exports = {openBrowser, sleep};
