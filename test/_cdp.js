// test/_cdp.js — 零 npm 依赖的 Chrome DevTools Protocol 测试辅助（V2 GUI 真实浏览器 E2E）
//
// 为什么不加 Playwright/Puppeteer：
//   项目坚持零运行时依赖、devDependency 只保留构建必需的 esbuild/postject；测试用
//   一个自写的最小 RFC6455 WebSocket 客户端 + CDP 就够驱动本机 Edge/Chrome headless。
//   Node 18.15 没有稳定的全局 WebSocket，因此这里用 net 自己握手/编解码帧，Node 18/22 通用。
//
// 能力：浏览器发现（DSK_E2E_BROWSER → Edge/Chrome 常见路径）、headless 启动与清理、
//       DevToolsActivePort + /json/list 定位页面 WS、CDP send/events、脚本预注入
//       (__DSK_TOKEN__/__DSK_URL__)、Runtime evaluate / console 与 pageerror 收集、
//       Fetch 请求拦截/替换响应、真实鼠标点击/键盘、Emulation 视口/缩放、AX 树读取。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function browserCandidates() {
  const env = process.env;
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(local, 'Chromium', 'Application', 'chrome.exe'),
    path.join(pf, 'Chromium', 'Application', 'chrome.exe'),
  ];
}

// 找不到可用的 Chromium 系浏览器就明确抛错（不静默跳过——CI 缺少浏览器是环境失败）。
function findBrowser() {
  const override = process.env.DSK_E2E_BROWSER;
  if (override) {
    if (fs.existsSync(override)) return override;
    throw new Error('DSK_E2E_BROWSER 指向的浏览器不存在：' + override);
  }
  const cands = browserCandidates();
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) { /* ignore */ } }
  throw new Error('未找到 Edge/Chrome（GUI E2E 需要 Chromium 系浏览器）。已检查：' + cands.join('；') +
    '。请设置 DSK_E2E_BROWSER 指向 msedge.exe/chrome.exe。');
}

/* ---------------- 最小 WebSocket 客户端（RFC 6455） ---------------- */
function wsConnect(wsUrl, timeoutMs) {
  return new Promise(function (resolve, reject) {
    let u;
    try { u = new URL(wsUrl); } catch (e) { return reject(new Error('非法 ws URL: ' + wsUrl)); }
    const host = u.hostname;
    const port = Number(u.port) || 80;
    const wsPath = (u.pathname || '/') + (u.search || '');
    const key = crypto.randomBytes(16).toString('base64');
    let sock;
    let buf = Buffer.alloc(0);
    let handshakeDone = false;
    let settled = false;
    let fragments = [];
    let fragOpcode = 0;
    const listeners = { message: [], close: [], error: [] };
    function emit(ev, arg) { for (const fn of listeners[ev] || []) { try { fn(arg); } catch (e) { /* ignore */ } } }
    function fail(err) {
      if (settled) return;
      settled = true; try { sock && sock.destroy(); } catch (e) { /* ignore */ }
      reject(err);
    }
    const timer = setTimeout(function () { fail(new Error('WebSocket 连接超时：' + wsUrl)); }, timeoutMs || 15000);

    function sendFrame(opcode, payload) {
      const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
      const len = data.length;
      let header;
      if (len < 126) { header = Buffer.alloc(2); header[1] = 0x80 | len; }
      else if (len < 65536) { header = Buffer.alloc(4); header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
      else { header = Buffer.alloc(10); header[1] = 0x80 | 127; header.writeUInt32BE(Math.floor(len / 0x100000000), 2); header.writeUInt32BE(len >>> 0, 6); }
      header[0] = 0x80 | (opcode & 0x0f);
      const mask = crypto.randomBytes(4);
      const masked = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i % 4];
      try { sock.write(Buffer.concat([header, mask, masked])); } catch (e) { /* ignore */ }
    }
    function handleFrame(fin, opcode, payload) {
      if (opcode === 0x9) { sendFrame(0xA, payload); return; } // ping → pong
      if (opcode === 0xA) return; // pong
      if (opcode === 0x8) { // close
        sendFrame(0x8, Buffer.alloc(0));
        try { sock.end(); } catch (e) { /* ignore */ }
        return;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) { emit('message', opcode === 0x1 ? payload.toString('utf8') : payload); return; }
        fragments = [payload]; fragOpcode = opcode; return;
      }
      if (opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          const all = Buffer.concat(fragments);
          fragments = [];
          emit('message', fragOpcode === 0x1 ? all.toString('utf8') : all);
        }
      }
    }
    function parseFrames() {
      for (;;) {
        if (buf.length < 2) return;
        const b0 = buf[0], b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2); off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          const hi = buf.readUInt32BE(2), lo = buf.readUInt32BE(6);
          len = hi * 0x100000000 + lo; off = 10;
        }
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        let payload;
        if (masked) {
          const mask = buf.slice(off, off + 4);
          payload = Buffer.allocUnsafe(len);
          for (let i = 0; i < len; i++) payload[i] = buf[off + 4 + i] ^ mask[i % 4];
        } else {
          payload = buf.slice(off, off + len);
        }
        buf = buf.slice(need);
        handleFrame(fin, opcode, payload);
      }
    }

    sock = net.connect(port, host, function () {
      const req = 'GET ' + wsPath + ' HTTP/1.1\r\n' +
        'Host: ' + host + ':' + port + '\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n';
      sock.write(req);
    });
    sock.setNoDelay(true);
    sock.on('data', function (d) {
      buf = Buffer.concat([buf, d]);
      if (!handshakeDone) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const head = buf.slice(0, idx).toString('latin1');
        buf = buf.slice(idx + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { fail(new Error('WebSocket 握手失败：' + head.split('\r\n')[0])); return; }
        const expect = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
        const m = /Sec-WebSocket-Accept:\s*(\S+)/i.exec(head);
        if (m && m[1] !== expect) { fail(new Error('WebSocket 握手校验失败')); return; }
        handshakeDone = true; settled = true;
        clearTimeout(timer);
        resolve({
          send: function (text) { sendFrame(0x1, text); },
          close: function () {
            try { sendFrame(0x8, Buffer.alloc(0)); } catch (e) { /* ignore */ }
            try { sock.end(); } catch (e) { /* ignore */ }
          },
          on: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
          _destroy: function () { try { sock.destroy(); } catch (e) { /* ignore */ } },
        });
        parseFrames();
        return;
      }
      parseFrames();
    });
    sock.on('error', function (e) { if (!settled) fail(e); else emit('error', e); });
    sock.on('close', function () { if (!settled) fail(new Error('WebSocket 已关闭')); else emit('close'); });
  });
}

/* ---------------- CDP 连接（页面级 WS） ---------------- */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
    ws.on('message', function (raw) {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else p.resolve(msg.result || {});
        return;
      }
      if (msg.method) {
        const list = this.handlers.get(msg.method) || [];
        for (const fn of list) {
          try { fn(msg.params || {}); } catch (e) { /* ignore */ }
        }
      }
    }.bind(this));
    ws.on('close', function () {
      for (const p of this.pending.values()) p.reject(new Error('CDP 连接已关闭'));
      this.pending.clear();
    }.bind(this));
  }
  on(method, fn) {
    let list = this.handlers.get(method);
    if (!list) { list = []; this.handlers.set(method, list); }
    list.push(fn);
  }
  send(method, params, timeoutMs) {
    const id = this.nextId++;
    const p = new Promise(function (resolve, reject) {
      const t = setTimeout(function () {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); }
      }.bind(this), timeoutMs || 30000);
      this.pending.set(id, {
        resolve: function (v) { clearTimeout(t); resolve(v); },
        reject: function (e) { clearTimeout(t); reject(e); },
      });
    }.bind(this));
    this.ws.send(JSON.stringify({ id: id, method: method, params: params || {} }));
    return p;
  }
  close() { try { this.ws.close(); } catch (e) { /* ignore */ } }
}

function httpJson(port, pathname) {
  return new Promise(function (resolve, reject) {
    const req = http.get({ host: '127.0.0.1', port: port, path: pathname, timeout: 5000 }, function (res) {
      let b = '';
      res.on('data', function (c) { b += c; });
      res.on('end', function () { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
  });
}

async function launchBrowser() {
  const exe = findBrowser();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-cdp-profile-'));
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--metrics-recording-only', '--mute-audio', '--hide-scrollbars',
    '--no-sandbox',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  proc.stderr.on('data', function (d) { stderr += d.toString('utf8').slice(-4000); });
  let exited = false;
  proc.on('exit', function () { exited = true; });
  const portFile = path.join(profile, 'DevToolsActivePort');
  let port = 0;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (exited) throw new Error('浏览器启动失败（提前退出）：' + stderr.slice(-500));
    try {
      const raw = fs.readFileSync(portFile, 'utf8').trim();
      const first = raw.split(/\r?\n/)[0];
      if (/^\d+$/.test(first)) { port = Number(first); break; }
    } catch (e) { /* not ready */ }
    await sleep(100);
  }
  if (!port) {
    try { proc.kill(); } catch (e) { /* ignore */ }
    throw new Error('浏览器未在 20s 内写出 DevToolsActivePort：' + stderr.slice(-500));
  }
  // 等页面 target 就绪
  let pageTarget = null;
  const t2 = Date.now() + 15000;
  while (Date.now() < t2) {
    try {
      const list = await httpJson(port, '/json/list');
      pageTarget = (Array.isArray(list) ? list : []).find(function (t) { return t.type === 'page' && t.webSocketDebuggerUrl; });
      if (pageTarget) break;
    } catch (e) { /* retry */ }
    await sleep(100);
  }
  if (!pageTarget) {
    try { proc.kill(); } catch (e) { /* ignore */ }
    throw new Error('浏览器调试端口已开但未找到 page target');
  }
  const ws = await wsConnect(pageTarget.webSocketDebuggerUrl, 15000);
  const cdp = new Cdp(ws);
  const session = {
    exe: exe, proc: proc, profile: profile, port: port, cdp: cdp,
    close: async function () {
      try { cdp.close(); } catch (e) { /* ignore */ }
      try { await Promise.race([cdp.send('Browser.close', {}, 1500), sleep(1200)]); } catch (e) { /* ignore */ }
      if (!exited) {
        try { proc.kill(); } catch (e) { /* ignore */ }
        await sleep(200);
      }
      if (!exited && process.platform === 'win32') {
        try { spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch (e) { /* ignore */ }
      }
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { /* ignore */ }
    },
  };
  return session;
}

/* ---------------- 页面级辅助 ---------------- */
class CdpPage {
  constructor(session) {
    this.session = session;
    this.cdp = session.cdp;
    this.errors = [];
    this.consoleErrors = [];
    this.stubHandler = null;
    this.requests = [];
  }
  async init(opts) {
    const o = opts || {};
    const cdp = this.cdp;
    cdp.on('Runtime.exceptionThrown', (p) => {
      const d = p && p.exceptionDetails ? p.exceptionDetails : {};
      const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
      this.errors.push(String(msg));
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p && p.type === 'error') {
        const text = (p.args || []).map(function (a) { return a.value !== undefined ? String(a.value) : (a.description || ''); }).join(' ');
        this.consoleErrors.push(text);
      }
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p && p.entry && p.entry.level === 'error') this.consoleErrors.push(String(p.entry.text || ''));
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    try { await cdp.send('Log.enable'); } catch (e) { /* optional */ }
    try { await cdp.send('Accessibility.enable'); } catch (e) { /* optional */ }
    if (o.token !== undefined || o.baseUrl !== undefined) {
      const token = JSON.stringify(String(o.token || ''));
      const base = JSON.stringify(String(o.baseUrl || ''));
      const src = 'try{Object.defineProperty(window,"__DSK_TOKEN__",{value:' + token + ',configurable:true});' +
        'Object.defineProperty(window,"__DSK_URL__",{value:' + base + ',configurable:true});}catch(e){}';
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: src });
    }
    // Fetch 拦截：只拦 API 请求，由 stubHandler 决定响应或继续
    if (o.interceptApi !== false) {
      cdp.on('Fetch.requestPaused', (p) => {
        this._onRequestPaused(p).catch(() => {});
      });
      await cdp.send('Fetch.enable', {
        patterns: [{ urlPattern: '*api*', requestStage: 'Request' }],
      });
    }
  }
  async _onRequestPaused(p) {
    const req = p.request || {};
    let url;
    try { url = new URL(req.url); } catch (e) { return this.cdp.send('Fetch.continueRequest', { requestId: p.requestId }); }
    const record = { method: req.method, path: url.pathname + url.search, url: req.url, postData: req.postData || '', headers: req.headers };
    this.requests.push(record);
    let spec = null;
    if (typeof this.stubHandler === 'function') {
      try { spec = await this.stubHandler(record); } catch (e) { spec = null; }
    }
    if (spec && typeof spec === 'object') {
      const bodyBuf = Buffer.from(typeof spec.body === 'string' ? spec.body : JSON.stringify(spec.body === undefined ? {} : spec.body), 'utf8');
      const headers = [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }].concat(Object.keys(spec.headers || {}).map(function (k) { return { name: k, value: String(spec.headers[k]) }; }));
      await this.cdp.send('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: Number(spec.status) || 200,
        responseHeaders: headers,
        body: bodyBuf.toString('base64'),
      });
    } else {
      await this.cdp.send('Fetch.continueRequest', { requestId: p.requestId });
    }
  }
  async navigate(url, waitExpr) {
    const loaded = new Promise((resolve) => {
      const t = setTimeout(resolve, 15000);
      this.cdp.on('Page.loadEventFired', () => { clearTimeout(t); resolve(); });
    });
    await this.cdp.send('Page.navigate', { url: url });
    await loaded;
    if (waitExpr) await this.waitFor(waitExpr, 15000);
  }
  async reload(waitExpr) {
    const loaded = new Promise((resolve) => {
      const t = setTimeout(resolve, 15000);
      this.cdp.on('Page.loadEventFired', () => { clearTimeout(t); resolve(); });
    });
    await this.cdp.send('Page.reload', {});
    await loaded;
    if (waitExpr) await this.waitFor(waitExpr, 15000);
  }
  async evaluate(expression, timeoutMs) {
    const res = await this.cdp.send('Runtime.evaluate', {
      expression: expression, awaitPromise: true, returnByValue: true, userGesture: true,
    }, timeoutMs || 30000);
    if (res && res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error('evaluate 异常：' + ((d.exception && d.exception.description) || d.text || JSON.stringify(d)).slice(0, 400));
    }
    return res && res.result ? res.result.value : undefined;
  }
  async waitFor(expression, timeoutMs, label) {
    const deadline = Date.now() + (timeoutMs || 10000);
    let last;
    while (Date.now() < deadline) {
      try {
        const v = await this.evaluate('(function(){ try { return (' + expression + '); } catch(e) { return false; } })()', 5000);
        if (v) return v;
        last = v;
      } catch (e) { last = e.message; }
      await sleep(80);
    }
    throw new Error('waitFor 超时（' + (label || expression.slice(0, 80)) + '），last=' + JSON.stringify(last));
  }
  async text(selector) {
    return this.evaluate('(function(){var e=document.querySelector(' + JSON.stringify(selector) + '); return e ? e.textContent : null;})()');
  }
  async attr(selector, name) {
    return this.evaluate('(function(){var e=document.querySelector(' + JSON.stringify(selector) + '); return e ? e.getAttribute(' + JSON.stringify(name) + ') : null;})()');
  }
  async exists(selector) {
    return this.evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')');
  }
  async count(selector) {
    return this.evaluate('document.querySelectorAll(' + JSON.stringify(selector) + ').length');
  }
  async click(selector) {
    const rect = await this.evaluate('(function(){var e=document.querySelector(' + JSON.stringify(selector) + ');' +
      'if(!e) return null; e.scrollIntoView({block:"center",inline:"center"}); var r=e.getBoundingClientRect();' +
      'return {x:r.left+r.width/2, y:r.top+r.height/2, w:r.width, h:r.height, disabled:!!e.disabled};})()');
    if (!rect || rect.w <= 0 || rect.h <= 0) throw new Error('click 目标不可见或不存在：' + selector);
    if (rect.disabled) throw new Error('click 目标处于 disabled：' + selector);
    const x = Math.round(rect.x), y = Math.round(rect.y);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x, y: y });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x, y: y, button: 'left', buttons: 1, clickCount: 1 });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x, y: y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(40);
  }
  async pressKey(key) {
    const map = { Tab: 9, Enter: 13, Escape: 27, ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, Backspace: 8, Delete: 46 };
    const code = map[key] || 0;
    const codeName = key === ' ' ? 'Space' : key;
    const params = { key: key, code: codeName, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
    await this.cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, params));
    await this.cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, params));
    await sleep(30);
  }
  async fill(selector, value) {
    await this.evaluate('(function(){var e=document.querySelector(' + JSON.stringify(selector) + '); if(!e) throw new Error("no input"); e.focus(); e.value=' + JSON.stringify(String(value)) + '; e.dispatchEvent(new Event("input",{bubbles:true})); e.dispatchEvent(new Event("change",{bubbles:true}));})()');
  }
  async setCheckbox(selector, checked) {
    await this.evaluate('(function(){var e=document.querySelector(' + JSON.stringify(selector) + '); if(!e) throw new Error("no checkbox"); if(e.checked !== ' + (checked ? 'true' : 'false') + '){ e.click(); }})()');
    await sleep(30);
  }
  async setViewport(width, height, deviceScaleFactor, mobile) {
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: width, height: height, deviceScaleFactor: deviceScaleFactor || 1, mobile: !!mobile,
    });
  }
  // 截取当前视口为 PNG。给了 outPath 就写文件并返回路径，否则返回 Buffer。
  // 用于生成 README 演示图（真实 UI 渲染，数据可以是演示用合成报告）。
  async screenshot(outPath) {
    const r = await this.cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const buf = Buffer.from(r && r.data ? r.data : '', 'base64');
    if (!buf.length) throw new Error('captureScreenshot 返回空数据');
    if (outPath) { fs.writeFileSync(outPath, buf); return outPath; }
    return buf;
  }
  async axTree() {
    const r = await this.cdp.send('Accessibility.getFullAXTree');
    return r && Array.isArray(r.nodes) ? r.nodes : [];
  }
  clearErrors() { this.errors.length = 0; this.consoleErrors.length = 0; }
  takeRequests() { const r = this.requests.slice(); this.requests.length = 0; return r; }
}

async function launchPage(opts) {
  const session = await launchBrowser();
  const page = new CdpPage(session);
  try {
    await page.init(opts);
  } catch (e) {
    await session.close();
    throw e;
  }
  page.close = async function () { await session.close(); };
  return page;
}

module.exports = { findBrowser, launchPage, launchBrowser, CdpPage, wsConnect };
