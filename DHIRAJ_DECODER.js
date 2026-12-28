'use strict';
/*
 * HTMLObfuscateBot (@HTMLObfuscateBot / DHIRAJ9619_HTMLOBF_PROTECTED)
 * decode engine (AF HTML Decoder Bot).
 * Usage: node HTMLOBF_DECODER.js <input.html> <output.html> [report.json]
 *
 * Layer route (see METHOD.md):
 *  L0 outer VM loader (24-state dispatch, hex blobs, env-keyed decrypt)
 *     -> (0,eval)(payloadJS)   [captured by rewriting that exact call
 *        pattern to a hook; eval itself stays native]
 *  L1 inner VM (switch dispatch, credit-comment check)
 *     -> document.open/write(finalPageHTML)/close  [captured]
 *  L2 final page: readable HTML/CSS + VM-compiled app script.
 *  L3 JS decode: the VM-compiled app script is decompiled to readable JS
 *     (bytecode lifter + inner obfuscator-layer removal, see METHOD.md
 *     "Layer 2 JS decode") and replaces the VM script in the output.
 *     If JS decode fails for any reason, the L2 page is output as-is and
 *     the report says why (jsDecode.ok=false).
 * The protected header comment is stripped from the output.
 * Fake browser env: no process/module/require/Buffer/global/setImmediate
 * in the vm context, webdriver=false, normal Chrome UA, nonzero outer
 * size, faithful comment/doctype/html/head/body/script node tree.
 * No network: fetch/XHR/WebSocket/Worker are recording stubs that fail.
 * NOTE: vm is not a security boundary; embedders must run this as a
 * separate, resource-limited, network-less child process.
 */
const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');

// Larger apps lift/deobfuscate through deeply nested expression trees
// (recursive region execution + AST walks). The default V8 stack
// (~984 KB) overflows on them ("Maximum call stack size exceeded" in
// jsDecode, second sample 2026-12-27: 1.8 MB input), so re-exec once
// with a bigger stack. Guarded by env flag; embedders running this as
// a resource-limited child keep the same limits (16 MB stack reserve).
if (!process.env.HTMLOBF_STACK_BOOSTED) {
  const { spawnSync } = require('child_process');
  const r = spawnSync(process.execPath,
    ['--stack-size=16384', __filename, ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, HTMLOBF_STACK_BOOSTED: '1' } });
  process.exit(r.status === null ? 1 : r.status);
}

const [inPath, outPath, reportPath] = process.argv.slice(2);
if (!inPath || !outPath) { console.error('usage: node HTMLOBF_DECODER.js <input.html> <output.html> [report.json]'); process.exit(2); }
const html = fs.readFileSync(inPath, 'utf8');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
  .map(m => ({ attrs: m[1], code: m[2], index: m.index }));
const executable = scripts.filter(s => !/\bsrc\s*=/.test(s.attrs) && !/type\s*=\s*["'](?!text\/javascript|application\/javascript)/i.test(s.attrs));

// ---------- access logging ----------
const access = new Map();
let logging = false;
const logA = p => { if (logging) access.set(p, (access.get(p) || 0) + 1); };
function proxied(obj, p) {
  return new Proxy(obj, {
    get(t, prop) { if (typeof prop === 'string') logA(p + '.' + prop); const v = Reflect.get(t, prop, t); return (typeof v === 'function' && !/^class[\s{]/.test(Function.prototype.toString.call(v))) ? v.bind(t) : v; },
    set(t, prop, v) { if (typeof prop === 'string') logA(p + '.' + prop + ' (set)'); return Reflect.set(t, prop, v); },
    has(t, prop) { if (typeof prop === 'string') logA(p + '.' + prop + ' (in)'); return Reflect.has(t, prop); },
  });
}

// ---------- capture sinks ----------
const writes = [], innerHTMLSets = [], evalCaptures = [], functionCaptures = [];
const consoleLog = [], networkAttempts = [], errors = [];
// Sample app code run in the capture/oracle sandboxes is async in some
// variants; its unhandled rejections (stub-DOM failures etc.) must not
// crash the decoder after a successful decode (third sample exited 1
// with ok:true). Count them for the report, never rethrow.
let sandboxRejections = 0;
process.on('unhandledRejection', () => { sandboxRejections++; });
const listeners = new Map();
const addListener = (target, type, fn) => {
  if (!listeners.has(target)) listeners.set(target, new Map());
  const m = listeners.get(target); if (!m.has(type)) m.set(type, []); m.get(type).push(fn);
};

// ---------- fake DOM ----------
function makeElement(tag, attrs = {}, text = '') {
  const el = {
    nodeType: 1, nodeName: tag.toUpperCase(), tagName: tag.toUpperCase(), localName: tag.toLowerCase(),
    id: attrs.id || '', className: attrs.class || '', type: attrs.type || '', src: attrs.src || '',
    childNodes: [], children: [], parentNode: null, ownerDocument: null,
    nextSibling: null, previousSibling: null, firstChild: null, lastChild: null,
    firstElementChild: null, lastElementChild: null,
    dataset: {}, _attrs: { ...attrs }, _text: text,
    offsetWidth: 100, offsetHeight: 100, clientWidth: 100, clientHeight: 100,
    scrollWidth: 100, scrollHeight: 100, offsetTop: 0, offsetLeft: 0,
    value: '', checked: false, disabled: false, hidden: false, tabIndex: 0,
  };
  el.style = new Proxy({ cssText: '', setProperty() {}, removeProperty() {}, getPropertyValue: () => '' }, {
    get(t, p) { return p in t ? t[p] : ''; }, set(t, p, v) { t[p] = v; return true; },
  });
  el.classList = { add() {}, remove() {}, toggle: () => false, contains: () => false, replace() {} };
  Object.defineProperty(el, 'textContent', { get() { return el._text; }, set(v) { el._text = String(v); } });
  Object.defineProperty(el, 'innerText', { get() { return el._text; }, set(v) { el._text = String(v); } });
  let _ih = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return _ih; },
    set(v) { _ih = String(v); innerHTMLSets.push({ tag: el.tagName, id: el.id, len: _ih.length, head: _ih.slice(0, 160) }); },
  });
  el._setInnerHTMLRaw = v => { _ih = v; };
  Object.defineProperty(el, 'outerHTML', {
    get() { return `<${tag}${el.id ? ` id="${el.id}"` : ''}>${_ih || el._text}</${tag}>`; },
    set(v) { innerHTMLSets.push({ tag: el.tagName, id: el.id, len: String(v).length, head: String(v).slice(0, 160), outer: true }); },
  });
  el.getAttribute = n => (n in el._attrs ? el._attrs[n] : null);
  el.setAttribute = (n, v) => { el._attrs[n] = String(v); if (n === 'id') el.id = String(v); };
  el.hasAttribute = n => n in el._attrs;
  el.removeAttribute = n => { delete el._attrs[n]; };
  el.appendChild = c => { el.childNodes.push(c); if (c && c.nodeType === 1) el.children.push(c); if (c) c.parentNode = el; if (c && c.id) byId.set(c.id, c); return c; };
  el.append = (...cs) => cs.forEach(c => { if (c && typeof c === 'object') el.appendChild(c); });
  el.prepend = el.append; el.insertBefore = c => el.appendChild(c);
  el.removeChild = c => { el.childNodes = el.childNodes.filter(x => x !== c); return c; };
  el.remove = () => {}; el.replaceWith = () => {};
  el.querySelector = sel => querySelector(sel);
  el.querySelectorAll = sel => querySelectorAll(sel);
  el.getElementsByTagName = t => getElementsByTagName(t);
  el.getElementsByClassName = () => [];
  el.addEventListener = (type, fn) => addListener('element:' + (el.id || tag), type, fn);
  el.removeEventListener = () => {}; el.dispatchEvent = () => true;
  el.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100 });
  el.focus = () => {}; el.blur = () => {}; el.click = () => {};
  el.cloneNode = () => makeElement(tag, { ...attrs }, text);
  el.contains = () => false; el.closest = () => null; el.matches = () => false;
  if (tag.toLowerCase() === 'canvas') {
    el.width = 300; el.height = 150;
    el.getContext = (kind) => {
      logA('canvas.getContext(' + kind + ')');
      if (String(kind).includes('webgl')) return proxied({
        canvas: el, drawingBufferWidth: 300, drawingBufferHeight: 150,
        getParameter: p => (p === 7936 ? 'WebKit' : p === 7937 ? 'WebKit WebGL' : p === 7938 ? 'WebGL 1.0 (OpenGL ES 2.0 Chromium)' : p === 37445 ? 'Google Inc. (Intel)' : p === 37446 ? 'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)' : 0),
        getExtension: n => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446 } : {}),
        getSupportedExtensions: () => ['WEBGL_debug_renderer_info', 'OES_texture_float'],
        createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, createProgram: () => ({}),
        createShader: () => ({}), shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {}, useProgram() {},
        getAttribLocation: () => 0, enableVertexAttribArray() {}, vertexAttribPointer() {}, drawArrays() {},
        readPixels() {}, viewport() {}, clearColor() {}, clear() {},
      }, 'webgl');
      return proxied({
        canvas: el, fillStyle: '', strokeStyle: '', font: '', textBaseline: '',
        fillRect() {}, clearRect() {}, fillText() {}, strokeText() {}, measureText: t => ({ width: String(t).length * 7 }),
        beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, closePath() {},
        createLinearGradient: () => ({ addColorStop() {} }), getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
        putImageData() {}, drawImage() {}, save() {}, restore() {}, translate() {}, scale() {}, rotate() {},
      }, 'canvas2d');
    };
    el.toDataURL = () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
    el.toBlob = cb => cb && cb(null);
  }
  if (tag.toLowerCase() === 'iframe') {
    Object.defineProperty(el, 'contentWindow', { get() { return ctxGlobal; } });
    Object.defineProperty(el, 'contentDocument', { get() { return documentProxy; } });
  }
  return proxied(el, 'element<' + tag + (el.id ? '#' + el.id : '') + '>');
}
let ctxGlobal = null;
const byId = new Map();
const scriptEls = scripts.map(s => {
  const attrs = {};
  for (const a of s.attrs.matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
  const el = makeElement('script', attrs, s.code);
  if (attrs.id) byId.set(attrs.id, el);
  return el;
});
for (const m of html.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*\bid\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)>/g)) {
  const id = m[3] ?? m[4]; if (id && !byId.has(id)) byId.set(id, makeElement(m[1], { id }));
}
const headEl = makeElement('head'), bodyEl = makeElement('body'), htmlEl = makeElement('html');
htmlEl._setInnerHTMLRaw(html);
// Faithful node tree: comment(s) + doctype + html>head(meta)+body(script...)
// (inner layer walks document.childNodes looking for the credit comment)
function makeCommentNode(text) {
  return proxied({
    nodeType: 8, nodeName: '#comment', nodeValue: text, data: text, textContent: text,
    length: text.length, childNodes: [], children: [], parentNode: null, ownerDocument: null,
    nextSibling: null, previousSibling: null,
  }, 'commentNode');
}
const commentNodes = [...html.matchAll(/<!--([\s\S]*?)-->/g)].map(m => makeCommentNode(m[1]));
const doctypeNode = proxied({
  nodeType: 10, nodeName: 'html', name: 'html', nodeValue: null, data: null, textContent: null,
  childNodes: [], children: [], parentNode: null, ownerDocument: null, nextSibling: null, previousSibling: null,
  publicId: '', systemId: '',
}, 'doctype');
const metaEl = makeElement('meta', { charset: 'UTF-8' });
function linkTree(parent, kids) {
  parent.childNodes = kids;
  parent.children = kids.filter(k => k.nodeType === 1);
  parent.firstChild = kids[0] ?? null;
  parent.lastChild = kids[kids.length - 1] ?? null;
  kids.forEach((k, i) => {
    k.parentNode = parent;
    k.nextSibling = kids[i + 1] ?? null;
    k.previousSibling = kids[i - 1] ?? null;
  });
}
linkTree(headEl, [metaEl]);
linkTree(bodyEl, scriptEls);
linkTree(htmlEl, [headEl, bodyEl]);
const docKids = [...commentNodes, doctypeNode, htmlEl];
function getElementsByTagName(tag) {
  const t = String(tag).toLowerCase();
  if (t === '*') return [htmlEl, headEl, bodyEl, ...scriptEls];
  if (t === 'script') return scriptEls.slice();
  if (t === 'head') return [headEl]; if (t === 'body') return [bodyEl]; if (t === 'html') return [htmlEl];
  return [];
}
const classRegistry = new Map();
for (const m of html.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)>/g)) {
  for (const c of (m[3] ?? m[4] ?? '').split(/\s+/).filter(Boolean)) {
    if (!classRegistry.has(c)) classRegistry.set(c, []);
    classRegistry.get(c).push(makeElement(m[1], { class: c }));
  }
}
function querySelectorAll(sel) {
  sel = String(sel).trim(); let out = [];
  const idm = sel.match(/^#([\w-]+)$/) || sel.match(/\[id\s*=\s*["']?([\w-]+)["']?\]/);
  const clsm = sel.match(/^\.([\w-]+)$/);
  if (idm) { const el = byId.get(idm[1]); out = el ? [el] : []; }
  else if (clsm) out = (classRegistry.get(clsm[1]) || []).slice();
  else if (/^[a-zA-Z][\w-]*$/.test(sel)) out = getElementsByTagName(sel);
  else if (sel === '*') out = getElementsByTagName('*');
  else {
    const parts = sel.split(/[\s>+~]+/).filter(Boolean);
    const last = parts[parts.length - 1] || '';
    if (/^[#.]/.test(last) || /^[a-zA-Z]/.test(last)) out = querySelectorAll(last);
  }
  out.item = i => out[i] ?? null; return out;
}
const querySelector = sel => querySelectorAll(sel)[0] ?? null;

const locationObj = proxied({
  href: 'https://example.com/index.html', protocol: 'https:', host: 'example.com', hostname: 'example.com',
  port: '', pathname: '/index.html', search: '', hash: '', origin: 'https://example.com',
  assign() {}, replace() {}, reload() {}, toString() { return this.href; },
}, 'location');

const documentObj = {
  nodeType: 9, nodeName: '#document', childNodes: docKids, children: [htmlEl],
  firstChild: docKids[0], lastChild: htmlEl, doctype: doctypeNode,
  documentElement: htmlEl, head: headEl, body: bodyEl,
  title: (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '',
  readyState: 'complete', characterSet: 'UTF-8', charset: 'UTF-8', compatMode: 'CSS1Compat',
  URL: 'https://example.com/index.html', documentURI: 'https://example.com/index.html',
  location: locationObj, cookie: '', referrer: '', domain: 'example.com',
  currentScript: null, scripts: scriptEls, forms: [], images: [], links: [], anchors: [], embeds: [], plugins: [],
  hidden: false, visibilityState: 'visible', fullscreenElement: null, activeElement: bodyEl,
  fonts: { check: () => true, load: () => Promise.resolve([]), ready: Promise.resolve(), add() {}, delete: () => false, has: () => true, forEach() {} },
  getElementById: id => byId.get(String(id)) ?? null,
  getElementsByTagName, getElementsByClassName: () => [], getElementsByName: () => [],
  querySelector, querySelectorAll,
  createElement: tag => makeElement(String(tag)),
  createElementNS: (ns, tag) => makeElement(String(tag)),
  createTextNode: t => ({ nodeType: 3, nodeName: '#text', textContent: String(t), data: String(t), childNodes: [] }),
  createComment: t => ({ nodeType: 8, nodeName: '#comment', textContent: String(t), data: String(t), childNodes: [] }),
  createDocumentFragment: () => makeElement('#fragment'),
  createTreeWalker: (root, whatToShow) => {
    const show = whatToShow === undefined ? 0xFFFFFFFF : whatToShow;
    const all = [];
    const walk = n => { if (!n) return; all.push(n); (n.childNodes || []).forEach(walk); };
    walk(root || documentObj);
    const nodes = all.filter(n => show === 0xFFFFFFFF || (show & (1 << (n.nodeType - 1))));
    let i = -1;
    return { root, whatToShow: show, currentNode: root || null,
      nextNode() { i++; this.currentNode = nodes[i] ?? null; return this.currentNode; },
      previousNode() { i--; this.currentNode = nodes[i] ?? null; return this.currentNode; },
      firstChild: () => null, lastChild: () => null, nextSibling: () => null, previousSibling: () => null, parentNode: () => null };
  },
  createNodeIterator: (root, whatToShow) => documentObj.createTreeWalker(root, whatToShow),
  addEventListener: (type, fn) => addListener('document', type, fn),
  removeEventListener: () => {}, dispatchEvent: () => true, hasFocus: () => true,
  open: (...a) => { logA('document.open'); },
  write: (...a) => { const s = a.map(String).join(''); writes.push(s); },
  writeln: (...a) => { writes.push(a.map(String).join('') + '\n'); },
  close: () => { logA('document.close'); },
  execCommand: () => true, getSelection: () => ({ toString: () => '', rangeCount: 0 }),
  elementFromPoint: () => bodyEl,
};
const documentProxy = proxied(documentObj, 'document');
for (const n of [...docKids, headEl, bodyEl, metaEl, ...scriptEls]) { try { n.ownerDocument = documentProxy; } catch (_) {} }

// ---------- navigator / screen ----------
const pluginArr = ['PDF Viewer', 'Chrome PDF Viewer', 'Chromium PDF Viewer', 'Microsoft Edge PDF Viewer', 'WebKit built-in PDF']
  .map(name => ({ name, filename: 'internal-pdf-viewer', description: 'Portable Document Format', length: 1 }));
pluginArr.item = i => pluginArr[i] ?? null; pluginArr.namedItem = n => pluginArr.find(p => p.name === n) ?? null; pluginArr.refresh = () => {};
const mimeArr = [{ type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format' }, { type: 'text/pdf', suffixes: 'pdf', description: 'Portable Document Format' }];
mimeArr.item = i => mimeArr[i] ?? null; mimeArr.namedItem = n => mimeArr.find(m => m.type === n) ?? null;
const navigatorObj = proxied({
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  appVersion: '5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  appName: 'Netscape', appCodeName: 'Mozilla', product: 'Gecko', productSub: '20030107',
  language: 'en-US', languages: ['en-US', 'en'], platform: 'Win32', vendor: 'Google Inc.', vendorSub: '',
  onLine: true, cookieEnabled: true, webdriver: false, doNotTrack: null,
  hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 0, pdfViewerEnabled: true,
  plugins: pluginArr, mimeTypes: mimeArr, javaEnabled: () => false,
  userAgentData: { brands: [{ brand: 'Google Chrome', version: '131' }, { brand: 'Chromium', version: '131' }, { brand: 'Not_A Brand', version: '24' }], mobile: false, platform: 'Windows', getHighEntropyValues: () => Promise.resolve({ architecture: 'x86', bitness: '64', platform: 'Windows', platformVersion: '15.0.0', model: '', uaFullVersion: '131.0.0.0' }) },
  permissions: { query: q => Promise.resolve({ state: 'granted', name: q && q.name, addEventListener() {} }) },
  mediaDevices: { enumerateDevices: () => Promise.resolve([]), getUserMedia: () => Promise.reject(new Error('denied')) },
  clipboard: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') },
  storage: { estimate: () => Promise.resolve({ quota: 1e11, usage: 1e6 }) },
  connection: { effectiveType: '4g', downlink: 10, rtt: 50, saveData: false, addEventListener() {} },
  getBattery: () => Promise.resolve({ charging: true, level: 1, addEventListener() {} }),
  sendBeacon: () => true, vibrate: () => true, share: () => Promise.resolve(),
  serviceWorker: { register: () => Promise.reject(new Error('no sw')), controller: null, addEventListener() {} },
}, 'navigator');
const screenObj = proxied({
  width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, availLeft: 0, availTop: 0,
  colorDepth: 24, pixelDepth: 24, orientation: { type: 'landscape-primary', angle: 0, addEventListener() {} },
}, 'screen');

// ---------- window globals ----------
const timers = []; let timerSeq = 0;
const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(String(k), String(v)), removeItem: k => m.delete(k), clear: () => m.clear(), key: i => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const sandbox = {};
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
sandbox.top = sandbox; sandbox.parent = sandbox; sandbox.frames = sandbox; sandbox.opener = null;
sandbox.document = documentProxy; sandbox.navigator = navigatorObj; sandbox.screen = screenObj;
sandbox.location = locationObj;
sandbox.history = proxied({ length: 1, state: null, pushState() {}, replaceState() {}, back() {}, forward() {}, go() {} }, 'history');
sandbox.innerWidth = 1920; sandbox.innerHeight = 969; sandbox.outerWidth = 1920; sandbox.outerHeight = 1040;
sandbox.screenX = 0; sandbox.screenY = 0; sandbox.screenLeft = 0; sandbox.screenTop = 0;
sandbox.devicePixelRatio = 1; sandbox.scrollX = 0; sandbox.scrollY = 0; sandbox.pageXOffset = 0; sandbox.pageYOffset = 0;
sandbox.localStorage = storage(); sandbox.sessionStorage = storage();
sandbox.console = {
  log: (...a) => consoleLog.push('log: ' + a.map(String).join(' ').slice(0, 300)),
  info: (...a) => consoleLog.push('info: ' + a.map(String).join(' ').slice(0, 300)),
  warn: (...a) => consoleLog.push('warn: ' + a.map(String).join(' ').slice(0, 300)),
  error: (...a) => consoleLog.push('error: ' + a.map(String).join(' ').slice(0, 300)),
  debug() {}, clear() {}, table() {}, dir() {}, trace() {}, assert() {}, count() {}, time() {}, timeEnd() {}, group() {}, groupEnd() {},
};
sandbox.setTimeout = (fn, ms, ...a) => { const id = ++timerSeq; timers.push({ id, fn, ms: ms || 0, a, interval: false }); return id; };
sandbox.setInterval = (fn, ms, ...a) => { const id = ++timerSeq; timers.push({ id, fn, ms: ms || 0, a, interval: true }); return id; };
sandbox.clearTimeout = id => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); };
sandbox.clearInterval = sandbox.clearTimeout;
sandbox.requestAnimationFrame = fn => sandbox.setTimeout(() => fn(performance.now()), 16);
sandbox.cancelAnimationFrame = sandbox.clearTimeout;
sandbox.requestIdleCallback = fn => sandbox.setTimeout(() => fn({ didTimeout: false, timeRemaining: () => 50 }), 1);
sandbox.cancelIdleCallback = sandbox.clearTimeout;
sandbox.queueMicrotask = queueMicrotask;
sandbox.addEventListener = (type, fn) => addListener('window', type, fn);
sandbox.removeEventListener = () => {}; sandbox.dispatchEvent = () => true;
sandbox.alert = m => consoleLog.push('alert: ' + String(m).slice(0, 200));
sandbox.confirm = () => true; sandbox.prompt = () => null;
sandbox.atob = atob; sandbox.btoa = btoa;
sandbox.TextEncoder = TextEncoder; sandbox.TextDecoder = TextDecoder;
sandbox.URL = URL; sandbox.URLSearchParams = URLSearchParams;
sandbox.performance = performance;
sandbox.crypto = crypto.webcrypto;
sandbox.getComputedStyle = () => new Proxy({}, { get: (t, p) => (p === 'getPropertyValue' ? () => '' : ''), set: () => true });
sandbox.matchMedia = q => ({ matches: false, media: String(q), onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => true });
sandbox.fetch = (...a) => { networkAttempts.push('fetch ' + String(a[0] && a[0].url || a[0]).slice(0, 160)); return Promise.reject(new Error('network disabled')); };
sandbox.XMLHttpRequest = class { open(m, u) { networkAttempts.push('xhr ' + m + ' ' + String(u).slice(0, 160)); } send() { throw new Error('network disabled'); } setRequestHeader() {} addEventListener() {} abort() {} };
sandbox.WebSocket = class { constructor(u) { networkAttempts.push('ws ' + String(u).slice(0, 160)); throw new Error('network disabled'); } };
sandbox.Worker = class { constructor(u) { networkAttempts.push('worker ' + String(u).slice(0, 160)); throw new Error('workers disabled'); } };
sandbox.Blob = Blob; sandbox.File = File; sandbox.FileReader = class { readAsText() {} addEventListener() {} };
sandbox.FormData = FormData; sandbox.Headers = Headers; sandbox.Request = Request; sandbox.Response = Response;
sandbox.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
sandbox.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
sandbox.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
sandbox.Event = class Event { constructor(type, opts) { this.type = type; Object.assign(this, opts); } preventDefault() {} stopPropagation() {} stopImmediatePropagation() {} };
sandbox.CustomEvent = class CustomEvent extends sandbox.Event { constructor(type, opts) { super(type, opts); this.detail = opts && opts.detail; } };
sandbox.KeyboardEvent = class extends sandbox.Event {}; sandbox.MouseEvent = class extends sandbox.Event {};
sandbox.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_TYPE_NODE: 10, DOCUMENT_FRAGMENT_NODE: 11 };
sandbox.NodeFilter = { SHOW_ALL: 0xFFFFFFFF, SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_COMMENT: 128, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
sandbox.HTMLElement = class HTMLElement {}; sandbox.Element = class Element {};
sandbox.HTMLCanvasElement = class HTMLCanvasElement {}; sandbox.Comment = class Comment {};
sandbox.Image = class Image { constructor() { this.width = 0; this.height = 0; } };
sandbox.Audio = class Audio { play() { return Promise.resolve(); } pause() {} };
sandbox.AudioContext = class { constructor() { this.sampleRate = 48000; this.state = 'running'; this.destination = {}; } createOscillator() { return { frequency: { value: 440 }, connect() {}, start() {}, stop() {} }; } createAnalyser() { return { fftSize: 2048, frequencyBinCount: 1024, getFloatFrequencyData() {}, connect() {} }; } createGain() { return { gain: { value: 1 }, connect() {} }; } resume() { return Promise.resolve(); } close() { return Promise.resolve(); } };
sandbox.webkitAudioContext = sandbox.AudioContext;
sandbox.OfflineAudioContext = sandbox.AudioContext;
sandbox.indexedDB = { open: () => { throw new Error('indexedDB disabled'); } };
sandbox.chrome = { runtime: {}, loadTimes: () => ({}), csi: () => ({}) };
sandbox.name = ''; sandbox.closed = false; sandbox.isSecureContext = true; sandbox.origin = 'https://example.com';
sandbox.visualViewport = { width: 1920, height: 969, scale: 1, addEventListener() {} };
sandbox.getSelection = () => ({ toString: () => '', rangeCount: 0 });
sandbox.scrollTo = () => {}; sandbox.scrollBy = () => {}; sandbox.focus = () => {}; sandbox.blur = () => {};
sandbox.print = () => {}; sandbox.open = () => null; sandbox.close = () => {}; sandbox.stop = () => {};
sandbox.postMessage = () => {};
sandbox.escape = escape; sandbox.unescape = unescape;

// ---------- VM decompiler (lifter + codegen + deobfuscator + cleanup) ----------
// VM bytecode lifter: stack-VM instructions -> structured AST.
// Port of the reference Python lifter (see METHOD.md "Layer 2 JS decode").
const Lit = v => ({ t: 'lit', v });
const UNDEF_NODE = () => ({ t: 'undef' });
const Var = n => ({ t: 'var', name: n });
const Bin = (op, a, b) => ({ t: 'bin', op, a, b });
const Un = (op, a) => ({ t: 'un', op, a });
const BINOPS = { 43: '+', 19: '-', 91: '*', 11: '/', 56: '%', 74: '**', 52: '<', 117: '>', 6: '<=', 40: '>=', 4: '==', 23: '!=', 100: '===', 22: '!==', 12: '&', 80: '|', 72: '^', 90: '<<', 18: '>>', 26: '>>>', 115: 'in', 118: 'instanceof' };
const UNOPS = { 39: '!', 62: '~', 102: '-', 50: '+', 42: 'typeof' };
const COMPOUND_ELEM_OPS = { 49: '+', 94: '-', 38: '*', 77: '/', 101: '%', 111: '**', 82: '<<', 99: '>>', 15: '>>>', 25: '&', 65: '|', 44: '^' };
const COMPOUND_PROP_OPS = { 113: '+', 105: '-', 97: '*', 47: '/', 81: '%', 93: '**', 71: '<<', 96: '>>', 103: '>>>', 85: '&', 28: '|', 108: '^' };

function hasSideEffect(e) {
  if (!e || typeof e !== 'object') return false;
  if (Array.isArray(e)) return e.some(hasSideEffect);
  if (e.t === 'func') return false;
  if (['call', 'method', 'new', 'assignvar', 'assignelem', 'postincvar', 'postincelem', 'await', 'preincvar', 'preincelem', 'compound'].includes(e.t)) return true;
  return Object.values(e).some(v => (v && typeof v === 'object') ? hasSideEffect(v) : false);
}

class FnInfo {
  constructor(data, label) {
    this.data = data; this.label = label;
    this.consts = data.consts;
    this.instrs = data.instrs.filter(i => i.op !== 106);
    const realPcs = this.instrs.map(i => i.pc);
    this.realPcs = realPcs;
    this.pc2idx = new Map();
    // linear two-pointer (was findIndex per instr: O(n^2) on the
    // ~18k-instruction main of the second sample)
    let j = 0;
    for (const i of data.instrs) {
      while (j < realPcs.length && realPcs[j] < i.pc) j++;
      this.pc2idx.set(i.pc, j);
    }
    this.n = this.instrs.length;
    this.succ = [];
    for (let idx = 0; idx < this.n; idx++) {
      const ins = this.instrs[idx], op = ins.op;
      if (op === 112) this.succ[idx] = [this.target(ins)];
      else if ([0, 16, 21, 70, 109, 61].includes(op)) this.succ[idx] = [idx + 1, this.target(ins)];
      else if ([114, 59, 45].includes(op)) this.succ[idx] = [this.n];
      else this.succ[idx] = [idx + 1];
    }
    this.succ[this.n] = [];
    this.pred = Array.from({ length: this.n + 1 }, () => []);
    for (let u = 0; u <= this.n; u++) for (const v of this.succ[u]) this.pred[v].push(u);
    this.reachable = this._reach(0);
    this.idom = this._dominators(false);
    this.ipdom = this._dominators(true);
    this.loops = new Map();
    for (let u = 0; u < this.n; u++) {
      for (const v of this.succ[u]) {
        if (v <= u && v < this.n && this._dominates(v, u)) {
          const body = this._naturalLoop(v, u);
          if (!this.loops.has(v)) this.loops.set(v, { sources: [], body: new Set(), exits: new Set() });
          const L = this.loops.get(v);
          L.sources.push(u);
          for (const x of body) L.body.add(x);
        }
      }
    }
    for (const L of this.loops.values()) {
      for (const u of L.body) for (const v of this.succ[u]) if (!L.body.has(v)) L.exits.add(v);
    }
    this.visited = new Set();
    this.warnings = [];
  }
  target(ins) {
    const t = ins.operand;
    if (this.pc2idx.has(t)) return this.pc2idx.get(t);
    let lo = 0, hi = this.realPcs.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.realPcs[mid] < t) lo = mid + 1; else hi = mid; }
    return lo;
  }
  _reach(start) {
    const seen = new Set(), stack = [start];
    while (stack.length) {
      const u = stack.pop();
      if (seen.has(u) || u > this.n) continue;
      seen.add(u);
      for (const v of this.succ[u]) stack.push(v);
    }
    return seen;
  }
  _dominators(reverse) {
    const N = this.n + 1;
    let start, succ, pred;
    if (!reverse) { start = 0; succ = this.succ; pred = this.pred; }
    else { start = this.n; pred = this.succ; succ = this.pred; }
    const order = [], seen = new Set();
    // iterative postorder DFS: recursive version overflowed the stack
    // on large mains (second sample main ~18k instructions, mostly a
    // straight-line chain) — this was the jsDecode stack overflow.
    const stack = [[start, 0]];
    seen.add(start);
    while (stack.length) {
      const frame = stack[stack.length - 1];
      const [u, ci] = frame;
      if (ci < succ[u].length) {
        frame[1]++;
        const v = succ[u][ci];
        if (!seen.has(v)) { seen.add(v); stack.push([v, 0]); }
      } else { order.push(u); stack.pop(); }
    }
    const rpo = order.slice().reverse();
    const rpoIndex = new Map(rpo.map((u, i) => [u, i]));
    const idom = new Map([[start, start]]);
    const intersect = (a, b) => {
      while (a !== b) {
        while (rpoIndex.get(a) > rpoIndex.get(b)) a = idom.get(a);
        while (rpoIndex.get(b) > rpoIndex.get(a)) b = idom.get(b);
      }
      return a;
    };
    let changed = true;
    while (changed) {
      changed = false;
      for (const u of rpo) {
        if (u === start) continue;
        const ps = pred[u].filter(p => idom.has(p));
        if (!ps.length) continue;
        let nw = ps[0];
        for (const p of ps.slice(1)) nw = intersect(p, nw);
        if (idom.get(u) !== nw) { idom.set(u, nw); changed = true; }
      }
    }
    return idom;
  }
  _dominates(a, b) {
    let x = b;
    while (true) {
      if (x === a) return true;
      if (!this.idom.has(x) || this.idom.get(x) === x) return false;
      x = this.idom.get(x);
    }
  }
  _naturalLoop(head, src) {
    const body = new Set([head]), stack = [src];
    while (stack.length) {
      const u = stack.pop();
      if (body.has(u)) continue;
      body.add(u);
      for (const p of this.pred[u]) if (p < this.n && !body.has(p)) stack.push(p);
    }
    return body;
  }
}

class Ctx {
  constructor(loops = []) { this.loops = loops; }
  pushLoop(head, exits) { return new Ctx([...this.loops, [head, new Set(exits)]]); }
  get continueTarget() { return this.loops.length ? this.loops[this.loops.length - 1][0] : null; }
  get breakTargets() { return this.loops.length ? this.loops[this.loops.length - 1][1] : new Set(); }
}

class Lifter {
  constructor(fn) { this.fn = fn; this.emitted = new Set(); }
  mark(e) {
    if (e && typeof e === 'object') {
      this.emitted.add(e);
      for (const v of Object.values(e)) this.mark(v);
    }
  }
  constOf(ins) { return this.fn.consts[ins.operand]; }
  execRegion(start, stop, stackIn, ctx, depth = 0, allowStart = false) {
    const fn = this.fn;
    let stmts = [], stack = stackIn.slice(), idx = start, first = true;
    const pop = () => stack.length ? stack.pop() : UNDEF_NODE();
    while (true) {
      if ((stop.has(idx) && !(first && allowStart)) || idx >= fn.n) return [stmts, stack, idx, 'stop'];
      first = false;
      if (fn.loops.has(idx) && (!ctx.loops.length || ctx.loops[ctx.loops.length - 1][0] !== idx)) {
        const [s, st2, idx2, how] = this.execLoop(idx, stop, stack, ctx, depth);
        stmts = stmts.concat(s); stack = st2; idx = idx2;
        if (how !== 'fallthrough') return [stmts, stack, idx, how];
        continue;
      }
      const ins = fn.instrs[idx], op = ins.op;
      fn.visited.add(idx);
      const nxt = idx + 1;
      if (op === 20) stack.push(UNDEF_NODE());
      else if (op === 30) stack.push(Lit(true));
      else if (op === 58) stack.push(Lit(false));
      else if (op === 63) stack.push(Lit(null));
      else if (op === 5) stack.push({ t: 'this' });
      else if (op === 88) stack.push(Lit(this.constOf(ins)));
      else if (op === 53) stack.push(Lit(parseInt(this.constOf(ins), 10)));
      else if (op === 33) stack.push({ t: 'bigint', v: this.constOf(ins) });
      else if (op === 41) stack.push(Var(this.constOf(ins)));
      else if (op === 46) { /* declare hoisted */ }
      else if (op === 51) stack.push({ t: 'funcref', fi: ins.operand });
      else if (op === 57) {
        const oc = this.tryOptchain(idx, stop, stack, ctx, depth);
        if (oc !== null) {
          const [s, st2, idx2, how] = oc;
          stmts = stmts.concat(s); stack = st2; idx = idx2;
          if (how !== 'fallthrough') return [stmts, stack, idx, how];
          continue;
        }
        stack.push(stack.length ? stack[stack.length - 1] : UNDEF_NODE());
      }
      else if (op === 116) { const b = pop(), a = pop(); stack.push(b); stack.push(a); }
      else if (op === 98) {
        const e = pop();
        if (stack.some(x => x === e)) { /* dup alias */ }
        else if (hasSideEffect(e) && !this.emitted.has(e)) { stmts.push({ t: 'expr', e }); this.mark(e); }
      }
      else if (op === 3) { const v = pop(); stack.push({ t: 'assignvar', name: this.constOf(ins), v }); }
      else if (op === 60 || op === 92) stack.push({ t: 'postincvar', name: this.constOf(ins), delta: op === 60 ? 1 : -1 });
      else if (op === 73 || op === 83) stack.push({ t: 'preincvar', name: this.constOf(ins), delta: op === 73 ? 1 : -1 });
      else if (op === 69) { const o = pop(); stack.push({ t: 'getprop', o, name: this.constOf(ins) }); }
      else if (op === 55) { const v = pop(), o = pop(); stack.push({ t: 'assignelem', o, k: Lit(this.constOf(ins)), v }); }
      else if (op === 110) { const k = pop(), o = pop(); stack.push({ t: 'getelem', o, k }); }
      else if (op === 66) { const v = pop(), k = pop(), o = pop(); stack.push({ t: 'assignelem', o, k, v }); }
      else if (op === 2 || op === 8) { const k = pop(), o = pop(); stack.push({ t: 'postincelem', o, k, delta: op === 2 ? 1 : -1 }); }
      else if (op === 104 || op === 76) { const k = pop(), o = pop(); stack.push({ t: 'preincelem', o, k, delta: op === 104 ? 1 : -1 }); }
      else if (op === 54 || op === 75) { const o = pop(); stack.push({ t: 'postincelem', o, k: Lit(this.constOf(ins)), delta: op === 54 ? 1 : -1 }); }
      else if (op === 67 || op === 36) { const o = pop(); stack.push({ t: 'preincelem', o, k: Lit(this.constOf(ins)), delta: op === 67 ? 1 : -1 }); }
      else if (op in COMPOUND_ELEM_OPS) {
        const v = pop(), k = pop(), o = pop();
        stack.push({ t: 'compound', op: COMPOUND_ELEM_OPS[op] + '=', target: { t: 'getelem', o, k }, v });
      }
      else if (op in COMPOUND_PROP_OPS) {
        const v = pop(), o = pop();
        stack.push({ t: 'compound', op: COMPOUND_PROP_OPS[op] + '=', target: { t: 'getprop', o, name: this.constOf(ins) }, v });
      }
      else if (op === 1) { const k = pop(), o = pop(); stack.push(Un('delete', { t: 'getelem', o, k })); }
      else if (op === 34) stack.push(Un('delete', Var(this.constOf(ins))));
      else if (op === 29) stack.push(Un('typeof', Var(this.constOf(ins))));
      else if (op === 24) stack.push(Var('globalThis'));
      else if (op === 7) stack.push(stack.length >= 2 ? stack[stack.length - 2] : UNDEF_NODE());
      else if (op === 64) stack.push({ t: 'spread', v: pop() });
      else if (op === 68 || op === 87) { /* operand NOP */ }
      else if (op === 79) stack.push({ t: 'regex', pat: this.constOf(ins), flags: fn.consts[ins.operand2] });
      else if (op === 27) {
        // template literal: const is JSON parts, null = interpolation
        let parts = [];
        try { parts = JSON.parse(this.constOf(ins)); } catch (_) { parts = []; }
        const n = parts.filter(p => p === null).length;
        const vals = n ? stack.slice(stack.length - n) : [];
        stack.length -= n;
        let vi = 0, expr = null;
        for (const p of parts) {
          const piece = p === null
            ? { t: 'call', f: Var('String'), args: [vals[vi++]] }
            : Lit(p);
          expr = expr === null ? piece : Bin('+', expr, piece);
        }
        stack.push(expr === null ? Lit('') : expr);
      }
      else if (op === 86) {
        const cnt = ins.operand;
        const items = cnt ? stack.slice(stack.length - cnt) : [];
        stack.length -= cnt;
        stack.push({ t: 'array', items });
      }
      else if (op === 9) {
        const cnt = ins.operand;
        const raw = cnt ? stack.slice(stack.length - cnt * 2) : [];
        stack.length -= cnt * 2;
        const pairs = [];
        for (let i = 0; i < raw.length; i += 2) pairs.push([raw[i], raw[i + 1]]);
        stack.push({ t: 'object', pairs });
      }
      else if (op === 10 || op === 89) {
        const cnt = ins.operand;
        const args = cnt ? stack.slice(stack.length - cnt) : [];
        stack.length -= cnt;
        const f = pop();
        stack.push({ t: 'call', f, args });
      }
      else if (op === 31 || op === 78) {
        const cnt = ins.operand;
        const args = cnt ? stack.slice(stack.length - cnt) : [];
        stack.length -= cnt;
        const prop = pop(), o = pop();
        stack.push({ t: 'method', o, prop, args });
      }
      else if (op === 95 || op === 17) {
        const cnt = ins.operand;
        const args = cnt ? stack.slice(stack.length - cnt) : [];
        stack.length -= cnt;
        const f = pop();
        stack.push({ t: 'new', f, args });
      }
      else if (op in BINOPS) { const b = pop(), a = pop(); stack.push(Bin(BINOPS[op], a, b)); }
      else if (op in UNOPS) { const a = pop(); stack.push(Un(UNOPS[op], a)); }
      else if (op === 84) { pop(); stack.push(Un('void', Lit(0))); }
      else if (op === 107) { const v = pop(); stack.push({ t: 'await', v }); }
      else if (op === 114) {
        const v = stack.length ? pop() : null;
        if (v !== null) this.mark(v);
        stmts.push({ t: 'return', v });
        return [stmts, stack, nxt, 'return'];
      }
      else if (op === 59 || op === 48) {
        const v = pop(); this.mark(v);
        stmts.push({ t: 'throw', v });
        return [stmts, stack, nxt, 'throw'];
      }
      else if (op === 45) return [stmts, stack, nxt, 'halt'];
      else if (op === 35) return [stmts, stack, idx, 'poptry'];
      else if (op === 112) {
        const T = fn.target(ins);
        if (ctx.loops.length && T === ctx.continueTarget) { stmts.push({ t: 'continue' }); return [stmts, stack, T, 'continue']; }
        if (ctx.loops.length && ctx.breakTargets.has(T)) { stmts.push({ t: 'break' }); return [stmts, stack, T, 'break']; }
        if (stop.has(T) || T >= fn.n) return [stmts, stack, T, 'jump'];
        const [s, st2, end, how] = this.execRegion(T, stop, stack, ctx, depth + 1);
        return [stmts.concat(s), st2, end, how];
      }
      else if (op === 0 || op === 16 || op === 70) {
        const T = fn.target(ins);
        const lhs = stack.length ? stack[stack.length - 1] : UNDEF_NODE();
        const base = stack.slice(0, -1);
        const stop2 = new Set(stop); stop2.add(T);
        const [s, rstack, end, how] = this.execRegion(nxt, stop2, base, ctx, depth + 1);
        stmts = stmts.concat(s);
        if (rstack.length !== base.length + 1) {
          fn.warnings.push(`${fn.label} pc${ins.pc} shortcircuit stack ${base.length}->${rstack.length} how=${how} end=${end}`);
          const rhs = rstack.length ? rstack[rstack.length - 1] : UNDEF_NODE();
          stack = base.concat([rhs]);
        } else {
          const rhs = rstack[rstack.length - 1];
          const oper = { 0: '&&', 16: '||', 70: '??' }[op];
          stack = base.concat([{ t: 'logical', op: oper, a: lhs, b: rhs }]);
        }
        idx = T; continue;
      }
      else if (op === 21 || op === 109) {
        const sw = this.trySwitch(idx, stop, stack, ctx, depth);
        if (sw !== null) {
          const [s, st2, idx2, how] = sw;
          stmts = stmts.concat(s); stack = st2; idx = idx2;
          if (how !== 'fallthrough') return [stmts, stack, idx, how];
          continue;
        }
        let cond = pop();
        const T = fn.target(ins);
        if (op === 21) cond = Un('!', cond);
        return this.execConditional(idx, ins, cond, T, stop, stack, ctx, depth, stmts);
      }
      else if (op === 61) {
        return this.execTry(idx, ins, stop, stack, ctx, depth, stmts);
      }
      else {
        fn.warnings.push(`${fn.label} pc${ins.pc} unhandled op ${op}`);
        return [stmts, stack, idx, 'error'];
      }
      idx = nxt;
    }
  }
  tryOptchain(idx, stop, stack, ctx, depth) {
    const fn = this.fn;
    if (!stack.length) return null;
    let j = idx + 1; const junk = [];
    while (j < fn.n && [20, 30, 58, 63, 53, 88, 98, 57].includes(fn.instrs[j].op) && junk.length < 10) { junk.push(j); j++; }
    if (j >= fn.n || fn.instrs[j].op !== 70) return null;
    let d = 0;
    for (const k of junk) { d += fn.instrs[k].op === 98 ? -1 : 1; if (d < 0) return null; }
    if (d !== 0) return null;
    const Lc = fn.target(fn.instrs[j]);
    let k = j + 1; const nullInstrs = []; let Le = null, hasUndef = false;
    while (k < fn.n && nullInstrs.length < 20) {
      const o = fn.instrs[k].op;
      if (o === 112) { Le = fn.target(fn.instrs[k]); nullInstrs.push(k); break; }
      if (o === 20) hasUndef = true;
      if (![20, 30, 58, 63, 53, 88, 98, 57, 116].includes(o)) return null;
      nullInstrs.push(k); k++;
    }
    if (Le === null || !hasUndef) return null;
    const base = stack[stack.length - 1];
    for (const x of [idx, ...junk, j, ...nullInstrs]) fn.visited.add(x);
    const stop2 = new Set(stop); stop2.add(Le);
    const [s, rstack] = this.execRegion(Lc, stop2, stack.concat([base]), ctx, depth + 1);
    if (!rstack.length) {
      fn.warnings.push(`${fn.label} pc${fn.instrs[idx].pc} optchain empty result`);
      return [s, stack.slice(0, -1).concat([UNDEF_NODE()]), Le, 'fallthrough'];
    }
    const result = rstack[rstack.length - 1];
    let node = result;
    while (node && typeof node === 'object' && ['getelem', 'getprop', 'method'].includes(node.t)) {
      if (node.o === base) { node.optional = true; break; }
      node = node.o;
    }
    return [s, stack.slice(0, -1).concat([result]), Le, 'fallthrough'];
  }
  execConditional(idx, ins, cond, T, stop, stack, ctx, depth, stmts) {
    const fn = this.fn, F = idx + 1;
    this.mark(cond);
    if (ctx.loops.length && T === ctx.continueTarget) {
      stmts.push({ t: 'if', cond: Un('!', cond), then: [{ t: 'continue' }], else: [] });
      const [s, st2, end, how] = this.execRegion(F, stop, stack, ctx, depth + 1);
      return [stmts.concat(s), st2, end, how];
    }
    if (ctx.loops.length && ctx.breakTargets.has(T)) {
      stmts.push({ t: 'if', cond: Un('!', cond), then: [{ t: 'break' }], else: [] });
      const [s, st2, end, how] = this.execRegion(F, stop, stack, ctx, depth + 1);
      return [stmts.concat(s), st2, end, how];
    }
    if (ctx.loops.length && F === ctx.continueTarget) {
      stmts.push({ t: 'if', cond, then: [{ t: 'continue' }], else: [] });
      const [s, st2, end, how] = this.execRegion(T, stop, stack, ctx, depth + 1);
      return [stmts.concat(s), st2, end, how];
    }
    const M = fn.ipdom.has(idx) ? fn.ipdom.get(idx) : fn.n;
    const base = stack.slice();
    if (M === T) {
      const stop2 = new Set(stop); stop2.add(T);
      const [thenS, tstack, tend, thow] = this.execRegion(F, stop2, base, ctx, depth + 1);
      if (tstack.length === base.length + 1 && tend === T)
        fn.warnings.push(`${fn.label} pc${ins.pc} M==T but stack+1`);
      stmts.push({ t: 'if', cond, then: thenS, else: [] });
      if (thow === 'poptry') return [stmts, base, tend, 'poptry'];
      if (tend === T || stop.has(T) || T >= fn.n) {
        if (stop.has(T) || T >= fn.n) return [stmts, base, T, tend === T ? 'jump' : thow];
        const [s, st2, end, how] = this.execRegion(T, stop, base, ctx, depth + 1);
        return [stmts.concat(s), st2, end, how];
      }
      const [s, st2, end, how] = this.execRegion(T, stop, base, ctx, depth + 1);
      return [stmts.concat(s), st2, end, how];
    }
    const stopM = new Set(stop); stopM.add(M);
    const [thenS, tstack, tend, thow] = this.execRegion(F, stopM, base, ctx, depth + 1);
    const [elseS, estack, eend, ehow] = this.execRegion(T, stopM, base, ctx, depth + 1);
    const thenFall = tend === M && (thow === 'stop' || thow === 'jump');
    const elseFall = eend === M && (ehow === 'stop' || ehow === 'jump');
    if (thenFall && elseFall && tstack.length === base.length + 1 && estack.length === base.length + 1 && !thenS.length && !elseS.length) {
      const st2 = base.concat([{ t: 'cond', cond, a: tstack[tstack.length - 1], b: estack[estack.length - 1] }]);
      if (stop.has(M) || M >= fn.n) return [stmts, st2, M, 'stop'];
      const [s, st3, end, how] = this.execRegion(M, stop, st2, ctx, depth + 1);
      return [stmts.concat(s), st3, end, how];
    }
    if (thenFall && elseFall && tstack.length === base.length + 1 && estack.length === base.length + 1) {
      const tmp = { t: 'tempvar' };
      const then2 = thenS.concat([{ t: 'expr', e: { t: 'assigntemp', v: tstack[tstack.length - 1] } }]);
      const else2 = elseS.concat([{ t: 'expr', e: { t: 'assigntemp', v: estack[estack.length - 1] } }]);
      stmts.push({ t: 'if', cond, then: then2, else: else2 });
      const st2 = base.concat([tmp]);
      if (stop.has(M) || M >= fn.n) return [stmts, st2, M, 'stop'];
      const [s, st3, end, how] = this.execRegion(M, stop, st2, ctx, depth + 1);
      return [stmts.concat(s), st3, end, how];
    }
    if (tstack.length !== base.length || estack.length !== base.length)
      fn.warnings.push(`${fn.label} pc${ins.pc} if stack base=${base.length} then=${tstack.length}(${thow},${tend}) else=${estack.length}(${ehow},${eend}) M=${M}`);
    stmts.push({ t: 'if', cond, then: thenS, else: elseS });
    if (thenFall || elseFall) {
      if (stop.has(M) || M >= fn.n) return [stmts, base, M, 'stop'];
      const [s, st2, end, how] = this.execRegion(M, stop, base, ctx, depth + 1);
      return [stmts.concat(s), st2, end, how];
    }
    if (thow === 'poptry') return [stmts, base, tend, 'poptry'];
    if (ehow === 'poptry') return [stmts, base, eend, 'poptry'];
    return [stmts, base, M, thow];
  }
  trySwitch(idx, stop, stack, ctx, depth) {
    const fn = this.fn;
    if (!stack.length) return null;
    const cond = stack[stack.length - 1];
    if (!(cond && cond.t === 'bin' && cond.op === '===' && stack.length >= 2)) return null;
    const switchVal = stack[stack.length - 2];
    if (cond.a !== switchVal && JSON.stringify(cond.a) !== JSON.stringify(switchVal)) return null;
    if (cond.b.t !== 'lit') return null;
    const cases = [[idx, fn.target(fn.instrs[idx]), cond.b.v]];
    const scanned = [idx];
    let cur = idx;
    const skipJunk = pos => {
      const skipped = [];
      while (pos < fn.n) {
        const o = fn.instrs[pos].op;
        if ([20, 30, 58, 63, 53, 88, 57].includes(o) && pos + 1 < fn.n && fn.instrs[pos + 1].op === 98) {
          skipped.push(pos, pos + 1); pos += 2; continue;
        }
        break;
      }
      return [pos, skipped];
    };
    while (true) {
      let [pos, sk] = skipJunk(cur + 1); scanned.push(...sk);
      if (pos >= fn.n || fn.instrs[pos].op !== 57) break;
      scanned.push(pos); pos++;
      [pos, sk] = skipJunk(pos); scanned.push(...sk);
      if (pos >= fn.n || ![88, 53].includes(fn.instrs[pos].op)) break;
      const pushIns = fn.instrs[pos]; scanned.push(pos); pos++;
      [pos, sk] = skipJunk(pos); scanned.push(...sk);
      if (pos >= fn.n || fn.instrs[pos].op !== 100) break;
      scanned.push(pos); pos++;
      [pos, sk] = skipJunk(pos); scanned.push(...sk);
      if (pos >= fn.n || fn.instrs[pos].op !== 21) break;
      scanned.push(pos);
      const v = this.constOf(pushIns);
      cases.push([pos, fn.target(fn.instrs[pos]), pushIns.op === 53 ? parseInt(v, 10) : v]);
      cur = pos;
    }
    if (cases.length < 2) return null;
    const defaultStart = cases[cases.length - 1][0] + 1;
    for (const k of scanned) fn.visited.add(k);
    const base = stack.slice(0, -2);
    const M = fn.ipdom.has(idx) ? fn.ipdom.get(idx) : fn.n;
    const stopM = new Set(stop); stopM.add(M);
    const caseNodes = [];
    for (const [cidx, ctarget, val] of cases) {
      const [bodyS, , bend, bhow] = this.execRegion(ctarget, stopM, base, ctx, depth + 1, true);
      caseNodes.push({ val, body: bodyS, end: bend, how: bhow });
    }
    const [defS, , dend] = this.execRegion(defaultStart, stopM, base.concat([switchVal]), ctx, depth + 1, true);
    this.mark(switchVal);
    const sw = { t: 'switch', disc: switchVal, cases: caseNodes, default: defS };
    const ends = caseNodes.map(c => c.end).concat([dend]);
    if (stop.has(M) || M >= fn.n) return [[sw], base, M, 'stop'];
    if (ends.some(e => e === M)) {
      const [s, st2, end, how] = this.execRegion(M, stop, base, ctx, depth + 1);
      return [[sw].concat(s), st2, end, how];
    }
    return [[sw], base, M, 'jump'];
  }
  execTry(idx, ins, stop, stack, ctx, depth, stmts) {
    const fn = this.fn; fn.visited.add(idx);
    const C = fn.target(ins), F = idx + 1;
    const M = fn.ipdom.has(idx) ? fn.ipdom.get(idx) : fn.n;
    const stopM = new Set(stop); stopM.add(M);
    const [bodyS, , bend, bhow] = this.execRegion(F, stopM, stack, ctx, depth + 1);
    let afterTry = null;
    if (bhow === 'poptry') {
      fn.visited.add(bend);
      afterTry = bend + 1;
      while (afterTry < fn.n && [20, 30, 58, 63, 53, 88, 98, 57].includes(fn.instrs[afterTry].op)) {
        fn.visited.add(afterTry); afterTry++;
      }
      if (afterTry < fn.n && fn.instrs[afterTry].op === 112) {
        fn.visited.add(afterTry); afterTry = fn.target(fn.instrs[afterTry]);
      }
    }
    const err = { t: 'var', name: '__error' };
    const [catchS] = this.execRegion(C, stopM, stack.concat([err]), ctx, depth + 1);
    stmts.push({ t: 'try', body: bodyS, catch: catchS });
    const cont = afterTry !== null ? afterTry : M;
    if (stop.has(cont) || cont >= fn.n) return [stmts, stack, cont, 'stop'];
    const [s, st2, end, how] = this.execRegion(cont, stop, stack, ctx, depth + 1);
    return [stmts.concat(s), st2, end, how];
  }
  execLoop(head, stop, stack, ctx, depth) {
    const fn = this.fn, L = fn.loops.get(head);
    const exits = L.exits;
    const isReturnBlock = e => {
      let k = e;
      while (k < fn.n && [20, 30, 58, 63, 53, 88, 98, 57, 46].includes(fn.instrs[k].op)) k++;
      return k < fn.n && [114, 59].includes(fn.instrs[k].op);
    };
    const candidates = new Set([...exits].filter(e => e < fn.n && !isReturnBlock(e)));
    let cont = null;
    for (const c of [...candidates].sort((a, b) => a - b)) {
      if ([...candidates].every(e => fn._reach(e).has(c))) { cont = c; break; }
    }
    if (cont === null) {
      cont = candidates.size ? Math.min(...candidates) : fn.n;
      fn.warnings.push(`${fn.label} loop@${fn.instrs[head].pc} exits=${[...exits].sort((a,b)=>a-b).map(e => e < fn.n ? fn.instrs[e].pc : 'exit')} cont=${cont < fn.n ? fn.instrs[cont].pc : 'exit'}`);
    }
    const innerCtx = ctx.pushLoop(head, candidates);
    const bodyStop = new Set(stop); bodyStop.add(head);
    for (const c of candidates) bodyStop.add(c);
    const [bodyS] = this.execRegion(head, bodyStop, stack, innerCtx, depth + 1, true);
    const loop = { t: 'while', cond: Lit(true), body: bodyS };
    if (stop.has(cont) || cont >= fn.n) return [[loop], stack, cont, 'stop'];
    const [s, st2, end, how] = this.execRegion(cont, stop, stack, ctx, depth + 1);
    return [[loop].concat(s), st2, end, how];
  }
}

const LIFT_CACHE = new WeakMap(); // data -> lifted result (oracle iterations rebuild)
function liftFunction(data, label) {
  const hit = LIFT_CACHE.get(data);
  if (hit) return { stmts: structuredClone(hit.stmts), warnings: hit.warnings.slice(),
    unvisited: hit.unvisited, declared: hit.declared.slice() };
  const fn = new FnInfo(data, label);
  const lifter = new Lifter(fn);
  const [stmts] = lifter.execRegion(0, new Set([fn.n]), [], new Ctx());
  const unvisited = [...fn.reachable].filter(i => !fn.visited.has(i) && i !== fn.n).sort((a, b) => a - b);
  const result = {
    stmts, warnings: fn.warnings,
    unvisited: unvisited.map(i => [i, fn.instrs[i].pc, fn.instrs[i].op]),
    declared: [...new Set(fn.instrs.filter(i => i.op === 46).map(i => fn.consts[i.operand]))].sort(),
  };
  LIFT_CACHE.set(data, { stmts: structuredClone(stmts), warnings: result.warnings.slice(),
    unvisited: result.unvisited, declared: result.declared.slice() });
  return result;
}
// AST -> readable JS code generation. Port of reference Python codegen.
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const PREC = { '**': 14, '*': 13, '/': 13, '%': 13, '+': 12, '-': 12, '<<': 11, '>>': 11, '>>>': 11, '<': 10, '>': 10, '<=': 10, '>=': 10, 'in': 10, 'instanceof': 10, '==': 9, '!=': 9, '===': 9, '!==': 9, '&': 8, '^': 7, '|': 6 };
function jsStr(s) { return JSON.stringify(String(s)).replace(/<\//g, '<\\/'); }
function buildProgram(P, liftFunction) {
  const fnNodes = {};
  function getFn(fi) {
    if (!(fi in fnNodes)) {
      const data = P.functions[fi];
      const r = liftFunction(data, 'fn' + fi);
      const node = {
        t: 'func', fi, params: data.params.slice(), arrow: !!data.isArrow,
        async: !!data.isAsync, body: r.stmts, declared: r.declared,
        warnings: r.warnings, unvisited: r.unvisited,
      };
      fnNodes[fi] = node;
      node.body = inline(node.body);
    }
    return fnNodes[fi];
  }
  function inline(x) {
    if (x && typeof x === 'object') {
      if (Array.isArray(x)) return x.map(inline);
      if (x.t === 'funcref') return getFn(x.fi);
      const out = {};
      for (const [k, v] of Object.entries(x)) out[k] = inline(v);
      return out;
    }
    return x;
  }
  const main = liftFunction(P.main, 'main');
  return {
    t: 'program', body: inline(main.stmts), declared: main.declared,
    warnings: main.warnings, unvisited: main.unvisited, fnNodes,
  };
}
class Gen {
  expr(e, prec = 0, indent = 0) {
    const t = e.t;
    if (t === 'lit') {
      const v = e.v;
      if (v === true) return 'true';
      if (v === false) return 'false';
      if (v === null) return 'null';
      if (typeof v === 'string') return jsStr(v);
      return String(v);
    }
    if (t === 'undef') return 'undefined';
    if (t === 'bigint') return e.v + 'n';
    if (t === 'var') return e.name;
    if (t === 'this') return 'this';
    if (t === 'tempvar') return '__tmp';
    if (t === 'assigntemp') return '__tmp = ' + this.expr(e.v, 2, indent);
    if (t === 'array') return '[' + e.items.map(x => this.expr(x, 2, indent)).join(', ') + ']';
    if (t === 'object') {
      if (!e.pairs.length) return '{}';
      const parts = [];
      for (const [k, v] of e.pairs) {
        if (k.t === 'lit' && k.v === '__OBJ_SPREAD_SENTINEL__') { parts.push('...' + this.expr(v, 2, indent)); continue; }
        let ks;
        if (k.t === 'lit' && typeof k.v === 'string' && IDENT.test(k.v)) ks = k.v;
        else if (k.t === 'lit') ks = typeof k.v === 'string' ? jsStr(k.v) : String(k.v);
        else ks = '[' + this.expr(k, 2, indent) + ']';
        if (k.t === 'lit' && v.t === 'var' && v.name === k.v && IDENT.test(String(k.v))) parts.push(ks);
        else parts.push(ks + ': ' + this.expr(v, 2, indent));
      }
      const joined = parts.join(', ');
      if (joined.length > 100) {
        const inner = parts.map(x => '  '.repeat(indent + 1) + x).join(',\n');
        return '{\n' + inner + '\n' + '  '.repeat(indent) + '}';
      }
      return '{' + joined + '}';
    }
    if (t === 'func') {
      const txt = this.funcExpr(e, indent);
      if (e.arrow && prec < 18) return txt;
      return (prec === 0 || prec >= 18) ? '(' + txt + ')' : txt;
    }
    if (t === 'call') return this.expr(e.f, 18, indent) + '(' + e.args.map(a => this.expr(a, 2, indent)).join(', ') + ')';
    if (t === 'method') {
      const o = this.expr(e.o, 18, indent), prop = e.prop;
      let callee;
      if (prop.t === 'lit' && typeof prop.v === 'string' && IDENT.test(prop.v)) callee = o + (e.optional ? '?.' : '.') + prop.v;
      else callee = o + (e.optional ? '?.' : '') + '[' + this.expr(prop, 2, indent) + ']';
      return callee + '(' + e.args.map(a => this.expr(a, 2, indent)).join(', ') + ')';
    }
    if (t === 'new') return 'new ' + this.expr(e.f, 18, indent) + '(' + e.args.map(a => this.expr(a, 2, indent)).join(', ') + ')';
    if (t === 'getprop') {
      const o = this.expr(e.o, 18, indent);
      if (IDENT.test(e.name)) return e.optional ? o + '?.' + e.name : o + '.' + e.name;
      return e.optional ? o + '?.[' + jsStr(e.name) + ']' : o + '[' + jsStr(e.name) + ']';
    }
    if (t === 'getelem') {
      const o = this.expr(e.o, 18, indent), k = e.k;
      if (k.t === 'lit' && typeof k.v === 'string' && IDENT.test(k.v))
        return e.optional ? o + '?.' + k.v : o + '.' + k.v;
      return e.optional ? o + '?.[' + this.expr(k, 2, indent) + ']' : o + '[' + this.expr(k, 2, indent) + ']';
    }
    if (t === 'assignvar') {
      const s = e.name + ' = ' + this.expr(e.v, 2, indent);
      return prec > 2 ? '(' + s + ')' : s;
    }
    if (t === 'assignelem') {
      const lhs = this.expr({ t: 'getelem', o: e.o, k: e.k }, 18, indent);
      const s = lhs + ' = ' + this.expr(e.v, 2, indent);
      return prec > 2 ? '(' + s + ')' : s;
    }
    if (t === 'compound') {
      const lhs = this.expr(e.target, 18, indent);
      const s = lhs + ' ' + e.op + ' ' + this.expr(e.v, 2, indent);
      return prec > 2 ? '(' + s + ')' : s;
    }
    if (t === 'postincvar') return e.name + (e.delta > 0 ? '++' : '--');
    if (t === 'preincvar') return (e.delta > 0 ? '++' : '--') + e.name;
    if (t === 'postincelem') {
      const lhs = this.expr({ t: 'getelem', o: e.o, k: e.k }, 18, indent);
      return lhs + (e.delta > 0 ? '++' : '--');
    }
    if (t === 'preincelem') {
      const lhs = this.expr({ t: 'getelem', o: e.o, k: e.k }, 18, indent);
      return (e.delta > 0 ? '++' : '--') + lhs;
    }
    if (t === 'spread') return '...' + this.expr(e.v, 2, indent);
    if (t === 'regex') return '/' + String(e.pat).replace(/\//g, '\\/').replace(/\n/g, '\\n') + '/' + (e.flags || '');
    if (t === 'await') {
      const s = 'await ' + this.expr(e.v, 15, indent);
      return prec > 15 ? '(' + s + ')' : s;
    }
    if (t === 'logical') {
      const p = 5;
      const s = this.expr(e.a, p, indent) + ' ' + e.op + ' ' + this.expr(e.b, p + 1, indent);
      return prec > p ? '(' + s + ')' : s;
    }
    if (t === 'cond') {
      const s = this.expr(e.cond, 4, indent) + ' ? ' + this.expr(e.a, 2, indent) + ' : ' + this.expr(e.b, 2, indent);
      return prec > 3 ? '(' + s + ')' : s;
    }
    if (t === 'bin') {
      if (e.op === '+' && prec <= 13) {
        const parts = [];
        const flat = x => {
          if (x.t === 'bin' && x.op === '+') { flat(x.a); flat(x.b); }
          else parts.push(x);
        };
        flat(e);
        const lits = parts.filter(x => x.t === 'lit' && typeof x.v === 'string');
        if (lits.length && lits.some(x => x.v.includes('\n')) && lits.reduce((a, x) => a + x.v.length, 0) > 40) {
          let out = '`';
          for (const x of parts) {
            if (x.t === 'lit' && typeof x.v === 'string')
              out += x.v.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
            else out += '${' + this.expr(x, 2, indent) + '}';
          }
          return out + '`';
        }
      }
      const p = PREC[e.op];
      let s;
      if (e.op === '**') s = this.expr(e.a, p + 1, indent) + ' ** ' + this.expr(e.b, p, indent);
      else s = this.expr(e.a, p, indent) + ' ' + e.op + ' ' + this.expr(e.b, p + 1, indent);
      return prec > p ? '(' + s + ')' : s;
    }
    if (t === 'un') {
      const s = (e.op === 'typeof' || e.op === 'void' || e.op === 'delete')
        ? e.op + ' ' + this.expr(e.a, 15, indent)
        : e.op + this.expr(e.a, 15, indent);
      return prec > 15 ? '(' + s + ')' : s;
    }
    throw new Error('unknown expr ' + t);
  }
  funcExpr(e, indent = 0) {
    const params = e.params.join(', ');
    const asyncKw = e.async ? 'async ' : '';
    const declared = (e.declared || []).filter(d => !e.params.includes(d));
    const body = this.stmts(e.body, indent + 1, declared);
    const pad = '  '.repeat(indent);
    if (e.arrow) {
      if (e.body.length === 1 && e.body[0].t === 'return' && e.body[0].v !== null && !declared.length) {
        const rv = e.body[0].v;
        let txt = this.expr(rv, 2, indent);
        if (rv.t === 'object') txt = '(' + txt + ')';
        return asyncKw + '(' + params + ') => ' + txt;
      }
      return asyncKw + '(' + params + ') => {\n' + body + '\n' + pad + '}';
    }
    const name = e.name || '';
    return asyncKw + 'function ' + name + '(' + params + ') {\n' + body + '\n' + pad + '}';
  }
  stmts(stmts, indent, declared) {
    const pad = '  '.repeat(indent), lines = [];
    if (declared && declared.length) lines.push(pad + 'var ' + declared.join(', ') + ';');
    for (const s of stmts) lines.push(...this.stmt(s, indent));
    return lines.join('\n');
  }
  block(stmts, indent) {
    if (!stmts.length) return '{}';
    return '{\n' + this.stmts(stmts, indent + 1) + '\n' + '  '.repeat(indent) + '}';
  }
  stmt(s, indent) {
    const pad = '  '.repeat(indent), t = s.t;
    if (t === 'expr') {
      let txt = this.expr(s.e, 0, indent);
      if (s.e.t === 'func' || s.e.t === 'object') txt = '(' + txt + ')';
      return [pad + txt + ';'];
    }
    if (t === 'vardecl') {
      if (s.init !== null && s.init !== undefined) return [pad + 'var ' + s.name + ' = ' + this.expr(s.init, 2, indent) + ';'];
      return [pad + 'var ' + s.name + ';'];
    }
    if (t === 'return') {
      if (s.v === null || s.v.t === 'undef') return [pad + 'return;'];
      return [pad + 'return ' + this.expr(s.v, 0, indent) + ';'];
    }
    if (t === 'throw') return [pad + 'throw ' + this.expr(s.v, 0, indent) + ';'];
    if (t === 'break') return [pad + 'break;'];
    if (t === 'continue') return [pad + 'continue;'];
    if (t === 'if') {
      const lines = [pad + 'if (' + this.expr(s.cond, 0, indent) + ') ' + this.block(s.then, indent)];
      if (s.else && s.else.length) {
        if (s.else.length === 1 && s.else[0].t === 'if') {
          const sub = this.stmt(s.else[0], indent);
          lines[lines.length - 1] += ' else ' + sub[0].trim();
          lines.push(...sub.slice(1));
        } else {
          lines[lines.length - 1] += ' else ' + this.block(s.else, indent);
        }
      }
      return lines;
    }
    if (t === 'while') return [pad + 'while (' + this.expr(s.cond, 0, indent) + ') ' + this.block(s.body, indent)];
    if (t === 'dowhile') return [pad + 'do ' + this.block(s.body, indent) + ' while (' + this.expr(s.cond, 0, indent) + ');'];
    if (t === 'for') {
      let init = s.init ? this.expr(s.init, 0, indent) : '';
      if (s.init_decl) init = 'var ' + s.init_decl.name + ' = ' + this.expr(s.init_decl.init, 2, indent);
      const cond = s.cond ? this.expr(s.cond, 0, indent) : '';
      const upd = s.update ? this.expr(s.update, 0, indent) : '';
      return [pad + 'for (' + init + '; ' + cond + '; ' + upd + ') ' + this.block(s.body, indent)];
    }
    if (t === 'switch') {
      const lines = [pad + 'switch (' + this.expr(s.disc, 0, indent) + ') {'];
      for (const c of s.cases) {
        const vs = typeof c.val === 'string' ? jsStr(c.val) : String(c.val);
        lines.push(pad + '  case ' + vs + ':');
        for (const bs of c.body) lines.push(...this.stmt(bs, indent + 2));
        if (!c.body.length || !['break', 'continue', 'return', 'throw'].includes(c.body[c.body.length - 1].t))
          lines.push(pad + '    break;');
      }
      if (s.default && s.default.length) {
        lines.push(pad + '  default:');
        for (const bs of s.default) lines.push(...this.stmt(bs, indent + 2));
        if (!['break', 'continue', 'return', 'throw'].includes(s.default[s.default.length - 1].t))
          lines.push(pad + '    break;');
      }
      lines.push(pad + '}');
      return lines;
    }
    if (t === 'try') {
      let catchBody = s.catch.slice(), catchName = 'error';
      if (catchBody.length && catchBody[0].t === 'expr' && catchBody[0].e.t === 'assignvar' &&
          catchBody[0].e.v && catchBody[0].e.v.name === '__error') {
        catchName = catchBody[0].e.name; catchBody = catchBody.slice(1);
      }
      return [pad + 'try ' + this.block(s.body, indent) + ' catch (' + catchName + ') ' + this.block(catchBody, indent)];
    }
    if (t === 'funcdecl') return [pad + this.funcExpr(s.func, indent)];
    throw new Error('unknown stmt ' + t);
  }
  program(prog) { return this.stmts(prog.body, 0, prog.declared) + '\n'; }
}
// Inner obfuscator-layer removal: constant propagation/folding, pure
// wrapper interpretation + inlining, string-decoder oracle, dead-code
// elimination. Port of reference Python deobfuscate.py; const values are
// native JS values so folding uses real JS semantics.
const UNKNOWN = Symbol('unknown');
class Const { constructor(v) { this.v = v; } }
class Closure { constructor(node, env) { this.node = node; this.env = env; this.__closure = true; } }
const isConst = x => x instanceof Const;
const truthy = v => !!v;
function deepCopyVal(v) {
  if (Array.isArray(v)) return v.map(deepCopyVal);
  if (v && typeof v === 'object' && !v.__closure) {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = deepCopyVal(x);
    return o;
  }
  return v;
}
function constToAst(c) {
  const v = c instanceof Const ? c.v : c;
  if (v === undefined) return { t: 'undef' };
  if (v && v.__closure) return v.node;
  if (Array.isArray(v)) return { t: 'array', items: v.map(x => constToAst(x)) };
  if (v && typeof v === 'object')
    return { t: 'object', pairs: Object.entries(v).map(([k, val]) => [{ t: 'lit', v: k }, constToAst(val)]) };
  return { t: 'lit', v };
}
class Env {
  constructor(parent = null, substitutable = null) {
    this.vars = new Map(); this.parent = parent; this.substitutable = substitutable;
  }
  lookup(name) { const [v] = this.lookupLevel(name); return v; }
  lookupLevel(name) {
    let e = this;
    while (e) { if (e.vars.has(name)) return [e.vars.get(name), e]; e = e.parent; }
    return [UNKNOWN, null];
  }
  setLocal(name, val) { this.vars.set(name, val); }
  child() { return new Env(this, this.substitutable); }
}
const MUTATING_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'set', 'add', 'delete', 'clear']);
function scopeSubstitutable(stmts, params) {
  const counts = new Map(), mutated = new Set();
  const paramSet = new Set(params);
  function walk(x, inNested, nestedLocals) {
    if (x && typeof x === 'object') {
      if (Array.isArray(x)) { for (const v of x) walk(v, inNested, nestedLocals); return; }
      const t = x.t;
      if (t === 'func') {
        const locals = new Set([...x.params, ...(x.declared || [])]);
        walk(x.body, true, locals);
        return;
      }
      const shadowed = name => inNested && nestedLocals.has(name);
      if (t === 'assignvar' && !shadowed(x.name)) counts.set(x.name, (counts.get(x.name) || 0) + 1);
      if ((t === 'postincvar' || t === 'preincvar') && !shadowed(x.name)) counts.set(x.name, (counts.get(x.name) || 0) + 1);
      if ((t === 'assignelem' || t === 'postincelem' || t === 'preincelem') && x.o && x.o.t === 'var' && !shadowed(x.o.name)) mutated.add(x.o.name);
      if (t === 'compound' && x.target) {
        if (x.target.t === 'var' && !shadowed(x.target.name)) counts.set(x.target.name, (counts.get(x.target.name) || 0) + 1);
        if ((x.target.t === 'getelem' || x.target.t === 'getprop') && x.target.o && x.target.o.t === 'var' && !shadowed(x.target.o.name)) mutated.add(x.target.o.name);
      }
      if (t === 'method' && x.o && x.o.t === 'var') {
        const pname = x.prop && x.prop.t === 'lit' ? x.prop.v : null;
        if (MUTATING_METHODS.has(pname) && !shadowed(x.o.name)) mutated.add(x.o.name);
      }
      for (const v of Object.values(x)) walk(v, inNested, nestedLocals);
    }
  }
  walk(stmts, false, new Set());
  const out = new Set();
  for (const [n, c] of counts) if (c === 1 && !mutated.has(n) && !paramSet.has(n)) out.add(n);
  return out;
}
class ReturnExc { constructor(v) { this.v = v; } }
class BreakExc {}
class ContinueExc {}
class ThrowExc { constructor(v) { this.v = v; } }
class NotPure extends Error {}
const ORACLE = new Map();        // JSON [name,...args] -> decoded primitive value
const ORACLE_NONPRIM = new Set(); // keys whose answer was non-primitive (e.g.
                                  // string-array fn returning the array):
                                  // never fold these to undefined
const ORACLE_NEEDED = new Map(); // JSON key -> [name,...args]
const PURE_MEMO = new Map();
const ORACLE_ALLOWED = new Set(); // global function names eligible for oracle queries
function oracleKey(name, args) { return JSON.stringify([name, ...args]); }
function astDepth(x) {
  let max = 0; const stack = [[x, 0]];
  while (stack.length) {
    const [cur, d] = stack.pop();
    if (cur && typeof cur === 'object') {
      if (d > max) max = d;
      if (max > 1000) return max;
      for (const v of Object.values(cur)) stack.push([v, d + 1]);
    }
  }
  return max;
}
function astSize(x, cap) {
  let n = 0;
  const stack = [x];
  while (stack.length) {
    const cur = stack.pop();
    if (cur && typeof cur === 'object') {
      n++;
      if (n > cap) return n;
      for (const v of Object.values(cur)) stack.push(v);
    }
  }
  return n;
}
let hasSideEffectRef = null;
class Folder {
  constructor(hasSideEffect) { this.fuel = 0; hasSideEffectRef = hasSideEffect; }
  foldExpr(e, env) {
    const t = e.t;
    if (t === 'lit') return [e, new Const(e.v)];
    if (t === 'undef') return [e, new Const(undefined)];
    if (t === 'bigint') return [e, UNKNOWN];
    if (t === 'var') {
      const [v, level] = env.lookupLevel(e.name);
      if (level && level.substitutable && level.substitutable.has(e.name)) {
        if (isConst(v) && !Array.isArray(v.v) && !(v.v && typeof v.v === 'object'))
          return [constToAst(v), v];
        return [e, v];
      }
      return [e, UNKNOWN];
    }
    if (t === 'this' || t === 'tempvar') return [e, UNKNOWN];
    if (t === 'array') {
      const items = [], vals = []; let allc = true;
      for (const x of e.items) {
        const [a, c] = this.foldExpr(x, env); items.push(a);
        if (isConst(c)) vals.push(c.v); else allc = false;
      }
      return [{ t: 'array', items }, allc ? new Const(vals) : UNKNOWN];
    }
    if (t === 'object') {
      const pairs = [], d = {}; let allc = true;
      for (const [k, v] of e.pairs) {
        const [ka, kc] = this.foldExpr(k, env);
        const [va, vc] = this.foldExpr(v, env);
        pairs.push([ka, va]);
        if (isConst(kc) && isConst(vc)) d[kc.v] = vc.v;
        else if (va.t === 'func' && isConst(kc)) d[kc.v] = new Closure(va, env);
        else allc = false;
      }
      return [{ t: 'object', pairs }, allc ? new Const(d) : UNKNOWN];
    }
    if (t === 'func') {
      const node = { ...e };
      const fenv = new Env(env, scopeSubstitutable(e.body, e.params));
      for (const p of e.params) fenv.setLocal(p, UNKNOWN);
      node.body = this.foldStmts(e.body, fenv);
      return [node, new Closure(node, env)];
    }
    if (t === 'getprop' || t === 'getelem') {
      const [oa, oc] = this.foldExpr(e.o, env);
      let key, ka, kc;
      if (t === 'getprop') { key = e.name; ka = { t: 'lit', v: key }; kc = new Const(key); }
      else { [ka, kc] = this.foldExpr(e.k, env); key = isConst(kc) ? kc.v : null; }
      if (isConst(oc) && isConst(kc)) {
        const v = this.memberGet(oc.v, key);
        if (v !== UNKNOWN) {
          if (v && v.__closure) return [{ t: 'getelem', o: oa, k: ka }, v];
          return [constToAst(new Const(v)), new Const(v)];
        }
      }
      if (t === 'getprop') return [{ t: 'getprop', o: oa, name: e.name, ...(e.optional ? { optional: true } : {}) }, UNKNOWN];
      return [{ t: 'getelem', o: oa, k: ka, ...(e.optional ? { optional: true } : {}) }, UNKNOWN];
    }
    if (t === 'assignvar') {
      const [va, vc] = this.foldExpr(e.v, env);
      env.setLocal(e.name, (isConst(vc) || (vc && vc.__closure)) ? vc : UNKNOWN);
      return [{ t: 'assignvar', name: e.name, v: va }, vc];
    }
    if (t === 'assignelem') {
      const [oa] = this.foldExpr(e.o, env);
      const [ka] = this.foldExpr(e.k, env);
      const [va, vc] = this.foldExpr(e.v, env);
      return [{ t: 'assignelem', o: oa, k: ka, v: va }, vc];
    }
    if (t === 'assigntemp') {
      const [va, vc] = this.foldExpr(e.v, env);
      return [{ t: 'assigntemp', v: va }, vc];
    }
    if (t === 'postincvar') { env.setLocal(e.name, UNKNOWN); return [e, UNKNOWN]; }
    if (t === 'postincelem') {
      const [oa] = this.foldExpr(e.o, env);
      const [ka] = this.foldExpr(e.k, env);
      return [{ t: 'postincelem', o: oa, k: ka, delta: e.delta }, UNKNOWN];
    }
    if (t === 'un') {
      const [aa, ac] = this.foldExpr(e.a, env);
      if (isConst(ac)) {
        const v = this.evalUnary(e.op, ac.v);
        if (v !== UNKNOWN) return [constToAst(new Const(v)), new Const(v)];
      }
      if (e.op === '!' && ['array', 'object', 'func'].includes(aa.t))
        return [{ t: 'lit', v: false }, new Const(false)];
      if (e.op === '!' && aa.t === 'un' && aa.op === '!' && ['array', 'object', 'func'].includes(aa.a.t))
        return [{ t: 'lit', v: true }, new Const(true)];
      return [{ t: 'un', op: e.op, a: aa }, UNKNOWN];
    }
    if (t === 'bin') {
      const [aa, ac] = this.foldExpr(e.a, env);
      const [ba, bc] = this.foldExpr(e.b, env);
      if (isConst(ac) && isConst(bc)) {
        const v = this.evalBinary(e.op, ac.v, bc.v);
        if (v !== UNKNOWN) return [constToAst(new Const(v)), new Const(v)];
      }
      return [{ t: 'bin', op: e.op, a: aa, b: ba }, UNKNOWN];
    }
    if (t === 'logical') {
      const [aa, ac] = this.foldExpr(e.a, env);
      if (isConst(ac)) {
        if (e.op === '&&') return truthy(ac.v) ? this.foldExpr(e.b, env) : [aa, ac];
        if (e.op === '||') return truthy(ac.v) ? [aa, ac] : this.foldExpr(e.b, env);
        if (e.op === '??') return (ac.v !== null && ac.v !== undefined) ? [aa, ac] : this.foldExpr(e.b, env);
      }
      const [ba] = this.foldExpr(e.b, env);
      return [{ t: 'logical', op: e.op, a: aa, b: ba }, UNKNOWN];
    }
    if (t === 'cond') {
      const [ca, cc] = this.foldExpr(e.cond, env);
      if (isConst(cc)) return this.foldExpr(truthy(cc.v) ? e.a : e.b, env);
      const [aa] = this.foldExpr(e.a, env);
      const [ba] = this.foldExpr(e.b, env);
      return [{ t: 'cond', cond: ca, a: aa, b: ba }, UNKNOWN];
    }
    if (t === 'await') {
      const [va] = this.foldExpr(e.v, env);
      return [{ t: 'await', v: va }, UNKNOWN];
    }
    if (t === 'call') return this.foldCall(e, env);
    if (t === 'method') {
      const [oa, oc] = this.foldExpr(e.o, env);
      const [pa, pc] = this.foldExpr(e.prop, env);
      const args = [], argcs = [];
      for (const a of e.args) { const [aa, ac] = this.foldExpr(a, env); args.push(aa); argcs.push(ac); }
      if (isConst(oc) && isConst(pc)) {
        const m = this.memberGet(oc.v, pc.v);
        if (m && m.__closure && argcs.every(isConst)) {
          const r = this.tryPureCall(m, argcs.map(c => c.v));
          if (r !== UNKNOWN) return [constToAst(new Const(r)), new Const(r)];
        }
        if (m && m.__closure) {
          const inlined = this.inlineClosureCall(m, args, env);
          if (inlined) return inlined;
        }
        if (argcs.every(isConst)) {
          const r = this.evalConstMethod(oc.v, pc.v, argcs.map(c => c.v));
          if (r !== UNKNOWN) return [constToAst(new Const(r)), new Const(r)];
        }
      }
      if (oa.t === 'var' && ['String', 'Math', 'Number', 'Array', 'JSON', 'Object'].includes(oa.name) && isConst(pc) && argcs.every(isConst)) {
        const r = this.evalBuiltin(oa.name + '.' + String(pc.v), argcs.map(c => c.v));
        if (r !== UNKNOWN) return [constToAst(new Const(r)), new Const(r)];
      }
      return [{ t: 'method', o: oa, prop: pa, args, ...(e.optional ? { optional: true } : {}) }, UNKNOWN];
    }
    if (t === 'new') {
      const [fa] = this.foldExpr(e.f, env);
      const args = e.args.map(a => this.foldExpr(a, env)[0]);
      return [{ t: 'new', f: fa, args }, UNKNOWN];
    }
    if (t === 'compound') {
      const [ta] = this.foldExpr(e.target, env);
      const [va] = this.foldExpr(e.v, env);
      if (ta.t === 'var') env.setLocal(ta.name, UNKNOWN);
      return [{ t: 'compound', op: e.op, target: ta, v: va }, UNKNOWN];
    }
    if (t === 'preincvar') { env.setLocal(e.name, UNKNOWN); return [e, UNKNOWN]; }
    if (t === 'preincelem') {
      const [oa] = this.foldExpr(e.o, env);
      const [ka] = this.foldExpr(e.k, env);
      return [{ t: 'preincelem', o: oa, k: ka, delta: e.delta }, UNKNOWN];
    }
    if (t === 'spread') {
      const [va] = this.foldExpr(e.v, env);
      return [{ t: 'spread', v: va }, UNKNOWN];
    }
    if (t === 'regex') return [e, UNKNOWN];
    throw new Error('foldExpr ' + t);
  }
  memberGet(obj, key) {
    if (obj === null || obj === undefined) return UNKNOWN;
    if (typeof obj === 'object' || typeof obj === 'string') {
      const v = obj[key];
      if (typeof v === 'function') return UNKNOWN;
      return v;
    }
    return UNKNOWN;
  }
  evalUnary(op, v) {
    try {
      switch (op) {
        case '!': return !v;
        case '~': return ~v;
        case '-': return -v;
        case '+': return +v;
        case 'typeof': return typeof v;
        case 'void': return undefined;
      }
    } catch (_) { return UNKNOWN; }
    return UNKNOWN;
  }
  evalBinary(op, a, b) {
    try {
      switch (op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        case '%': return a % b;
        case '**': return a ** b;
        case '===': return a === b;
        case '!==': return a !== b;
        case '==': return a == b; // eslint-disable-line eqeqeq
        case '!=': return a != b; // eslint-disable-line eqeqeq
        case '<': return a < b;
        case '>': return a > b;
        case '<=': return a <= b;
        case '>=': return a >= b;
        case '&': return a & b;
        case '|': return a | b;
        case '^': return a ^ b;
        case '<<': return a << b;
        case '>>': return a >> b;
        case '>>>': return a >>> b;
        case 'in': return a in b;
        case 'instanceof': return UNKNOWN;
      }
    } catch (_) { return UNKNOWN; }
    return UNKNOWN;
  }
  evalConstMethod(obj, prop, args) {
    const PURE = new Set(['charAt', 'charCodeAt', 'indexOf', 'slice', 'split', 'toString', 'toUpperCase',
      'toLowerCase', 'trim', 'includes', 'replace', 'join', 'concat', 'substring', 'substr', 'startsWith',
      'endsWith', 'repeat', 'padStart', 'padEnd', 'lastIndexOf']);
    if (!PURE.has(prop)) return UNKNOWN;
    try {
      if ((typeof obj === 'string' || Array.isArray(obj) || typeof obj === 'number') && typeof obj[prop] === 'function')
        return obj[prop](...args);
    } catch (_) { return UNKNOWN; }
    return UNKNOWN;
  }
  evalBuiltin(name, args) {
    // Pure whitelist only: Math.random must never be constant-folded
    // (third sample baked decode-time random numbers into the output,
    // making it nondeterministic and wrong); likewise mutating
    // Object.assign/defineProperty/freeze are not pure.
    const PURE_BUILTINS = {
      Math: ['floor', 'ceil', 'round', 'trunc', 'abs', 'min', 'max', 'pow', 'sqrt', 'cbrt',
        'exp', 'log', 'log2', 'log10', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
        'hypot', 'sign', 'imul', 'fround', 'clz32'],
      String: ['fromCharCode', 'fromCodePoint'],
      Number: ['parseInt', 'parseFloat', 'isNaN', 'isFinite', 'isInteger', 'isSafeInteger'],
      Array: ['isArray', 'from', 'of'],
      JSON: ['parse', 'stringify'],
      Object: ['keys', 'values', 'entries', 'fromEntries'],
    };
    try {
      const [ns, fn] = name.split('.');
      const table = { String, Math, Number, Array, JSON, Object };
      if (PURE_BUILTINS[ns] && PURE_BUILTINS[ns].includes(fn) &&
          typeof table[ns][fn] === 'function') return table[ns][fn](...args);
    } catch (_) { return UNKNOWN; }
    return UNKNOWN;
  }
  evalGlobalBuiltin(name, args) {
    try {
      const table = { parseInt, parseFloat, Number, String, Boolean, decodeURIComponent, encodeURIComponent, isNaN };
      if (table[name]) return table[name](...args);
    } catch (_) { return UNKNOWN; }
    return UNKNOWN;
  }
  foldCall(e, env) {
    const [fa, fc] = this.foldExpr(e.f, env);
    const args = [], argcs = [];
    for (const a of e.args) { const [aa, ac] = this.foldExpr(a, env); args.push(aa); argcs.push(ac); }
    const allConst = argcs.every(isConst);
    // decoder oracle (known answer)
    if (e.f.t === 'var' && allConst) {
      const key = oracleKey(e.f.name, argcs.map(c => c.v));
      if (ORACLE.has(key)) return [{ t: 'lit', v: ORACLE.get(key) }, new Const(ORACLE.get(key))];
    }
    if (e.f.t === 'var' && ['parseInt', 'parseFloat', 'Number', 'String', 'Boolean', 'decodeURIComponent', 'encodeURIComponent', 'isNaN'].includes(e.f.name) && allConst) {
      const r = this.evalGlobalBuiltin(e.f.name, argcs.map(c => c.v));
      if (r !== UNKNOWN) return [constToAst(new Const(r)), new Const(r)];
    }
    let closure = null;
    if (fc && fc.__closure) closure = fc;
    else if (fa.t === 'func') closure = new Closure(fa, env);
    if (closure && allConst) {
      const r = this.tryPureCall(closure, argcs.map(c => c.v));
      if (r !== UNKNOWN) return [constToAst(new Const(r)), new Const(r)];
    }
    if (closure) {
      const inlined = this.inlineClosureCall(closure, args, env);
      if (inlined) return inlined;
    }
    // unknown _0x callee with const primitive args: ask oracle next round
    if (e.f.t === 'var' && ORACLE_ALLOWED.has(e.f.name) && allConst &&
        !ORACLE_NONPRIM.has(oracleKey(e.f.name, argcs.map(c => c.v))) &&
        argcs.every(c => ['string', 'number', 'boolean'].includes(typeof c.v))) {
      const vals = argcs.map(c => c.v);
      ORACLE_NEEDED.set(oracleKey(e.f.name, vals), [e.f.name, ...vals]);
    }
    return [{ t: 'call', f: fa, args }, UNKNOWN];
  }
  inlineClosureCall(closure, argAsts, env, depth = 0) {
    // Depth must be tracked on the Folder: foldCall/method re-enter
    // inlineClosureCall without passing depth, so a parameter-only
    // guard never trips and wrapper-heavy code explodes recursively
    // (2026-12-28 Dhiraj update: 33M foldExpr calls, stack overflow).
    if ((this._inlineDepth || 0) >= 4) return null;
    this._inlineDepth = (this._inlineDepth || 0) + 1;
    try { return this._inlineClosureCallInner(closure, argAsts, env, depth); }
    finally { this._inlineDepth--; }
  }
  _inlineClosureCallInner(closure, argAsts, env, depth = 0) {
    if (depth > 4) return null;
    const node = closure.node;
    if (node.async) return null;
    if (astSize(node.body, 2000) > 2000 || astDepth(node.body) > 150) return null;
    const fenv = new Env(closure.env, scopeSubstitutable(node.body, node.params));
    for (const p of node.params) fenv.setLocal(p, UNKNOWN);
    let body;
    try { body = this.foldStmts(structuredClone(node.body), fenv); }
    catch (e) { if (e instanceof RangeError) return null; throw e; }
    if (!body.length || body[body.length - 1].t !== 'return' || body[body.length - 1].v === null) return null;
    for (const st of body.slice(0, -1)) {
      if (st.t === 'expr' && st.e.t === 'assignvar' && !hasSideEffectRef(st.e.v)) continue;
      if (st.t === 'vardecl') continue;
      return null;
    }
    const ret = body[body.length - 1].v;
    const locals = new Set([...(node.declared || []), ...node.params]);
    const used = new Map();
    const collect = x => {
      if (x && typeof x === 'object') {
        if (Array.isArray(x)) { x.forEach(collect); return; }
        if (x.t === 'var') used.set(x.name, (used.get(x.name) || 0) + 1);
        if (x.t === 'this') used.set('__this__', 1);
        if (x.t === 'func') return;
        for (const v of Object.values(x)) collect(v);
      }
    };
    collect(ret);
    if (used.has('__this__') || used.has('arguments')) return null;
    for (const name of used.keys())
      if (locals.has(name) && !node.params.includes(name)) return null;
    for (let i = 0; i < node.params.length; i++) {
      const cnt = used.get(node.params[i]) || 0;
      const arg = i < argAsts.length ? argAsts[i] : { t: 'undef' };
      if (cnt !== 1 && hasSideEffectRef(arg)) return null;
    }
    const subst = x => {
      if (x && typeof x === 'object') {
        if (Array.isArray(x)) return x.map(subst);
        if (x.t === 'var' && node.params.includes(x.name)) {
          const i = node.params.indexOf(x.name);
          return i < argAsts.length ? structuredClone(argAsts[i]) : { t: 'undef' };
        }
        if (x.t === 'func') return x;
        const out = {};
        for (const [k, v] of Object.entries(x)) out[k] = subst(v);
        return out;
      }
      return x;
    };
    return this.foldExpr(subst(ret), env);
  }
  tryPureCall(closure, args) {
    const node = closure.node;
    if (node.async) return UNKNOWN;
    if (astSize(node.body, 350) > 350) return UNKNOWN; // string-array / decoder bodies: oracle instead
    const key = node.fi + '|' + JSON.stringify(args, (k, v) => v === undefined ? '__undef__' : v);
    if (PURE_MEMO.has(key)) return PURE_MEMO.get(key);
    const env = new Env(closure.env, null);
    node.params.forEach((p, i) => env.setLocal(p, new Const(i < args.length ? args[i] : undefined)));
    this.fuel = 200000;
    let result;
    try {
      this.interpStmts(node.body, env);
      result = undefined;
    } catch (err) {
      if (err instanceof ReturnExc) result = err.v;
      else return UNKNOWN;
    }
    if (result && result.__closure) return UNKNOWN;
    PURE_MEMO.set(key, result);
    return result;
  }
  interpStmts(stmts, env) {
    for (const s of stmts) {
      if (--this.fuel < 0) throw new NotPure('fuel');
      this.interpStmt(s, env);
    }
  }
  interpStmt(s, env) {
    const t = s.t;
    if (t === 'expr') { this.interpExpr(s.e, env); return; }
    if (t === 'vardecl') { env.setLocal(s.name, s.init ? this.interpExpr(s.init, env) : new Const(undefined)); return; }
    if (t === 'return') throw new ReturnExc(s.v ? this.interpExpr(s.v, env).v : undefined);
    if (t === 'throw') throw new ThrowExc(this.interpExpr(s.v, env).v);
    if (t === 'break') throw new BreakExc();
    if (t === 'continue') throw new ContinueExc();
    if (t === 'if') {
      const c = this.interpExpr(s.cond, env);
      this.interpStmts(truthy(c.v) ? s.then : s.else, env);
      return;
    }
    if (t === 'while') {
      while (true) {
        if (--this.fuel < 0) throw new NotPure('fuel');
        if (!truthy(this.interpExpr(s.cond, env).v)) break;
        try { this.interpStmts(s.body, env); }
        catch (err) {
          if (err instanceof ContinueExc) continue;
          if (err instanceof BreakExc) break;
          throw err;
        }
      }
      return;
    }
    if (t === 'dowhile') {
      while (true) {
        try { this.interpStmts(s.body, env); }
        catch (err) {
          if (err instanceof ContinueExc) { /* fallthrough */ }
          else if (err instanceof BreakExc) break;
          else throw err;
        }
        if (!truthy(this.interpExpr(s.cond, env).v)) break;
      }
      return;
    }
    if (t === 'for') {
      if (s.init) this.interpExpr(s.init, env);
      if (s.init_decl) env.setLocal(s.init_decl.name, this.interpExpr(s.init_decl.init, env));
      while (true) {
        if (s.cond && !truthy(this.interpExpr(s.cond, env).v)) break;
        try { this.interpStmts(s.body, env); }
        catch (err) {
          if (err instanceof ContinueExc) { /* update below */ }
          else if (err instanceof BreakExc) break;
          else throw err;
        }
        if (s.update) this.interpExpr(s.update, env);
      }
      return;
    }
    if (t === 'switch') {
      const d = this.interpExpr(s.disc, env).v;
      let matched = false;
      try {
        for (const c of s.cases) {
          if (!matched && c.val === d) matched = true;
          if (matched) this.interpStmts(c.body, env);
        }
        if (!matched && s.default) this.interpStmts(s.default, env);
      } catch (err) { if (!(err instanceof BreakExc)) throw err; }
      return;
    }
    if (t === 'try') {
      try { this.interpStmts(s.body, env); }
      catch (err) {
        if (!(err instanceof ThrowExc)) throw err;
        let body = s.catch.slice(), name = '__error';
        if (body.length && body[0].t === 'expr' && body[0].e.t === 'assignvar' && body[0].e.v && body[0].e.v.name === '__error') {
          name = body[0].e.name; body = body.slice(1);
        }
        env.setLocal(name, new Const(err.v));
        this.interpStmts(body, env);
      }
      return;
    }
    throw new NotPure(t);
  }
  interpExpr(e, env) {
    if (--this.fuel < 0) throw new NotPure('fuel');
    const t = e.t;
    if (t === 'lit') return new Const(e.v);
    if (t === 'undef') return new Const(undefined);
    if (t === 'var') {
      const [v, level] = env.lookupLevel(e.name);
      if (isConst(v) && level && (level.substitutable === null || level.substitutable.has(e.name))) return v;
      throw new NotPure('var ' + e.name);
    }
    if (t === 'array') return new Const(e.items.map(x => this.interpExpr(x, env).v));
    if (t === 'object') {
      const d = {};
      for (const [k, v] of e.pairs) {
        const kk = this.interpExpr(k, env).v;
        d[kk] = v.t === 'func' ? new Closure(v, env) : this.interpExpr(v, env).v;
      }
      return new Const(d);
    }
    if (t === 'func') throw new NotPure('func value');
    if (t === 'assignvar') {
      const v = this.interpExpr(e.v, env);
      env.setLocal(e.name, v);
      return v;
    }
    if (t === 'assignelem') {
      if (e.o.t !== 'var') throw new NotPure('assignelem non-var');
      const ov = env.lookup(e.o.name);
      if (!isConst(ov) || !(ov.v && typeof ov.v === 'object')) throw new NotPure('assignelem target');
      const k = this.interpExpr(e.k, env).v;
      const v = this.interpExpr(e.v, env);
      const nw = deepCopyVal(ov.v);
      nw[k] = v.v;
      env.setLocal(e.o.name, new Const(nw));
      return v;
    }
    if (t === 'postincvar') {
      const v = env.lookup(e.name);
      if (!isConst(v)) throw new NotPure('postinc');
      env.setLocal(e.name, new Const(Number(v.v) + e.delta));
      return v;
    }
    if (t === 'getprop' || t === 'getelem') {
      const o = this.interpExpr(e.o, env);
      const key = t === 'getprop' ? e.name : this.interpExpr(e.k, env).v;
      if (o.v === null || o.v === undefined) {
        if (e.optional) return new Const(undefined);
        throw new ThrowExc('TypeError');
      }
      const v = this.memberGet(o.v, key);
      if (v === UNKNOWN) throw new NotPure('member');
      if (v && v.__closure) throw new NotPure('closure member');
      return new Const(v);
    }
    if (t === 'un') {
      const v = this.evalUnary(e.op, this.interpExpr(e.a, env).v);
      if (v === UNKNOWN) throw new NotPure('unary');
      return new Const(v);
    }
    if (t === 'bin') {
      const v = this.evalBinary(e.op, this.interpExpr(e.a, env).v, this.interpExpr(e.b, env).v);
      if (v === UNKNOWN) throw new NotPure('binary');
      return new Const(v);
    }
    if (t === 'logical') {
      const a = this.interpExpr(e.a, env);
      if (e.op === '&&') return truthy(a.v) ? this.interpExpr(e.b, env) : a;
      if (e.op === '||') return truthy(a.v) ? a : this.interpExpr(e.b, env);
      if (e.op === '??') return (a.v !== null && a.v !== undefined) ? a : this.interpExpr(e.b, env);
    }
    if (t === 'cond') {
      const c = this.interpExpr(e.cond, env);
      return this.interpExpr(truthy(c.v) ? e.a : e.b, env);
    }
    if (t === 'call') {
      if (e.f.t === 'var' && ['parseInt', 'parseFloat', 'Number', 'String', 'Boolean', 'decodeURIComponent', 'encodeURIComponent', 'isNaN'].includes(e.f.name)) {
        const args = e.args.map(a => this.interpExpr(a, env).v);
        const r = this.evalGlobalBuiltin(e.f.name, args);
        if (r === UNKNOWN) throw new NotPure('builtin');
        return new Const(r);
      }
      // oracle
      if (e.f.t === 'var' && ORACLE_ALLOWED.has(e.f.name)) {
        const args = e.args.map(a => this.interpExpr(a, env).v);
        const key = oracleKey(e.f.name, args);
        if (ORACLE.has(key)) return new Const(ORACLE.get(key));
        if (args.every(v => ['string', 'number', 'boolean'].includes(typeof v)))
          ORACLE_NEEDED.set(key, [e.f.name, ...args]);
        throw new NotPure('oracle needed');
      }
      let closure = null;
      if (e.f.t === 'var') {
        const [v, level] = env.lookupLevel(e.f.name);
        if (v && v.__closure && level && (level.substitutable === null || level.substitutable.has(e.f.name))) closure = v;
      } else if (e.f.t === 'getelem' || e.f.t === 'getprop') {
        const o = this.interpExpr(e.f.o, env);
        const key = e.f.t === 'getprop' ? e.f.name : this.interpExpr(e.f.k, env).v;
        const m = this.memberGet(o.v, key);
        if (m && m.__closure) closure = m;
      } else if (e.f.t === 'func') closure = new Closure(e.f, env);
      if (!closure) throw new NotPure('call callee');
      const args = e.args.map(a => this.interpExpr(a, env).v);
      const r = this.tryPureCall(closure, args);
      if (r === UNKNOWN) throw new NotPure('pure call failed');
      return new Const(r);
    }
    if (t === 'method') {
      if (e.o.t === 'var' && ['String', 'Math', 'Number', 'Array', 'JSON', 'Object'].includes(e.o.name)) {
        const prop = this.interpExpr(e.prop, env).v;
        const args = e.args.map(a => this.interpExpr(a, env).v);
        const r = this.evalBuiltin(e.o.name + '.' + String(prop), args);
        if (r === UNKNOWN) throw new NotPure('builtin method');
        return new Const(r);
      }
      const o = this.interpExpr(e.o, env);
      const prop = this.interpExpr(e.prop, env).v;
      const args = e.args.map(a => this.interpExpr(a, env).v);
      const m = this.memberGet(o.v, prop);
      if (m && m.__closure) {
        const r = this.tryPureCall(m, args);
        if (r === UNKNOWN) throw new NotPure('method closure');
        return new Const(r);
      }
      const r = this.evalConstMethod(o.v, prop, args);
      if (r === UNKNOWN) throw new NotPure('const method ' + prop);
      return new Const(r);
    }
    throw new NotPure('interp ' + t);
  }
  foldStmts(stmts, env) {
    // Pre-populate substitutable (assigned-once, never mutated) pure
    // assignments in this block before folding in program order.
    // Obfuscator output defines handler functions BEFORE the offset /
    // wrapper objects they close over (third sample: functions first,
    // offset objects + wrapper later in the same IIFE); folding bodies
    // in order left alias/decoder calls unfolded and the whole app
    // cluster was then dead-eliminated. Closures execute after those
    // assignments run, so their values are the assigned ones.
    if (env.substitutable && env.substitutable.size) {
      // Pure for pre-population: no side effects, except decoder-oracle
      // calls inside data objects (wrapper objects hold decoded strings
      // next to operator functions; those calls fold via the oracle).
      const pureData = x => {
        if (!x || typeof x !== 'object') return true;
        if (Array.isArray(x)) return x.every(pureData);
        if (x.t === 'func') return true;
        if (x.t === 'call') return x.f.t === 'var' && ORACLE_ALLOWED.has(x.f.name) &&
          x.args.every(pureData);
        if (['method', 'new', 'assignvar', 'assignelem', 'postincvar',
             'postincelem', 'await', 'preincvar', 'preincelem', 'compound'].includes(x.t))
          return false;
        return Object.values(x).every(pureData);
      };
      const assigns = stmts.filter(s => s.t === 'expr' && s.e.t === 'assignvar' &&
        env.substitutable.has(s.e.name) &&
        ['lit', 'array', 'object', 'func', 'un', 'bin'].includes(s.e.v.t) &&
        pureData(s.e.v));
      for (const phase of [0, 1]) // data objects first, then functions
        for (const s of assigns) {
          if ((s.e.v.t === 'func') !== (phase === 1)) continue;
          const cur = env.vars.get(s.e.name);
          if (isConst(cur) || (cur && cur.__closure)) continue;
          const [, vc] = this.foldExpr(s.e.v, env);
          if (isConst(vc) || (vc && vc.__closure)) env.setLocal(s.e.name, vc);
        }
    }
    const out = [];
    for (const s of stmts) {
      out.push(...this.foldStmt(s, env));
      if (out.length && ['return', 'throw', 'break', 'continue'].includes(out[out.length - 1].t)) break;
    }
    return out;
  }
  foldStmt(s, env) {
    const t = s.t;
    if (t === 'expr') {
      const [ea] = this.foldExpr(s.e, env);
      return hasSideEffectRef(ea) ? [{ t: 'expr', e: ea }] : [];
    }
    if (t === 'vardecl') {
      if (s.init !== null && s.init !== undefined) {
        const [ia, ic] = this.foldExpr(s.init, env);
        env.setLocal(s.name, (isConst(ic) || (ic && ic.__closure)) ? ic : UNKNOWN);
        return [{ t: 'vardecl', name: s.name, init: ia }];
      }
      env.setLocal(s.name, UNKNOWN);
      return [s];
    }
    if (t === 'return') {
      if (s.v === null) return [s];
      const [va] = this.foldExpr(s.v, env);
      return [{ t: 'return', v: va }];
    }
    if (t === 'throw') {
      const [va] = this.foldExpr(s.v, env);
      return [{ t: 'throw', v: va }];
    }
    if (t === 'break' || t === 'continue') return [s];
    if (t === 'if') {
      const [ca, cc] = this.foldExpr(s.cond, env);
      if (isConst(cc)) return this.foldStmts(truthy(cc.v) ? s.then : s.else, env);
      const thenS = this.foldStmts(s.then, env.child());
      const elseS = this.foldStmts(s.else, env.child());
      for (const name of assignedNames([...s.then, ...s.else])) env.setLocal(name, UNKNOWN);
      if (!thenS.length && !elseS.length)
        return hasSideEffectRef(ca) ? [{ t: 'expr', e: ca }] : [];
      if (!thenS.length && elseS.length)
        return [{ t: 'if', cond: { t: 'un', op: '!', a: ca }, then: elseS, else: [] }];
      return [{ t: 'if', cond: ca, then: thenS, else: elseS }];
    }
    if (t === 'while') {
      const [ca, cc] = this.foldExpr(s.cond, env);
      if (isConst(cc) && !truthy(cc.v)) return [];
      const body = this.foldStmts(s.body, env.child());
      for (const name of assignedNames(s.body)) env.setLocal(name, UNKNOWN);
      return [{ t: 'while', cond: ca, body }];
    }
    if (t === 'dowhile') {
      const body = this.foldStmts(s.body, env.child());
      const [ca] = this.foldExpr(s.cond, env.child());
      for (const name of assignedNames(s.body)) env.setLocal(name, UNKNOWN);
      return [{ t: 'dowhile', cond: ca, body }];
    }
    if (t === 'switch') {
      const [da] = this.foldExpr(s.disc, env);
      const cases = s.cases.map(c => ({ val: c.val, body: this.foldStmts(c.body, env.child()) }));
      const def = this.foldStmts(s.default, env.child());
      for (const name of assignedNames([...s.cases.flatMap(c => c.body), ...s.default])) env.setLocal(name, UNKNOWN);
      return [{ t: 'switch', disc: da, cases, default: def }];
    }
    if (t === 'try') {
      const body = this.foldStmts(s.body, env.child());
      const catchS = this.foldStmts(s.catch, env.child());
      for (const name of assignedNames([...s.body, ...s.catch])) env.setLocal(name, UNKNOWN);
      return [{ t: 'try', body, catch: catchS }];
    }
    if (t === 'funcdecl') {
      const node = { ...s.func };
      const fenv = new Env(env, scopeSubstitutable(node.body, node.params));
      for (const p of node.params) fenv.setLocal(p, UNKNOWN);
      node.body = this.foldStmts(node.body, fenv);
      return [{ t: 'funcdecl', func: node }];
    }
    throw new Error('foldStmt ' + t);
  }
}
function assignedNames(stmts) {
  const names = new Set();
  const walk = x => {
    if (x && typeof x === 'object') {
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (x.t === 'assignvar' || x.t === 'postincvar') names.add(x.name);
      if (x.t === 'func') return;
      for (const v of Object.values(x)) walk(v);
    }
  };
  walk(stmts);
  return names;
}
function countReads(x, counts) {
  if (x && typeof x === 'object') {
    if (Array.isArray(x)) { x.forEach(v => countReads(v, counts)); return; }
    if (x.t === 'var' || x.t === 'postincvar') counts[x.name] = (counts[x.name] || 0) + 1;
    for (const v of Object.values(x)) countReads(v, counts);
  }
}
function eliminateDead(prog, hasSideEffect) {
  for (let iter = 0; iter < 60; iter++) {
    let changed = false;
    const globalReads = {};
    countReads(prog.body, globalReads);
    let currentDeclared = new Set(), currentReads = {};
    function processExpr(e) {
      if (e && typeof e === 'object') {
        if (Array.isArray(e)) return e.map(processExpr);
        if (e.t === 'func') {
          const node = { ...e };
          const prevD = currentDeclared, prevR = currentReads;
          currentDeclared = new Set(e.declared || []);
          const reads = {};
          countReads(e.body, reads);
          currentReads = reads;
          node.body = processStmts(e.body, currentDeclared, false, reads);
          currentDeclared = prevD; currentReads = prevR;
          return node;
        }
        const out = {};
        for (const [k, v] of Object.entries(e)) out[k] = processExpr(v);
        return out;
      }
      return e;
    }
    function processStmt(s) {
      const t = s.t;
      if (t === 'expr') return { ...s, e: processExpr(s.e) };
      if (t === 'return' || t === 'throw') return s.v !== null ? { ...s, v: processExpr(s.v) } : s;
      if (t === 'if') return {
        t: 'if', cond: processExpr(s.cond),
        then: processStmts(s.then, currentDeclared, false, currentReads),
        else: processStmts(s.else, currentDeclared, false, currentReads),
      };
      if (t === 'while') return { t: 'while', cond: processExpr(s.cond), body: processStmts(s.body, currentDeclared, false, currentReads) };
      if (t === 'dowhile') return { t: 'dowhile', cond: processExpr(s.cond), body: processStmts(s.body, currentDeclared, false, currentReads) };
      if (t === 'switch') return {
        t: 'switch', disc: processExpr(s.disc),
        cases: s.cases.map(c => ({ val: c.val, body: processStmts(c.body, currentDeclared, false, currentReads) })),
        default: processStmts(s.default, currentDeclared, false, currentReads),
      };
      if (t === 'try') return {
        t: 'try',
        body: processStmts(s.body, currentDeclared, false, currentReads),
        catch: processStmts(s.catch, currentDeclared, false, currentReads),
      };
      if (t === 'funcdecl') return { t: 'funcdecl', func: processExpr(s.func) };
      return s;
    }
    function processStmts(stmts, declared, isMain, reads) {
      if (!reads) { reads = {}; countReads(stmts, reads); }
      const out = [];
      for (const s0 of stmts) {
        const s = processStmt(s0);
        if (s.t === 'expr' && s.e.t === 'assignvar') {
          const name = s.e.name, rhs = s.e.v;
          if (isMain) {
            const rhsReads = {};
            countReads(rhs, rhsReads);
            if (name.startsWith('_0x') && (globalReads[name] || 0) - (rhsReads[name] || 0) === 0 && !hasSideEffect(rhs)) {
              changed = true; continue;
            }
          } else if (declared.has(name) && (reads[name] || 0) === 0 && !hasSideEffect(rhs)) {
            // Retain app-like unreferenced functions (third sample: the
            // onclick handler cluster inside the app IIFE is never
            // referenced from init — dropping it loses the whole app
            // logic from the decoded output). Alias/wrapper functions
            // (small, single-return) are still eliminated once their
            // calls are folded.
            if (rhs.t === 'func' && astSize(rhs.body, 60) > 60 && hasSideEffect(rhs.body)) {
              // keep
            } else {
              changed = true; continue;
            }
          }
        }
        out.push(s);
      }
      return out;
    }
    prog = { ...prog, body: processStmts(prog.body, new Set(prog.declared), true, null) };
    if (!changed) break;
  }
  return prog;
}
function deobfuscatePass(prog, hasSideEffect) {
  const folder = new Folder(hasSideEffect);
  const env = new Env(null, scopeSubstitutable(prog.body, []));
  const body = folder.foldStmts(prog.body, env);
  return { t: 'program', body, declared: prog.declared };
}
// Readability cleanup: control-flow unflattening, for-loop recovery,
// compound assignment, declaration placement, renaming.
// Port of reference Python cleanup.py. RENAME map is sample-derived
// (names from the RAJPUT app); unknown obfuscated names get valueN.
const RENAME = {
  '_0x4781ed': 'history', '_0x165281': 'nextPeriod', '_0x3177a4': 'recentTypes', '_0x23e314': 'recentNumbers',
  '_0x5401b6': 'predictedType', '_0x3deda7': 'streakLength', '_0x488b9d': 'i', '_0x1ff9d6': 'bigCount',
  '_0x41e532': 'candidateNumbers', '_0x504077': 'numberCounts', '_0x222b8e': 'periodDigit',
  '_0x5bd64e': 'item', '_0x9b264c': 'item', '_0x49bc4d': 'type', '_0x16e34b': 'number', '_0x276956': 'number',
  '_0x2a415d': 'a', '_0x5bfc30': 'b',
  '_0x4134ca': 'item', '_0xb81121': 'issue', '_0x568c29': 'number', '_0x3d5d45': 'type',
  '_0x2c1cde': 'response', '_0xc9e2ca': 'data', '_0x1733ad': 'list', '_0x4320bf': 'records',
  '_0x217af7': 'apiStatusEl', '_0x13aa3c': 'error', '_0x4fada1': 'apiStatusEl', '_0x392865': 'record',
  '_0x5d50d6': 'records', '_0x95ef26': 'market', '_0x7f5242': 'latest', '_0x4810d6': 'nextPeriod',
  '_0x1d0b19': 'typeMatched', '_0x173ddf': 'numberMatched', '_0x10422e': 'status',
  '_0x3c937e': 'market', '_0x996681': 'currentPredEl', '_0x348c08': 'periodLabel', '_0x5d1237': 'tableBodyEl',
  '_0x58eef2': 'waitingRow', '_0x513129': 'entry', '_0x4970a3': 'periodLabel', '_0x426f1f': 'badgeClass', '_0x3293c6': 'row',
  '_0x15af10': 'status', '_0x9e0d44': 'prediction', '_0x488612': 'resultNumber', '_0x209830': 'modalEl',
  '_0x97c650': 'modalBoxEl', '_0x44a8d3': 'titleEl', '_0x2d8e33': 'subEl', '_0x1ca142': 'predictedEl',
  '_0x4ff6e2': 'numEl', '_0x1e73ea': 'statusTextEl', '_0x376bf9': 'buttonEl',
  '_0x19345f': 'seconds', '_0x122897': 'remaining',
  '_0x60d493': 'market', '_0x27308f': 'market', '_0x47a637': 'periodLabel', '_0x169f70': 'signalText',
};
let cleanupHasSideEffect = null;
let cleanupCountReads = null;
function simplifyExpr(e) {
  if (!e || typeof e !== 'object') return e;
  if (Array.isArray(e)) return e.map(simplifyExpr);
  const out = {};
  for (const [k, v] of Object.entries(e))
    out[k] = (v && typeof v === 'object') ? simplifyExpr(v) : v;
  e = out;
  if (!e.t) return e;
  if (e.t === 'func') { e.body = cleanupStmts(e.body); return e; }
  if (e.t === 'un' && e.op === '!') {
    const a = e.a;
    if (a.t === 'un' && a.op === '!') {
      const inner = a.a;
      if (['bin', 'logical', 'cond'].includes(inner.t) || (inner.t === 'un' && inner.op === '!')) return inner;
      return e;
    }
    if (a.t === 'bin') {
      const inv = { '===': '!==', '!==': '===', '==': '!=', '!=': '==', '<': '>=', '>': '<=', '<=': '>', '>=': '<' };
      if (inv[a.op]) return { t: 'bin', op: inv[a.op], a: a.a, b: a.b };
    }
  }
  if (e.t === 'un' && e.op === '-' && e.a.t === 'un' && e.a.op === '-') return e.a.a;
  if (e.t === 'bin' && e.op === '-' && e.b.t === 'un' && e.b.op === '-')
    return { t: 'bin', op: '+', a: e.a, b: e.b.a };
  if (e.t === 'bin' && e.op === '-' && e.b.t === 'lit' && typeof e.b.v === 'number' && e.b.v < 0)
    return { t: 'bin', op: '+', a: e.a, b: { t: 'lit', v: -e.b.v } };
  if (e.t === 'bin' && e.op === '+' && e.b.t === 'lit' && typeof e.b.v === 'number' && e.b.v < 0)
    return { t: 'bin', op: '-', a: e.a, b: { t: 'lit', v: -e.b.v } };
  return e;
}
const isAssign = (s, name) => s.t === 'expr' && s.e.t === 'assignvar' && (name === undefined || s.e.name === name);
const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function cleanupStmts(stmts) {
  stmts = stmts.map(cleanupStmt);
  let changed = true;
  while (changed) {
    changed = false;
    const nw = [];
    let i = 0;
    while (i < stmts.length) {
      if (i + 2 <= stmts.length - 1) {
        const un = tryUnflatten(stmts, i);
        if (un) { nw.push(...un[0]); i = un[1]; changed = true; continue; }
      }
      if (i + 1 < stmts.length) {
        const fl = tryForLoop(stmts, i);
        if (fl) { nw.push(fl[0]); i = fl[1]; changed = true; continue; }
      }
      const s = stmts[i];
      if (s.t === 'if' && s.else.length && s.then.length &&
          ['return', 'throw', 'break', 'continue'].includes(s.then[s.then.length - 1].t)) {
        nw.push({ t: 'if', cond: s.cond, then: s.then, else: [] });
        nw.push(...s.else); i++; changed = true; continue;
      }
      nw.push(s); i++;
    }
    stmts = nw;
  }
  const out = [];
  for (const s of stmts) {
    out.push(s);
    if (['return', 'throw', 'break', 'continue'].includes(s.t)) break;
  }
  return out;
}
function tryUnflatten(stmts, i) {
  if (i + 2 >= stmts.length) return null;
  const [a, b, c] = [stmts[i], stmts[i + 1], stmts[i + 2]];
  if (!(isAssign(a) && isAssign(b) && c.t === 'while')) return null;
  const orderVar = a.e.name, idxVar = b.e.name;
  if (a.e.v.t !== 'array') return null;
  const order = [];
  for (const x of a.e.v.items) { if (x.t !== 'lit') return null; order.push(x.v); }
  if (!deepEq(b.e.v, { t: 'lit', v: 0 })) return null;
  if (!deepEq(c.cond, { t: 'lit', v: true })) return null;
  if (c.body.length !== 1 || c.body[0].t !== 'switch') return null;
  const sw = c.body[0], disc = sw.disc;
  if (!(disc.t === 'getelem' && deepEq(disc.o, { t: 'var', name: orderVar }) &&
        disc.k.t === 'postincvar' && disc.k.name === idxVar)) return null;
  const cases = new Map(sw.cases.map(cs => [cs.val, cs.body]));
  const result = [];
  for (const val of order) {
    if (!cases.has(val)) {
      let body = sw.default.filter(s => s.t !== 'break');
      body = body.filter(s => !(s.t === 'expr' && s.e.t === 'getelem'));
      result.push(...body);
      return [result, i + 3];
    }
    let body = cases.get(val).slice();
    if (body.length && body[body.length - 1].t === 'continue') body = body.slice(0, -1);
    result.push(...body);
    if (body.length && ['return', 'throw'].includes(body[body.length - 1].t)) return [result, i + 3];
  }
  return [result, i + 3];
}
function tryForLoop(stmts, i) {
  const a = stmts[i], w = stmts[i + 1];
  if (!isAssign(a) || w.t !== 'while') return null;
  if (deepEq(w.cond, { t: 'lit', v: true })) return null;
  const varName = a.e.name;
  const body = w.body.slice();
  if (!body.length) return null;
  const last = body[body.length - 1];
  let update = null;
  if (last.t === 'expr' && last.e.t === 'postincvar' && last.e.name === varName) update = last.e;
  else if (last.t === 'expr' && last.e.t === 'compound' && deepEq(last.e.target, { t: 'var', name: varName })) update = last.e;
  else if (isAssign(last, varName)) update = last.e;
  if (!update) return null;
  const reads = {};
  cleanupCountReads(stmts.slice(i + 2), reads);
  if ((reads[varName] || 0) > 0) return null;
  return [{ t: 'for', init_decl: { name: varName, init: a.e.v }, cond: w.cond, update, body: body.slice(0, -1) }, i + 2];
}
function cleanupStmt(s) {
  const t = s.t;
  if (t === 'expr') {
    let e = simplifyExpr(s.e);
    if (e.t === 'assigntemp') e = e.v;
    if (e.t === 'assignvar' && e.v.t === 'bin' && ['+', '-', '*', '/', '%'].includes(e.v.op)) {
      const binE = e.v;
      if (deepEq(binE.a, { t: 'var', name: e.name })) {
        if (deepEq(binE.b, { t: 'lit', v: 1 }) && (binE.op === '+' || binE.op === '-'))
          return { t: 'expr', e: { t: 'postincvar', name: e.name, delta: binE.op === '+' ? 1 : -1 } };
        return { t: 'expr', e: { t: 'compound', op: binE.op + '=', target: { t: 'var', name: e.name }, v: binE.b } };
      }
    }
    if (e.t === 'assignelem' && e.v.t === 'bin' && ['+', '-', '*', '/', '%'].includes(e.v.op)) {
      const binE = e.v;
      if (binE.a.t === 'getelem' && deepEq(binE.a.o, e.o) && deepEq(binE.a.k, e.k)) {
        if (!cleanupHasSideEffect(e.o) && !cleanupHasSideEffect(e.k))
          return { t: 'expr', e: { t: 'compound', op: binE.op + '=', target: { t: 'getelem', o: e.o, k: e.k }, v: binE.b } };
      }
    }
    return { t: 'expr', e };
  }
  if (t === 'return') return { t: 'return', v: s.v !== null ? simplifyExpr(s.v) : null };
  if (t === 'throw') return { t: 'throw', v: simplifyExpr(s.v) };
  if (t === 'vardecl') return { t: 'vardecl', name: s.name, init: s.init != null ? simplifyExpr(s.init) : null };
  if (t === 'if') {
    const cond = simplifyExpr(s.cond);
    const thenS = cleanupStmts(s.then), elseS = cleanupStmts(s.else);
    if (!elseS.length && thenS.length === 1 && thenS[0].t === 'if' && !thenS[0].else.length)
      return { t: 'if', cond: { t: 'logical', op: '&&', a: cond, b: thenS[0].cond }, then: thenS[0].then, else: [] };
    return { t: 'if', cond, then: thenS, else: elseS };
  }
  if (t === 'while') {
    let cond = simplifyExpr(s.cond);
    let body = cleanupStmts(s.body);
    if (deepEq(cond, { t: 'lit', v: true }) && body.length && body[0].t === 'if' && !body[0].else.length &&
        body[0].then.length === 1 && body[0].then[0].t === 'break') {
      const inner = body[0].cond;
      if (inner.t === 'un' && inner.op === '!') {
        const a = inner.a;
        if (a.t === 'bin' && ['<', '>', '<=', '>=', '===', '!=='].includes(a.op)) {
          const inv = { '<': '>=', '>': '<=', '<=': '>', '>=': '<', '===': '!==', '!==': '===' };
          cond = { t: 'bin', op: inv[a.op], a: a.a, b: a.b };
        } else cond = simplifyExpr(a);
        body = body.slice(1);
      }
    }
    if (deepEq(cond, { t: 'lit', v: true })) {
      const conds = [];
      while (body.length && body[0].t === 'if' && !body[0].else.length &&
             body[0].then.length === 1 && body[0].then[0].t === 'break') {
        conds.push(simplifyExpr({ t: 'un', op: '!', a: body[0].cond }));
        body = body.slice(1);
      }
      if (conds.length) {
        cond = conds[0];
        for (const c of conds.slice(1)) cond = { t: 'logical', op: '&&', a: cond, b: c };
      }
    }
    if (body.length && body[body.length - 1].t === 'continue') body = body.slice(0, -1);
    return { t: 'while', cond, body };
  }
  if (t === 'switch') return {
    t: 'switch', disc: simplifyExpr(s.disc),
    cases: s.cases.map(c => ({ val: c.val, body: cleanupStmts(c.body) })),
    default: cleanupStmts(s.default),
  };
  if (t === 'try') return { t: 'try', body: cleanupStmts(s.body), catch: cleanupStmts(s.catch) };
  if (t === 'funcdecl') return { t: 'funcdecl', func: simplifyExpr(s.func) };
  return s;
}
function pruneAndDeclare(prog) {
  function processFunc(nodeIn) {
    const node = { ...nodeIn };
    let body = node.body.map(processStmtExprs);
    body = cleanupStmts(body);
    while (body.length && body[body.length - 1].t === 'return' &&
           (body[body.length - 1].v === null || body[body.length - 1].v.t === 'undef'))
      body = body.slice(0, -1);
    const declared = [];
    for (const d of node.declared || [])
      if (!node.params.includes(d) && !declared.includes(d)) declared.push(d);
    const converted = new Set(), seenRead = new Set();
    const noteReads = x => {
      if (x && typeof x === 'object') {
        if (Array.isArray(x)) { x.forEach(noteReads); return; }
        if (x.t === 'var' || x.t === 'postincvar') seenRead.add(x.name);
        if (x.t === 'func') return;
        for (const v of Object.values(x)) noteReads(v);
      }
    };
    function convertStmts(stmts) {
      const out = [];
      for (const s0 of stmts) {
        if (isAssign(s0) && declared.includes(s0.e.name) && !converted.has(s0.e.name) &&
            !seenRead.has(s0.e.name) &&
            !(s0.e.v && s0.e.v.t === 'var' && s0.e.v.name === '__error')) {
          converted.add(s0.e.name);
          noteReads(s0.e.v);
          out.push({ t: 'vardecl', name: s0.e.name, init: s0.e.v });
          continue;
        }
        if (s0.t === 'for' && s0.init_decl && declared.includes(s0.init_decl.name))
          converted.add(s0.init_decl.name);
        const s = { ...s0 };
        for (const key of ['then', 'else', 'body', 'catch', 'default']) {
          if (Array.isArray(s[key])) {
            for (const ck of ['cond', 'disc']) if (s[ck]) noteReads(s[ck]);
            s[key] = convertStmts(s[key]);
          }
        }
        if (s.t === 'switch')
          s.cases = s.cases.map(c => ({ val: c.val, body: convertStmts(c.body) }));
        const rest = {};
        for (const [k, v] of Object.entries(s))
          if (!['then', 'else', 'body', 'catch', 'default', 'cases'].includes(k)) rest[k] = v;
        noteReads(rest);
        out.push(s);
      }
      return out;
    }
    body = convertStmts(body);
    const used = new Set();
    const collect = x => {
      if (x && typeof x === 'object') {
        if (Array.isArray(x)) { x.forEach(collect); return; }
        if (['var', 'assignvar', 'postincvar'].includes(x.t)) used.add(x.name);
        if (x.t === 'for' && x.init_decl) used.add(x.init_decl.name);
        for (const v of Object.values(x)) collect(v);
      }
    };
    collect(body);
    node.declared = declared.filter(d => !converted.has(d) && used.has(d));
    node.body = body;
    return node;
  }
  function processStmtExprs(s) {
    if (!s || typeof s !== 'object') return s;
    const out = { ...s };
    for (const [k, v] of Object.entries(out)) {
      if (['then', 'else', 'body', 'catch', 'default'].includes(k) && Array.isArray(v))
        out[k] = v.map(processStmtExprs);
      else if (k === 'cases')
        out[k] = v.map(c => ({ val: c.val, body: c.body.map(processStmtExprs) }));
      else if (v && typeof v === 'object' && !Array.isArray(v))
        out[k] = processExpr(v);
      else if (Array.isArray(v))
        out[k] = v.map(x => (x && typeof x === 'object') ? processExpr(x) : x);
    }
    return out;
  }
  function processExpr(e) {
    if (e && typeof e === 'object') {
      if (Array.isArray(e)) return e.map(processExpr);
      if (e.t === 'func') {
        const node = {};
        for (const [k, v] of Object.entries(e)) node[k] = k !== 'body' ? processExpr(v) : v;
        return processFunc(node);
      }
      const out = {};
      for (const [k, v] of Object.entries(e)) out[k] = processExpr(v);
      return out;
    }
    return e;
  }
  const body = [];
  const declared = prog.declared.slice();
  const converted = new Set();
  for (const s of cleanupStmts(prog.body)) {
    const s2 = { ...s };
    if (s2.t === 'expr') s2.e = processExpr(s2.e);
    else if ((s2.t === 'return' || s2.t === 'throw') && s2.v !== null) s2.v = processExpr(s2.v);
    if (isAssign(s2) && declared.includes(s2.e.name)) {
      const name = s2.e.name, rhs = s2.e.v;
      converted.add(name);
      if (rhs.t === 'func' && !rhs.arrow) {
        body.push({ t: 'funcdecl', func: { ...rhs, name } });
        continue;
      }
      body.push({ t: 'vardecl', name, init: rhs });
      continue;
    }
    body.push(s2);
  }
  return {
    ...prog, body,
    declared: declared.filter(d => !converted.has(d) && !d.startsWith('_0x')),
  };
}
function rename(prog) {
  let counter = 0;
  const fallback = new Map();
  const newName = old => {
    if (RENAME[old]) return RENAME[old];
    if (/^(_0x|_jk_|_fk_|\$dp\$)/.test(old)) {
      if (!fallback.has(old)) fallback.set(old, 'value' + (++counter));
      return fallback.get(old);
    }
    return old;
  };
  const rec = x => {
    if (x && typeof x === 'object') {
      if (Array.isArray(x)) return x.map(rec);
      const out = { ...x };
      if (['var', 'assignvar', 'postincvar', 'preincvar', 'vardecl'].includes(out.t)) out.name = newName(out.name);
      if (out.t === 'getprop') out.name = newName(out.name);
      if (out.t === 'object') out.pairs = out.pairs.map(([k, v]) =>
        [k && k.t === 'lit' && typeof k.v === 'string' ? { ...k, v: newName(k.v) } : k, v]);
      if (out.t === 'func') {
        out.params = out.params.map(newName);
        out.declared = (out.declared || []).map(newName);
        if (out.name) out.name = newName(out.name); // funcdecl name
      }
      if (out.t === 'for' && out.init_decl)
        out.init_decl = { ...out.init_decl, name: newName(out.init_decl.name) };
      for (const [k, v] of Object.entries(out)) out[k] = rec(v);
      return out;
    }
    return x;
  };
  prog = rec(prog);
  prog.declared = prog.declared.map(newName);
  return prog;
}
function cleanup(prog, hasSideEffect, countReads) {
  cleanupHasSideEffect = hasSideEffect;
  cleanupCountReads = countReads;
  return rename(pruneAndDeclare(prog));
}
// ---------- driver: VM program -> readable JS ----------
function decompileProgram(P, oracleQuery) {
  ORACLE.clear(); ORACLE_NONPRIM.clear();
  // Region structuring can emit continue/break outside any loop when
  // a jump target is misread as a loop head (2026-12-28 Dhiraj update
  // guard clause). A stray continue/break is a jump to the function
  // exit in these shapes, so emit return instead of illegal JS.
  const sanitizeFlow = (node, loopDepth, breakDepth) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) sanitizeFlow(x, loopDepth, breakDepth); return; }
    if (node.t === 'continue' && loopDepth === 0) { node.t = 'return'; node.v = null; return; }
    if (node.t === 'break' && breakDepth === 0) { node.t = 'return'; node.v = null; return; }
    if (node.t === 'func') { sanitizeFlow(node.body, 0, 0); return; }
    const isLoop = ['while', 'for', 'forin', 'forof', 'dowhile'].includes(node.t);
    const cl = loopDepth + (isLoop ? 1 : 0);
    const cb = breakDepth + ((isLoop || node.t === 'switch') ? 1 : 0);
    for (const v of Object.values(node)) sanitizeFlow(v, cl, cb);
  };
  let prog = buildProgram(P, liftFunction);
  sanitizeFlow(prog.body, 0, 0);
  const liftedCode = new Gen().program(prog);
  ORACLE_ALLOWED.clear();
  for (const s of prog.body) {
    if (s.t === 'expr' && s.e.t === 'assignvar' && s.e.v.t === 'func' && /^_0x/.test(s.e.name)) ORACLE_ALLOWED.add(s.e.name);
  }
  let code = liftedCode, iterations = 0;
  for (let iteration = 0; iteration < 6; iteration++) {
    iterations++;
    ORACLE_NEEDED.clear();
    PURE_MEMO.clear();
    prog = buildProgram(P, liftFunction);
    const prog2 = cleanup(eliminateDead(deobfuscatePass(prog, hasSideEffect), hasSideEffect), hasSideEffect, countReads);
    sanitizeFlow(prog2.body, 0, 0);
    code = new Gen().program(prog2);
    if (process.argv[5]) fs.writeFileSync(process.argv[5] + '/iter' + iteration + '.js', code);
    const fresh = [...ORACLE_NEEDED.entries()].filter(([k]) => !ORACLE.has(k));
    if (!fresh.length) break;
    const answers = oracleQuery(liftedCode, fresh.map(([, v]) => v));
    let added = 0;
    fresh.forEach(([k], i) => {
      const ans = answers[i];
      if (['string', 'number', 'boolean'].includes(typeof ans)) { ORACLE.set(k, ans); added++; }
      else ORACLE_NONPRIM.add(k); // do not fold to undefined (array fn!)
    });
    if (!added && iteration > 0) break;
  }
  const fnWarnings = Object.values(prog.fnNodes || {}).flatMap(n => n.warnings || []);
  const fnUnvisited = Object.values(prog.fnNodes || {}).flatMap(n => n.unvisited || []);
  return {
    code, liftedCode, iterations,
    oraclePairs: ORACLE.size,
    warnings: [...(prog.warnings || []), ...fnWarnings],
    unvisited: [...(prog.unvisited || []), ...fnUnvisited],
    fnCount: P.functions.length,
    fnInlined: Object.keys(prog.fnNodes || {}).length,
  };
}

// ---------- Layer 2 JS decode: VM program extraction ----------
function discoverVmInternals(code) {
  const ID = '\\$[A-Za-z][0-9a-f]{8}';
  const out = {};
  const mainRun = code.match(new RegExp('(' + ID + ')\\((' + ID + ')\\);\\s*\\}\\)\\(\\);?\\s*$'));
  if (!mainRun) return { error: 'main VM run call not found' };
  out.dispatcher = mainRun[1];
  const ctxVar = mainRun[2];
  out.ctxVar = ctxVar;
  const assignRe = new RegExp(ctxVar.replace('$', '\\$') + '\\[' + ID + '\\]=([^;]+);', 'g');
  const vals = [...code.matchAll(assignRe)].map(m => m[1].trim());
  if (vals.length < 4) return { error: 'ctx assignments not found' };
  out.mainBC = vals[2]; out.mainConsts = vals[3];
  const idRe = new RegExp('^' + ID + '$');
  if (!idRe.test(out.mainBC) || !idRe.test(out.mainConsts)) return { error: 'main bytecode/consts vars not identifiers' };
  const concats = [...code.matchAll(new RegExp('(' + ID + ')=\\[\\]\\.concat\\(', 'g'))].map(m => m[1]);
  out.functions = concats.find(v => v !== out.mainBC && v !== out.mainConsts);
  if (!out.functions) return { error: 'function table var not found' };
  const dispIdx = code.indexOf('function ' + out.dispatcher + '(');
  if (dispIdx < 0) return { error: 'dispatcher definition not found' };
  const dispBody = code.slice(dispIdx, dispIdx + 4000);
  const sMatches = [...dispBody.matchAll(new RegExp('\\(\\((' + ID + ')\\+_C\\[[^\\]]+\\]\\*1000\\+7\\)\\|0\\):\\1', 'g'))].map(m => m[1]);
  if (sMatches.length < 2) return { error: 'bytecode/const seed vars not found' };
  out.Smain = sMatches[0]; out.Sconst = sMatches[1];
  const decCall = dispBody.match(new RegExp('(' + ID + ')\\(_C\\[[^\\]]+\\],_C\\[[^\\]]+\\],(' + ID + '),(' + ID + '),_C\\[[^\\]]+\\]\\)'));
  if (!decCall) return { error: 'bytecode key vars not found' };
  out.byteDecode = decCall[1]; out.KEY8 = decCall[2]; out.M = decCall[3];
  // Bytecode keystream stride varies per file (RAJPUT/SHOUROV: i*5;
  // third sample: i*7). Derive it from the keystream helper reached via
  // the byte-decode function: `function $d(arr,p,K,M,S){return arr[p]^
  // $k(p,K,M,S);}` + `function $k(i,K,M,S){return (K[i%K.length]^
  // ((M+i*<stride>+S)&0xff))&0xff;}` (param names read, not assumed).
  out.stride = 5;
  const bdDef = code.match(new RegExp('function ' + out.byteDecode.replace('$', '\\$') +
    '\\((\\w+),(\\w+),(\\w+),(\\w+),(\\w+)\\)\\{return \\1\\[\\2\\]\\^(' + ID + ')\\(\\2,\\3,\\4,\\5\\);\\}'));
  if (bdDef) {
    const ksDef = code.match(new RegExp('function ' + bdDef[6].replace('$', '\\$') +
      '\\((\\w+),(\\w+),(\\w+),(\\w+)\\)\\{return \\(\\2\\[\\1%\\2\\.length\\]\\^\\(\\(\\3\\+\\1\\*(\\d+)\\+\\4\\)&0xff\\)\\)&0xff;\\}'));
    if (ksDef) out.stride = +ksDef[5];
  }
  const tableM = dispBody.match(new RegExp('=(' + ID + ')\\[\\(\\(\\('));
  if (!tableM) return { error: 'handler table var not found' };
  out.handlerTable = tableM[1];
  const mapM = code.match(new RegExp(out.handlerTable.replace('$', '\\$') + '\\[\\(\\(\\((' + ID + ')\\['));
  if (!mapM) return { error: 'opcode map var not found' };
  out.opcodeMap = mapM[1];
  const dc = code.match(new RegExp('function (' + ID + ')\\((\\w+),(\\w+),(\\w+)\\)\\{var \\w+=\\[\\];for\\(var \\w+=0;\\w+<\\2\\.length'));
  if (!dc) return { error: 'constant decoder function not found' };
  out.decodeConst = dc[1];
  // Function-table slot layout is permuted per file (RAJPUT: isArrow=0,
  // name=1, consts=2, fnIndex=3, isAsync=4, bytecode=5, params=6;
  // third sample: isArrow=0, bytecode=1, name=2, params=3, consts=4,
  // fnIndex=5, isAsync=6 — reading isAsync from the consts slot made
  // every lifted function async). The closure creator reads the slots
  // in a fixed semantic order via fp[<slotVar>]: params, bytecode,
  // consts, isArrow (?capturedThis:this), fnIndex, name, isAsync.
  // Collect those slot vars in order; their numeric values are dumped
  // at runtime with the VM internals (authoritative, no static guess).
  const pmIdx = code.search(/var pm=fp\[\$[A-Za-z][0-9a-f]{8}\];/);
  if (pmIdx >= 0) {
    const seen = [];
    for (const m of code.slice(pmIdx, pmIdx + 3500).matchAll(new RegExp('fp\\[(' + ID + ')\\]', 'g')))
      if (!seen.includes(m[1])) seen.push(m[1]);
    if (seen.length >= 7) out.fnSlotVars = seen.slice(0, 7);
  }
  for (const m of code.matchAll(/\[((?:\d+,){30,}\d+)\]/g)) {
    const v = m[1].split(',').map(Number);
    if (v.length >= 40 && v.length <= 70 && v.every(x => x < 119) && new Set(v).size === v.length) {
      out.operandOps = v; break;
    }
  }
  if (!out.operandOps) return { error: 'operand opcode list not found' };
  return out;
}
// ---------- per-file ISA classification ----------
// The compiler permutes opcode semantics per file (RAJPUT: logical op ==
// canonical op below; second sample: logical 33=NOP, 44=push-string,
// 49=declareVar, ...) and varies operand encoding (RAJPUT: u16 BE;
// second sample: u16 LE with each byte XOR 11) and handler assignment
// shape. So semantics are derived from the handler bodies in THIS file,
// never assumed. Canonical numbering = RAJPUT handler table (the lifter
// implements canonical ops). Classification is by normalized body shape
// ($-identifiers and string literals blanked); equivalent variants
// (b>a for a<b, !(a!=b) for a==b) map to the same canonical op.
const BIN_CANON = { '+': 43, '-': 19, '*': 91, '/': 11, '%': 56, '**': 74, '<': 52, '>': 117, '<=': 6, '>=': 40, '==': 4, '!=': 23, '===': 100, '!==': 22, '&': 12, '|': 80, '^': 72, '<<': 90, '>>': 18, '>>>': 26, 'in': 115, 'instanceof': 118 };
const COMPOUND_ELEM_CANON = { '+': 49, '-': 94, '*': 38, '/': 77, '%': 101, '**': 111, '<<': 82, '>>': 99, '>>>': 15, '&': 25, '|': 65, '^': 44 };
const COMPOUND_PROP_CANON = { '+': 113, '-': 105, '*': 97, '/': 47, '%': 81, '**': 93, '<<': 71, '>>': 96, '>>>': 103, '&': 85, '|': 28, '^': 108 };
const FLIP_OP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '==': '==', '!=': '!=', '===': '===', '!==': '!==' };
const NEG_OP = { '==': '!=', '!=': '==', '===': '!==', '!==': '===' };
function classifyHandlerBody(raw) {
  const s = raw.replace(/\$[A-Za-z][0-9a-f]{8}/g, '$').replace(/"[^"]*"/g, '"S"').replace(/\s+/g, '');
  const has = x => s.includes(x);
  if (s === '_C[$]++;') return 106;
  if (s === '_C[$]+=3;') return 68;
  if (s.startsWith('throw')) return 59;
  if (has('.resolve(v).then')) return 107;
  if (has('varpat=')) return 79;
  if (has('parts.length') && has('vals=')) return 27;
  if (has('Symbol.iterator')) return 32;
  if (has('varkeys=[]')) return 13;
  if (has('_fr[')) return 61;
  if (s.startsWith('_C[$].pop();')) return 35;
  if (s === '_C[$]=true;') return 45;
  if (has('length>0?') && has('=true;')) return 114;
  if (has('length-1];if(!c){_C[$]=')) return 0;
  if (has('length-1];if(c!=null){_C[$]=')) return 70;
  if (has('length-1];if(c){_C[$]=')) return 16;
  if (s.startsWith('varc=$($,_C[$]);if(c){_C[$]=')) return 21;
  if (s.startsWith('varc=$($,_C[$]);if(!c){_C[$]=')) return 109;
  if (s.startsWith('_C[$]=(')) return 112;
  if (has('varfn=$($[fi]')) return 51;
  if (has('varidx=_C[$][_C[$].length-1]')) return 14;
  if (has('while(s)') && has('typeofv')) return 29;
  if (has('while(s)') && has('delete')) return 34;
  if (has('deleteo[k]')) return 1;
  if (has('length-n*2')) return 9;
  if (has('.$===true')) { // spread-expanding array/call/method/new
    if (has('varm=$($,_C[$]),o=')) return 78;
    if (has('undefined,ar')) return 89;
    if (has('$(f,ar)')) return 17;
    return 86;
  }
  if (has('varar=$($,_C[$],_C[$].length-n,n)')) {
    if (has('varm=$($,_C[$]),o=')) return 31;
    if (has('undefined,ar')) return 10;
    if (has('$(f,ar)')) return 95;
  }
  let m = s.match(/varnv=o\[k\](\*\*|>>>|<<|>>|[+\-*\/%&|^])v;o\[k\]=nv/);
  if (m) return COMPOUND_ELEM_CANON[m[1]];
  m = s.match(/varnv=o\[n\](\*\*|>>>|<<|>>|[+\-*\/%&|^])v;o\[n\]=nv/);
  if (m) return COMPOUND_PROP_CANON[m[1]];
  if (has('varov=$(_C[$],n,$);varnv=ov+(1)')) return has('$($,_C[$],ov)') ? 60 : 73;
  if (has('varov=$(_C[$],n,$);varnv=ov+(-1)')) return has('$($,_C[$],ov)') ? 92 : 83;
  if (has('varov=o[n];o[n]=ov+1')) return 54;
  if (has('varov=o[n];o[n]=ov-1')) return 75;
  if (has('varnv=o[n]+1;o[n]=nv')) return 67;
  if (has('varnv=o[n]-1;o[n]=nv')) return 36;
  if (has('varov=o[k];o[k]=ov+1')) return 2;
  if (has('varov=o[k];o[k]=ov-1')) return 8;
  if (has('varnv=o[k]+1;o[k]=nv')) return 104;
  if (has('varnv=o[k]-1;o[k]=nv')) return 76;
  if (has('o[n]=v;$($,_C[$],v)')) return 55;
  if (has('$($,_C[$],o[n])')) return 69;
  if (has('o[k]=v;$($,_C[$],v)')) return 66;
  if (has('$($,_C[$],o[k])')) return 110;
  if (has('$(_C[$],n,v,$);$($,_C[$],v)')) return 3;
  if (has('$($,_C[$],$(_C[$],n,$))')) return 41;
  if (has('$(_C[$],n);_C[$]+=3')) return 46;
  if (has('vars=$(_C[$][i],i,_C[$]);if(!$)')) return 33;
  if (has('vars=$(_C[$][i],i,_C[$]);$($,_C[$],s)')) return 88;
  if (has('vars=$(_C[$][i],i,_C[$]);$($,_C[$],$(s))')) return 53;
  if (s.startsWith('$($,_C[$]);$($,_C[$],undefined)')) return 84;
  if (has('$($,_C[$],undefined)')) return 20;
  if (has('$($,_C[$],true)')) return 30;
  if (has('$($,_C[$],false)')) return 58;
  if (has('$($,_C[$],null)')) return 63;
  if (has('$($,_C[$],_C[$][_C[$].length-1])')) return 57;
  if (has('$($,_C[$],_C[$][_C[$].length-2])')) return 7;
  if (has('{$:true,v:a}')) return 64;
  if (s.startsWith('vara=$($,_C[$]),b=$($,_C[$]);$($,_C[$],a);$($,_C[$],b);')) return 116;
  if (s === '$($,_C[$]);_C[$]++;') return 98;
  if (has('$($,_C[$],_C[$]);')) return 5;
  if (s === '$($,_C[$],$);_C[$]++;') return 24;
  if (has('$($,_C[$],!$($,_C[$]))')) return 39;
  if (has('$($,_C[$],~$($,_C[$]))')) return 62;
  if (has('$($,_C[$],-$($,_C[$]))')) return 102;
  if (has('$($,_C[$],+$($,_C[$]))')) return 50;
  if (has('typeofv')) return 42;
  m = s.match(/varb=\$\(\$,_C\[\$\]\),a=\$\(\$,_C\[\$\]\);\$\(\$,_C\[\$\],(!?)\(?([ab])(\*\*|>>>|<<|>>|===|!==|==|!=|<=|>=|instanceof|in|[+\-*\/%&|^<>])([ab])\)?\);/);
  if (m) {
    let [, neg, lhs, op, rhs] = m;
    if (lhs === 'b' && rhs === 'a') { if (!(op in FLIP_OP)) return -1; op = FLIP_OP[op]; }
    if (neg) { if (!(op in NEG_OP)) return -1; op = NEG_OP[op]; }
    return BIN_CANON[op] ?? -1;
  }
  return -1;
}
function extractIsa(code) {
  const ID = '\\$[A-Za-z][0-9a-f]{8}';
  // Handler assignment shapes seen: direct `TABLE[idx]=function(_C){…}`,
  // named/parenthesized variants, and (third sample) an IIFE factory
  // `TABLE[idx]=(function(){return function(_C){…};})();` — the inner
  // function is the handler, so match through the factory wrapper.
  const re = new RegExp(ID + '\\[\\(\\(\\(?' + ID + '\\[(\\d+)\\]\\^' + ID + '\\)\\*' + ID + '\\)&0xFF\\)\\]=' +
    '(?:\\(function\\s*(?:' + ID + ')?\\(\\)\\{return\\s+function\\s*(?:' + ID + ')?\\(_C\\)\\{' +
    '|\\(?function\\s*(?:' + ID + ')?\\(_C\\)\\{)', 'g');
  const map = {}, unclassified = [];
  let operand = null;
  for (const m of code.matchAll(re)) {
    const logical = +m[1];
    // brace-match the handler body (strings may contain braces)
    let i = m.index + m[0].length, depth = 1, inStr = null;
    for (; i < code.length && depth > 0; i++) {
      const ch = code[i];
      if (inStr) { if (ch === '\\') i++; else if (ch === inStr) inStr = null; }
      else if (ch === '"' || ch === "'") inStr = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    const body = code.slice(m.index + m[0].length, i - 1);
    const canon = classifyHandlerBody(body);
    if (canon < 0) unclassified.push(logical); else map[logical] = canon;
    if (!operand && body.includes('+1,')) {
      // operand encoding: which byte is shifted <<8, per-byte XOR
      const norm = body.replace(/\$[A-Za-z][0-9a-f]{8}/g, '$').replace(/\s+/g, '');
      const seg = norm.slice(0, norm.indexOf(';'));
      const info = {};
      for (const mm of seg.matchAll(/\+([12]),\$,\$,_C\[\$\]\)(?:\^(\d+))?\)?(<<8)?/g))
        info[mm[1]] = { xor: mm[2] ? +mm[2] : 0, hi: !!mm[3] };
      if (info[1] && info[2] && info[1].hi !== info[2].hi)
        operand = { hiOffset: info[1].hi ? 1 : 2, xor1: info[1].xor, xor2: info[2].xor };
    }
  }
  return { map, unclassified, operand: operand || { hiOffset: 1, xor1: 0, xor2: 0 },
    handlerCount: Object.keys(map).length + unclassified.length };
}
function parseVmProgram(d, operandOps, isa, stride) {
  const OPERAND_OPS = new Set(operandOps);
  const inv = {};
  d.opcodeMap.forEach((b, logical) => { inv[b] = logical; });
  const decByte = (arr, i, S) => (arr[i] ^ d.KEY8[i % d.KEY8.length] ^ ((d.M + i * stride + S) & 0xff)) & 0xff;
  const regexLogical = Object.keys(isa.map).find(k => isa.map[k] === 79);
  const readOperand = (plain, pc) => {
    const b1 = plain[pc + 1] ^ isa.operand.xor1, b2 = plain[pc + 2] ^ isa.operand.xor2;
    return isa.operand.hiOffset === 1 ? (b1 << 8) | b2 : (b2 << 8) | b1;
  };
  function parseBC(arr, S) {
    const plain = arr.map((_, i) => decByte(arr, i, S));
    const instrs = []; let pc = 0, ok = true;
    while (pc < plain.length) {
      const logical = inv[plain[pc]];
      if (logical === undefined || isa.map[logical] === undefined) {
        ok = false; instrs.push({ pc, op: -1, raw: plain[pc] }); pc++; continue;
      }
      const op = isa.map[logical]; // canonical op for the lifter
      if (logical === +regexLogical) {
        instrs.push({ pc, op, operand: readOperand(plain, pc),
          operand2: readOperand(plain, pc + 3) });
        pc += 6;
      } else if (OPERAND_OPS.has(logical)) {
        instrs.push({ pc, op, operand: readOperand(plain, pc) });
        pc += 3;
      } else { instrs.push({ pc, op }); pc += 1; }
    }
    return { plain, instrs, parseOk: ok && pc === plain.length };
  }
  const decConsts = (consts, sConst) => consts.map((c, i) => Array.isArray(c) ? d.decodeConst(c, i, sConst) : c);
  // Function-table slot layout varies per file (RAJPUT: consts=2,
  // params=6; second sample: params=2, consts=6). Detect by shape with
  // a majority vote over functions where the slots are unambiguous:
  // consts = array of byte-arrays, params = array of strings,
  // bytecode = longest array of numbers.
  const votes = { consts: {}, params: {}, bytecode: {} };
  const isArrOf = (v, t) => Array.isArray(v) && v.length > 0 && v.every(x => t === 'array' ? Array.isArray(x) : typeof x === t);
  for (const f of d.functions) {
    f.forEach((v, i) => {
      if (isArrOf(v, 'array')) votes.consts[i] = (votes.consts[i] || 0) + 1;
      if (isArrOf(v, 'string')) votes.params[i] = (votes.params[i] || 0) + 1;
      if (isArrOf(v, 'number')) votes.bytecode[i] = (votes.bytecode[i] || 0) + 1;
    });
  }
  const pick = o => +Object.entries(o).sort((a, b) => b[1] - a[1])[0][0];
  // Preferred: slot indices dumped from the closure creator's fp[...]
  // vars, in semantic order [params, bytecode, consts, isArrow,
  // fnIndex, name, isAsync]. Shape vote is only a fallback.
  const layout = (Array.isArray(d.fnSlots) && d.fnSlots.length === 7 &&
      d.fnSlots.every(v => Number.isInteger(v) && v >= 0 && v < 7) &&
      new Set(d.fnSlots).size === 7)
    ? { params: d.fnSlots[0], bytecode: d.fnSlots[1], consts: d.fnSlots[2],
        isArrow: d.fnSlots[3], fnIndex: d.fnSlots[4], name: d.fnSlots[5], isAsync: d.fnSlots[6] }
    : { consts: pick(votes.consts), params: pick(votes.params), bytecode: pick(votes.bytecode),
        isArrow: 0, name: 1, fnIndex: 3, isAsync: 4 };
  const program = {
    main: { consts: decConsts(d.constants, d.Sconst), ...parseBC(d.mainBC, d.Smain) },
    functions: d.functions.map((f, fi) => ({
      fi, isArrow: f[layout.isArrow], name: f[layout.name], fnIndex: f[layout.fnIndex],
      isAsync: f[layout.isAsync], params: f[layout.params],
      consts: decConsts(f[layout.consts], (d.Sconst + fi * 1000 + 7) | 0),
      ...parseBC(f[layout.bytecode], (d.Smain + fi * 1000 + 7) | 0),
    })),
    layout,
  };
  const bad = [program.main, ...program.functions].filter(x => !x.parseOk).length;
  if (bad) return { ok: false, reason: 'bytecode parse failed for ' + bad + ' functions' };
  return { ok: true, program };
}
function makeCaptureSandbox(captured) {
  // Rich-enough fake browser: lifted/readable app code runs its init
  // (DOM writes, listeners, timers) in here. Stubs must not throw on
  // ordinary app init (second sample: document.body.appendChild).
  // captured.html collects insertAdjacentHTML payloads (loader peel).
  const capEl = tag => {
    const el = makeElement(String(tag || 'div'));
    el.insertAdjacentHTML = (pos, html) => { captured.html.push({ pos: String(pos), html: String(html) }); };
    return el;
  };
  const capBody = capEl('body'), capHead = capEl('head'), capHtml = capEl('html');
  captured.body = capBody; captured.head = capHead;
  const storage = () => { const m = new Map(); return {
    getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k), clear: () => m.clear(), key: i => [...m.keys()][i] ?? null,
    get length() { return m.size; } }; };
  const elFor = id => { if (!byId.has(id)) byId.set(id, makeElement('div', { id })); return byId.get(id); };
  const sb = {
    console: { log() {}, error() {}, warn() {} },
    setInterval: () => 0, setTimeout: () => 0, clearInterval: () => {}, clearTimeout: () => {},
    requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
    document: {
      addEventListener: () => {}, removeEventListener: () => {},
      body: capBody, head: capHead, documentElement: capHtml, title: '',
      cookie: '', readyState: 'complete', hidden: false, visibilityState: 'visible',
      getElementById: id => elFor(String(id)),
      querySelector: sel => (typeof sel === 'string' && sel.startsWith('#')) ? elFor(sel.slice(1)) : capEl('div'),
      querySelectorAll: () => [], getElementsByTagName: () => [], getElementsByClassName: () => [],
      createElement: tag => capEl(tag),
      createTextNode: t => ({ nodeType: 3, textContent: String(t) }),
      createDocumentFragment: () => capEl('div'),
    },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      language: 'en-US', languages: ['en-US'], platform: 'Win32', webdriver: false,
      clipboard: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } },
    location: { href: 'https://example.com/index.html', protocol: 'https:', host: 'example.com',
      hostname: 'example.com', pathname: '/index.html', search: '', hash: '', origin: 'https://example.com',
      reload() {}, replace() {}, assign() {} },
    history: { pushState() {}, replaceState() {}, back() {}, forward() {} },
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1040, colorDepth: 24, pixelDepth: 24 },
    innerWidth: 1920, innerHeight: 969, outerWidth: 1920, outerHeight: 1040, devicePixelRatio: 1,
    localStorage: storage(), sessionStorage: storage(),
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    getComputedStyle: () => new Proxy({}, { get: () => '' }),
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} unobserve() {} },
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    Image: class { constructor() { this.style = {}; } },
    Audio: class { play() { return Promise.resolve(); } pause() {} },
    URL, Blob: class {}, Worker: class { postMessage() {} terminate() {} },
    WebSocket: class { send() {} close() {} },
    XMLHttpRequest: class { open() {} send() {} setRequestHeader() {} },
    crypto: require('crypto').webcrypto, performance: { now: () => Date.now() },
    fetch: () => Promise.reject(new Error('network disabled')),
    alert: () => {}, prompt: () => null, confirm: () => false,
    atob, btoa, TextEncoder, TextDecoder,
  };
  sb.window = sb; sb.globalThis = sb; sb.self = sb; sb.top = sb; sb.parent = sb;
  return sb;
}
function oracleQueryLifted(liftedCode, pairs) {
  const sb = makeCaptureSandbox({ html: [] });
  const octx = vm.createContext(sb);
  try {
    new vm.Script(liftedCode, { filename: 'https://example.com/lifted.js' }).runInContext(octx, { timeout: 5000 });
  } catch (_) { /* decoder globals may still be defined; answer what we can */ }
  return pairs.map(([name, ...args]) => {
    try {
      if (typeof sb[name] !== 'function') return undefined;
      return sb[name](...args);
    } catch (_) { return undefined; }
  });
}
// Loader-layer peel: some apps are a chunk-array + atob/XOR loader that
// injects the real CSS/HTML/JS at runtime (second sample: _c/_b/_j
// payloads). Execute the readable loader in the capture sandbox and
// assemble the final page from what it injects. Guarded by loader
// markers + substantial captured payloads so ordinary apps (RAJPUT)
// are never peeled.
function peelLoaderLayer(page, cand, readableCode) {
  if (!/\batob\s*\(/.test(readableCode) || !/insertAdjacentHTML/.test(readableCode) ||
      !/createElement\(["'](?:style|script)["']\)/.test(readableCode) ||
      !/\.join\(["']["']\)/.test(readableCode)) return null;
  const captured = { html: [] };
  const sb = makeCaptureSandbox(captured);
  try {
    new vm.Script(readableCode, { filename: 'https://example.com/loader.js' })
      .runInContext(vm.createContext(sb), { timeout: 5000 });
  } catch (_) { return null; }
  const kids = el => (el && el.children) || [];
  const styles = kids(captured.head).filter(e => e.tagName === 'STYLE').map(e => e.textContent);
  const scripts = [...kids(captured.head), ...kids(captured.body)]
    .filter(e => e.tagName === 'SCRIPT').map(e => e.textContent);
  const htmlTotal = captured.html.reduce((a, h) => a + h.html.length, 0);
  const jsTotal = scripts.reduce((a, s) => a + s.length, 0);
  if (htmlTotal < 500 || jsTotal < 500) return null;
  for (const s of scripts) new vm.Script(s, { filename: 'https://example.com/app.js' }); // syntax
  let out = page.slice(0, cand.index) + page.slice(cand.index + cand[0].length);
  const styleTags = styles.map(css => '<style>\n' + css.replace(/<\/style/gi, '<\\/style') + '\n</style>\n').join('');
  if (styleTags) out = out.replace(/<\/head\s*>/i, styleTags + '</head>');
  for (const h of captured.html) {
    if (/beforeend|afterend/i.test(h.pos)) out = out.replace(/<\/body\s*>/i, h.html + '\n</body>');
    else out = out.replace(/(<body\b[^>]*>)/i, '$1\n' + h.html + '\n');
  }
  const scriptTags = scripts.map(s => '<script>\n' + s.replace(/<\/script/gi, '<\\/script') + '\n</script>\n').join('');
  out = out.replace(/<\/body\s*>/i, scriptTags + '</body>');
  return { page: out, stats: {
    cssBytes: styles.reduce((a, s) => a + Buffer.byteLength(s), 0),
    htmlBytes: captured.html.reduce((a, h) => a + Buffer.byteLength(h.html), 0),
    jsBytes: scripts.reduce((a, s) => a + Buffer.byteLength(s), 0),
    styles: styles.length, scripts: scripts.length,
    htmlPositions: captured.html.map(h => h.pos),
  } };
}
function tryJsDecode(page) {
  const matches = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
  const cand = matches
    .filter(m => m[2].length > 20000 && /_dispTable/.test(m[2]) && /_PROBE_CTX/.test(m[2]))
    .sort((a, b) => b[2].length - a[2].length)[0];
  if (!cand) return { ok: false, reason: 'no VM script markers in final page' };
  const code = cand[2];
  const tJs0 = Date.now();
  const names = discoverVmInternals(code);
  if (names.error) return { ok: false, reason: names.error };
  const isa = extractIsa(code);
  if (isa.handlerCount < 100 || isa.unclassified.length)
    return { ok: false, reason: 'ISA classification incomplete: handlers=' + isa.handlerCount +
      ' unclassified=' + JSON.stringify(isa.unclassified) };
  const classifyMs = Date.now() - tJs0;
  for (const m of page.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*\bid\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)>/g)) {
    const id = m[3] ?? m[4];
    if (id && !byId.has(id)) byId.set(id, makeElement(m[1], { id }));
  }
  const needle = names.dispatcher + '(' + names.ctxVar + ');';
  const idx = code.lastIndexOf(needle);
  if (idx < 0) return { ok: false, reason: 'main VM run needle not found' };
  const dumpCode = '__vmDump={constants:' + names.mainConsts + ',functions:' + names.functions +
    ',mainBC:' + names.mainBC + ',opcodeMap:' + names.opcodeMap + ',decodeConst:' + names.decodeConst +
    ',KEY8:' + names.KEY8 + ',M:' + names.M + ',Smain:' + names.Smain + ',Sconst:' + names.Sconst +
    ',fnSlots:[' + (names.fnSlotVars || []).join(',') + ']};';
  // Dump then return without running the VM main: internals are fully
  // initialized before the main run call, and executing the app only
  // wastes time (second sample burned the full 10 s vm timeout in its
  // main loop) and risks side effects. Needle is inside the outer IIFE
  // (main-run shape ...DISP(CTX);})();), so `return` exits cleanly.
  const patched = code.slice(0, idx) + dumpCode + 'return;' + code.slice(idx + needle.length);
  delete sandbox.__vmDump;
  let runError = null;
  const tDump0 = Date.now();
  try {
    new vm.Script(patched, { filename: 'https://example.com/index.html' }).runInContext(ctx, { timeout: 10000 });
  } catch (e) { runError = e; }
  const dumpMs = Date.now() - tDump0;
  const dump = sandbox.__vmDump;
  delete sandbox.__vmDump;
  if (!dump) return { ok: false, reason: 'VM dump hook produced nothing' + (runError ? ': ' + runError.message : '') };
  const tParse0 = Date.now();
  const parsed = parseVmProgram(dump, names.operandOps, isa, names.stride);
  const parseMs = Date.now() - tParse0;
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const opCounts = {};
  let totalInstrs = 0;
  for (const f of [parsed.program.main, ...parsed.program.functions])
    for (const ins of f.instrs) { opCounts[ins.op] = (opCounts[ins.op] || 0) + 1; totalInstrs++; }
  const vmStats = {
    mainInstrs: parsed.program.main.instrs.length,
    mainConsts: parsed.program.main.consts.length,
    totalInstrs, opCounts,
    fnInstrs: parsed.program.functions.map(f => f.instrs.length),
    operandOps: names.operandOps.length,
    isa: { handlers: isa.handlerCount, operand: isa.operand, stride: names.stride,
      identity: Object.entries(isa.map).every(([k, v]) => +k === v) },
    // slot shapes only (types/lengths, no values) — layout may vary
    fnLayout: parsed.program.layout,
    fnSlots: dump.functions.slice(0, 3).map(f => f.map(v =>
      Array.isArray(v) ? 'arr' + v.length + ':' + (v.length ? typeof v[0] : '-') +
        (Array.isArray(v[0]) ? '/' + v[0].length : '')
        : typeof v + (typeof v === 'string' ? v.length : ':' + v))),
    timingsMs: { classify: classifyMs, dumpRun: dumpMs, parse: parseMs },
  };
  const tDec0 = Date.now();
  let r;
  try { r = decompileProgram(parsed.program, oracleQueryLifted); }
  catch (e) {
    return { ok: false, reason: 'decompile exception: ' + String(e && e.message).slice(0, 200) +
      ' vm=' + JSON.stringify(vmStats) };
  }
  vmStats.timingsMs.decompile = Date.now() - tDec0;
  vmStats.timingsMs.jsDecodeTotal = Date.now() - tJs0;
  if (process.argv[5]) { // analysis only: optional debug dir argv
    fs.writeFileSync(process.argv[5] + '/lifted.js', r.liftedCode);
    fs.writeFileSync(process.argv[5] + '/readable.js', r.code);
  }
  new vm.Script(r.code, { filename: 'https://example.com/app-readable.js' }); // syntax check
  if (r.code.length < 500) return { ok: false, reason: 'decompiled JS suspiciously small: code=' + r.code.length +
    ' lifted=' + r.liftedCode.length + ' fns=' + r.fnCount + '/' + r.fnInlined +
    ' oracle=' + r.oraclePairs + ' iters=' + r.iterations +
    ' warnings=' + r.warnings.length + ' unvisited=' + r.unvisited.length +
    ' firstWarnings=' + JSON.stringify(r.warnings.slice(0, 5)) +
    ' vm=' + JSON.stringify(vmStats) };
  let newPage = page.slice(0, cand.index) + '<script' + cand[1] + '>\n' + r.code + '</script>' +
    page.slice(cand.index + cand[0].length);
  let loaderPeel = null;
  try {
    const peeled = peelLoaderLayer(page, cand, r.code);
    if (peeled) { newPage = peeled.page; loaderPeel = peeled.stats; }
  } catch (_) { /* keep readable-loader page */ }
  vmStats.timingsMs.jsDecodeTotal = Date.now() - tJs0;
  return {
    ok: true, page: newPage,
    stats: {
      vmScriptBytes: Buffer.byteLength(code),
      readableJsBytes: Buffer.byteLength(r.code),
      readableJsLines: r.code.split('\n').length,
      liftedBytes: Buffer.byteLength(r.liftedCode),
      loaderPeel,
      _0xBefore: (code.match(/_0x/g) || []).length,
      _0xLifted: (r.liftedCode.match(/_0x/g) || []).length,
      _0xAfter: (newPage.match(/_0x/g) || []).length,
      functions: r.fnCount, functionsInlined: r.fnInlined,
      oraclePairs: r.oraclePairs, iterations: r.iterations,
      warnings: r.warnings, unvisited: r.unvisited, vm: vmStats,
    },
  };
}

// ---------- final-page cleanliness pass (RAJPUT full-clean standard) ----------
// ---- mojibake repair: UTF-8 bytes mis-decoded as cp1252/latin1 ----
const CP1252 = {0x20AC:0x80,0x201A:0x82,0x0192:0x83,0x201E:0x84,0x2026:0x85,0x2020:0x86,0x2021:0x87,0x02C6:0x88,0x2030:0x89,0x0160:0x8A,0x2039:0x8B,0x0152:0x8C,0x017D:0x8E,0x2018:0x91,0x2019:0x92,0x201C:0x93,0x201D:0x94,0x2022:0x95,0x2013:0x96,0x2014:0x97,0x02DC:0x98,0x2122:0x99,0x0161:0x9A,0x203A:0x9B,0x0153:0x9C,0x017E:0x9E,0x0178:0x9F};
function fixMojibake(s) {
  // runs of non-ascii chars that could be cp1252-misdecoded UTF-8
  return s.replace(/[\u0080-\u00FF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013\u2014\u2018\u2019\u201A\u201C\u201D\u201E\u2020\u2021\u2022\u2026\u2030\u2039\u203A\u20AC\u2122]{2,}/g, run => {
    const bytes = [];
    for (const ch of run) {
      const c = ch.codePointAt(0);
      if (c <= 0xFF) bytes.push(c);
      else if (CP1252[c] !== undefined) bytes.push(CP1252[c]);
      else return run;
    }
    try {
      const dec = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bytes));
      // accept only if it actually shrinks / removes suspicious chars
      if (/[\u0080-\u00FF]/.test(dec) && dec.length >= run.length) return run;
      return dec;
    } catch (_) { return run; }
  });
}

// ---- CSS beautifier (tokenizer: strings/comments/parens safe) ----
function beautifyCss(css) {
  const toks = [];
  let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const j = end < 0 ? css.length : end + 2;
      toks.push({ t: 'comment', v: css.slice(i, j) }); i = j; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c) { if (css[j] === '\\') j++; j++; }
      toks.push({ t: 'str', v: css.slice(i, j + 1) }); i = j + 1; continue;
    }
    if ('{};:,'.includes(c)) { toks.push({ t: c, v: c }); i++; continue; }
    // word / value chunk until delimiter (parens kept inside, strings inside handled)
    let j = i, depth = 0;
    while (j < css.length) {
      const d = css[j];
      if (d === '"' || d === "'") {
        j++;
        while (j < css.length && css[j] !== d) { if (css[j] === '\\') j++; j++; }
        j++; continue;
      }
      if (d === '/' && css[j + 1] === '*') break;
      if (d === '(') depth++;
      else if (d === ')') depth--;
      else if (depth === 0 && '{};:,'.includes(d)) break;
      j++;
    }
    const v = css.slice(i, j).trim().replace(/\s+/g, ' ');
    if (v) toks.push({ t: 'word', v });
    i = j;
  }
  // value spacing: rgba(9,13,22,.92) -> rgba(9, 13, 22, .92); calc keep as-is inside parens except commas
  const spaceVal = v => v.replace(/([a-z-]+):(?=[0-9])/g, '$1: ').replace(/,(?=\S)/g, ', ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  let out = '', indent = 0, lineStart = true;
  const blockStack = []; let prelude = '';
  const inDecl = () => blockStack[blockStack.length - 1] === 'decl';
  const pad = () => '  '.repeat(indent);
  const nl = () => { out = out.replace(/[ \t]+$/, ''); if (!out.endsWith('\n')) out += '\n'; lineStart = true; };
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k], next = toks[k + 1];
    if (tok.t === 'comment') {
      if (!lineStart) nl();
      out += pad() + tok.v + '\n'; lineStart = true; continue;
    }
    if (tok.t === '}') {
      if (inDecl() && /[^;{}\n]$/.test(out.replace(/\s+$/, '')) && !out.trimEnd().endsWith('}')) out = out.replace(/\s+$/, '') + ';';
      blockStack.pop(); prelude = '';
      indent = Math.max(0, indent - 1);
      if (!lineStart) nl();
      out += pad() + '}\n'; lineStart = true; continue;
    }
    if (lineStart) { out += pad(); lineStart = false; }
    if (tok.t === '{') { out = out.replace(/ $/, '') + ' {\n'; indent++;
      blockStack.push(/^@(media|supports|layer|container|scope|document|.*keyframes)\b/.test(prelude.trim()) ? 'container' : 'decl');
      prelude = ''; lineStart = true; continue; }
    if (tok.t === ';') { out += ';\n'; lineStart = true; prelude = ''; continue; }
    if (tok.t === ':') { out += inDecl() ? ': ' : ':'; continue; }
    if (tok.t === ',') {
      // selector list comma: newline if next chunk looks like a selector (not inside decl)
      out += ',';
      if (next && next.t === 'word' && !inDecl()) { out += '\n'; lineStart = true; }
      else out += ' ';
      continue;
    }
    // word
    if (!out.endsWith(' ') && !out.endsWith('\n') && !out.endsWith('(') && !out.endsWith(':')) out += ' ';
    out += spaceVal(tok.v); prelude += tok.v + ' ';
    if (next && next.t === 'word') out += ' ';
  }
  return out.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ---- JS spacing normalizer (keeps original line breaks, fixes intra-line spacing) ----
function tokenizeJs(code) {
  const toks = [];
  let i = 0, nlBefore = false, lineIndent = '';
  const push = (t, v) => { toks.push({ t, v, nl: nlBefore, indent: lineIndent }); nlBefore = false; };
  let prev = null; // for regex vs divide
  while (i < code.length) {
    const c = code[i];
    if (c === '\n') { nlBefore = true; i++; let j=i; while(code[j]===' '||code[j]==='\t') j++; lineIndent = code.slice(i,j).replace(/\t/g,'  '); continue; }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && code[i + 1] === '/') {
      let j = code.indexOf('\n', i); if (j < 0) j = code.length;
      push('comment', code.slice(i, j)); prev = toks[toks.length - 1]; i = j; continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      let j = code.indexOf('*/', i + 2); j = j < 0 ? code.length : j + 2;
      push('comment', code.slice(i, j)); prev = toks[toks.length - 1]; i = j; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < code.length && code[j] !== c && code[j] !== '\n') { if (code[j] === '\\') j++; j++; }
      push('str', code.slice(i, j + 1)); prev = toks[toks.length - 1]; i = j + 1; continue;
    }
    if (c === '`') {
      let j = i + 1, depth = 0;
      while (j < code.length) {
        if (code[j] === '\\') { j += 2; continue; }
        if (depth === 0 && code[j] === '`') { j++; break; }
        if (code[j] === '$' && code[j + 1] === '{') { depth++; j += 2; continue; }
        if (depth > 0 && code[j] === '{') depth++;
        else if (depth > 0 && code[j] === '}') depth--;
        else if (depth > 0 && (code[j] === '"' || code[j] === "'" || code[j] === '`')) {
          const q = code[j]; j++;
          while (j < code.length && code[j] !== q) { if (code[j] === '\\') j++; j++; }
        }
        j++;
      }
      push('str', code.slice(i, j)); prev = toks[toks.length - 1]; i = j; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_$]/.test(code[j])) j++;
      push('name', code.slice(i, j)); prev = toks[toks.length - 1]; i = j; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(code[i + 1] || ''))) {
      let j = i;
      const m = code.slice(i).match(/^(0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?)/);
      j = i + (m ? m[0].length : 1);
      push('num', code.slice(i, j)); prev = toks[toks.length - 1]; i = j; continue;
    }
    if (c === '/') {
      const regexOk = !prev || (prev.t === 'op' && ![')', ']', '++', '--'].includes(prev.v)) ||
        (prev.t === 'name' && ['return','typeof','case','in','of','instanceof','new','delete','void','do','else','yield','await'].includes(prev.v));
      if (regexOk && code[i + 1] !== '=' ) {
        let j = i + 1, inClass = false, ok = false;
        while (j < code.length && code[j] !== '\n') {
          if (code[j] === '\\') { j += 2; continue; }
          if (code[j] === '[') inClass = true;
          else if (code[j] === ']') inClass = false;
          else if (code[j] === '/' && !inClass) { ok = true; j++; break; }
          j++;
        }
        if (ok) {
          while (j < code.length && /[a-z]/i.test(code[j])) j++;
          push('regex', code.slice(i, j)); prev = toks[toks.length - 1]; i = j; continue;
        }
      }
    }
    const three = code.slice(i, i + 3), two = code.slice(i, i + 2);
    let op = null;
    if (['===','!==','**=','<<=','>>=','>>>','...','&&=','||=','??='].includes(three)) op = three;
    else if (['==','!=','<=','>=','&&','||','??','?.','++','--','+=','-=','*=','/=','%=','&=','|=','^=','=>','<<','>>','**'].includes(two)) op = two;
    else op = c;
    push('op', op); prev = toks[toks.length - 1]; i += op.length;
  }
  return toks;
}
const JS_BINOPS = new Set(['=','==','===','!=','!==','<','>','<=','>=','+','-','*','/','%','&&','||','??','&','|','^','<<','>>','>>>','+=','-=','*=','/=','%=','&=','|=','^=','**','**=','<<=','>>=','&&=','||=','??=','=>']);
const KEYWORDS_PAREN = new Set(['if','for','while','switch','catch','with']);
function beautifyJs(code) {
  const toks = tokenizeJs(code);
  // mark ternary colons and block braces
  const qStack = []; const braceStack = []; let pd = 0, bd = 0, kd = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== 'op') continue;
    if (t.v === '(') pd++; else if (t.v === ')') pd--;
    else if (t.v === '[') kd++; else if (t.v === ']') kd--;
    else if (t.v === '{') {
      const p = toks[i - 1];
      t.block = !p || p.v === ')' || p.v === ';' || p.v === '}' || p.v === '{' ||
        (p.t === 'name' && ['else','do','try','finally'].includes(p.v));
      braceStack.push(t); bd++;
    }
    else if (t.v === '}') { bd--; const open = braceStack.pop(); t.blockClose = !!(open && open.block); }
    else if (t.v === '?') qStack.push(pd + '/' + bd + '/' + kd);
    else if (t.v === ':') {
      if (qStack.length && qStack[qStack.length - 1] === pd + '/' + bd + '/' + kd) { qStack.pop(); t.ternary = true; }
    }
  }
  let out = '';
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k], prev = toks[k - 1];
    if (k > 0) {
      if (tok.nl) {
        out += '\n';
        // preserve relative indent: count original? use brace depth
        out += tok.indent || '';
      } else if (needSpace(prev, tok, toks, k)) out += ' ';
    }
    out += tok.v;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}
function needSpace(prev, tok, toks, k) {
  if (!prev) return false;
  if (tok.t === 'comment' || prev.t === 'comment') return true;
  const p = prev.v, t = tok.v;
  if ([';', ',', ')', ']', '?.', '++', '--'].includes(t)) return false;
  if (['(', '[', '.', '?.', '!', '~', '++', '--'].includes(p)) return false;
  if (p === '{') return !!prev.block && t !== '}';
  if (t === '}') return p !== '{' && !!tok.blockClose;
  // unary +/-
  if ((p === '+' || p === '-') && toks) { const pp = toks[k-2]; if (!pp || (pp.t==='op' && ![')',']','++','--'].includes(pp.v)) || (pp.t==='name' && ['return','case','typeof'].includes(pp.v))) return false; }
  if (t === '(') {
    if (prev.t === 'name' && (KEYWORDS_PAREN.has(p) || ['function','return','typeof','case','new'].includes(p))) return true;
    if (JS_BINOPS.has(p) || p === '?' || p === ':') return true;
    return false;
  }
  if (t === '[') {
    if (JS_BINOPS.has(p) || p === '?' || p === ':' || p === '(' || p === ',') return p !== '(' && p !== ',';
    return prev.t === 'name' && ['return','typeof','case'].includes(p);
  }
  if (t === '{') return !(p === '(' || p === '[' || p === ',');
  if (p === ';' || p === ',') return true;
  if (t === ':') return !!tok.ternary;
  if (p === ':' || p === '?') return true;
  if (t === '?') return true;
  if (JS_BINOPS.has(t) || JS_BINOPS.has(p)) {
    // unary +/-/! handled: prev op before +/- means unary, no space after handled by caller order
    return true;
  }
  if (prev.t === 'name' && ['typeof','void','delete','new','in','of','instanceof','return','case','yield','await','else','do'].includes(p)) return true;
  if (tok.t === 'name' && ['else','catch','finally','while'].includes(t) && p === '}') return true;
  if ((prev.t === 'name' || prev.t === 'num' || prev.t === 'str') &&
      (tok.t === 'name' || tok.t === 'num' || tok.t === 'str')) return true;
  if (p === '}' && (tok.t === 'name')) return true;
  if (p === ')' && t === '{') return true;
  return false;
}

// ---- final page beautify: mojibake + CSS + JS + head tidy ----
function beautifyFinalPage(page) {
  let out = fixMojibake(page);
  out = out.replace(/^(<!DOCTYPE[^>]*>)\s*/i, '$1\n');
  // head meta/link attribute order (serializer alphabetizes; restore readable order)
  const prio = { charset: 0, name: 1, property: 1, 'http-equiv': 1, content: 2, rel: 1, href: 2, src: 2, type: 3, sizes: 4, crossorigin: 5 };
  out = out.replace(/<(meta|link)\b([^>]*?)(\/?)>/gi, (m, tag, attrs, slash) => {
    const parts = [...attrs.matchAll(/([a-zA-Z-]+)(?:="([^"]*)")?/g)]
      .map(a => ({ k: a[1].toLowerCase(), v: a[2] }));
    if (parts.length < 2) return m;
    parts.sort((a, b) => (prio[a.k] ?? 9) - (prio[b.k] ?? 9));
    return '<' + tag + ' ' + parts.map(a => a.v === undefined ? a.k : a.k + '="' + a.v + '"').join(' ') + (slash ? '/' : '') + '>';
  });
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (m, attrs, css) => {
    if (css.trim().length < 50) return m;
    const pretty = beautifyCss(css).trimEnd().split('\n').map(l => l ? '  ' + l : l).join('\n');
    return '<style' + attrs + '>\n' + pretty + '\n</style>';
  });
  out = out.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (m, attrs, js) => {
    if (js.trim().length < 50 || /\bsrc\s*=/.test(attrs)) return m;
    const pretty = beautifyJs(js);
    new vm.Script(pretty); // syntax guard; caller falls back on throw
    return '<script' + attrs + '>\n' + pretty.trimEnd() + '\n</script>';
  });
  out = out.replace(/\n{3,}/g, '\n\n');
  if (!out.endsWith('\n')) out += '\n';
  return out;
}

// capture hook: replaces (0,eval)(...) call sites in loader only
let ctx;
sandbox.__captureEval = function (code) {
  const s = String(code);
  evalCaptures.push(s);
  logA('__captureEval len=' + s.length);
  return vm.runInContext(s, ctx, { filename: 'https://example.com/payload.js', timeout: 8000 });
};

ctx = vm.createContext(sandbox, { name: 'htmlobf-sandbox', codeGeneration: { strings: true, wasm: false } });
ctxGlobal = vm.runInContext('globalThis', ctx);

// ---------- run loader scripts ----------
const evalPattern = /\(\s*0\s*,\s*eval\s*\)\s*\(/g;
const rewrites = [];
logging = true;
const t0 = Date.now();
for (const s of executable) {
  let code = s.code;
  const matches = (code.match(evalPattern) || []).length;
  if (matches) code = code.replace(evalPattern, '__captureEval(');
  rewrites.push({ scriptIndex: scripts.indexOf(s), evalCallSitesRewritten: matches });
  documentObj.currentScript = scriptEls[scripts.indexOf(s)];
  try {
    new vm.Script(code, { filename: 'https://example.com/index.html' }).runInContext(ctx, { timeout: 10000 });
  } catch (e) {
    errors.push({ phase: 'loader', name: e.name, message: String(e.message).slice(0, 500) });
  }
}
documentObj.currentScript = null;
const loaderMs = Date.now() - t0;

// fire lifecycle + flush timers (capped)
async function flush() {
  for (const target of ['document', 'window']) {
    const m = listeners.get(target); if (!m) continue;
    for (const type of ['DOMContentLoaded', 'load']) {
      for (const fn of (m.get(type) || [])) {
        try { fn.call(sandbox, { type, target: documentProxy, preventDefault() {} }); }
        catch (e) { errors.push({ phase: 'listener ' + target + ':' + type, name: e.name, message: String(e.message).slice(0, 300) }); }
      }
    }
  }
  if (typeof sandbox.onload === 'function') {
    try { sandbox.onload({ type: 'load' }); } catch (e) { errors.push({ phase: 'onload', name: e.name, message: String(e.message).slice(0, 300) }); }
  }
  let rounds = 0;
  while (timers.length && rounds < 300) {
    rounds++;
    timers.sort((a, b) => a.ms - b.ms || a.id - b.id);
    const t = timers.shift();
    if (typeof t.fn !== 'function') continue;
    try { t.fn(...t.a); } catch (e) { errors.push({ phase: 'timer', name: e.name, message: String(e.message).slice(0, 300) }); }
    await Promise.resolve();
  }
  await new Promise(r => setImmediate(r));
  await new Promise(r => setTimeout(r, 10));
}

flush().then(() => {
  logging = false;
  const writeOut = writes.join('');
  // strip protected header comment (watermark) from final page
  const headerRe = /^\s*<!--[\s\S]*?(?:HTMLObfuscateBot|HTMLOBF_PROTECTED)[\s\S]*?-->\s*/;
  const headerStripped = headerRe.test(writeOut);
  const output = writeOut.replace(headerRe, '');
  const tampered = /CREDIT TAMPERED/i.test(writeOut) ||
    innerHTMLSets.some(s => /CREDIT TAMPERED/i.test(s.head || ''));
  const title = (output.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] ?? null;
  const ok = evalCaptures.length >= 1 && output.length > 1000 && /<html[\s>]/i.test(output) && !tampered;
  let finalOutput = output;
  let jsDecode = { ok: false, reason: 'not attempted' };
  if (ok) {
    try {
      const r = tryJsDecode(output);
      if (r.ok) {
        finalOutput = r.page; jsDecode = { ok: true, ...r.stats };
        try {
          const tB = Date.now();
          finalOutput = beautifyFinalPage(finalOutput);
          jsDecode.beautifyMs = Date.now() - tB;
          jsDecode._0xAfter = (finalOutput.match(/_0x/g) || []).length;
        } catch (e) { jsDecode.beautifyError = String(e && e.message).slice(0, 200); }
      }
      else jsDecode = { ok: false, reason: r.reason };
    } catch (e) {
      // frames only (decoder's own file/functions) — no sample values
      const frames = String((e && e.stack) || '').split('\n').slice(1, 7)
        .map(l => l.trim().replace(/\(.*HTMLOBF_DECODER\.js:/, '(')).join(' <- ');
      jsDecode = { ok: false, reason: 'exception: ' + String(e && e.message).slice(0, 300) + ' @ ' + frames };
    }
  }
  const report = {
    ok, tampered, headerStripped, title,
    inputBytes: Buffer.byteLength(html), inputSha256: sha(html),
    scripts: scripts.map((s, i) => ({ i, attrs: s.attrs.trim(), len: s.code.length })),
    rewrites, loaderMs, errors, sandboxRejections, consoleLog: consoleLog.slice(0, 50), networkAttempts,
    evalCaptures: evalCaptures.map(s => ({ len: s.length, sha256: sha(s), _0x: (s.match(/_0x/g) || []).length })),
    writeChunks: writes.length, writeBytes: Buffer.byteLength(writeOut),
    outputBytes: Buffer.byteLength(finalOutput), outputSha256: sha(finalOutput), jsDecode,
    output_0x: (finalOutput.match(/_0x/g) || []).length,
    innerHTMLSets: innerHTMLSets.slice(0, 50),
    accessLog: Object.fromEntries([...access.entries()].sort((a, b) => b[1] - a[1])),
    listeners: Object.fromEntries([...listeners.entries()].map(([k, m]) => [k, Object.fromEntries([...m.entries()].map(([t, f]) => [t, f.length]))])),
  };
  if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  if (!ok) {
    console.error(JSON.stringify({ ok, tampered, evalCaptures: evalCaptures.length, writeBytes: report.writeBytes, errors: errors.length }));
    process.exit(4);
  }
  fs.writeFileSync(outPath, finalOutput);
  console.log(JSON.stringify({ ok, title, outputBytes: report.outputBytes, evalCaptures: evalCaptures.map(s => s.length), headerStripped, jsDecoded: jsDecode.ok, errors: errors.length, loaderMs }));
}).catch(e => { console.error(e); process.exit(5); });
