'use strict';
/*
 * ENG SAYED DEV sandbox decode runner (AF HTML Decoder Bot engine).
 * Usage: node runner.js <input.html> <output.html> <report.json>
 * No network: fetch/XHR/WebSocket are recording stubs that fail.
 * Executes only executable <script> blocks (not type="text/plain" core)
 * in a Node vm context with a fake document that recreates the original
 * HTML comment nodes (developer-comment check) and the exact textContent
 * of #eng-protected-core (FNV-1a loader hash check). Captures
 * document.open/write/writeln/close.
 * NOTE: vm is not a security boundary; embedders must run this as a
 * separate, resource-limited, network-less child process (see ENGINE.md).
 */
const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');

const INPUT_CAP = 8 * 1024 * 1024;
const OUTPUT_CAP = 8 * 1024 * 1024;
const SCRIPT_TIMEOUT_MS = 8000;

const [inPath, outPath, reportPath] = process.argv.slice(2);
if (!inPath || !outPath || !reportPath) {
  console.error('usage: node runner.js <input.html> <output.html> <report.json>');
  process.exit(2);
}

const t0 = Date.now();
const htmlBuf = inPath === '-' ? fs.readFileSync(0) : fs.readFileSync(inPath); // '-' = stdin
if (htmlBuf.length > INPUT_CAP) { console.error('input too large'); process.exit(3); }
let html = htmlBuf.toString('utf8');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- access logging ----------
const access = new Map();
let loggingEnabled = false; // only log accesses made by sample code, not setup
function logAccess(path) { if (!loggingEnabled) return; access.set(path, (access.get(path) || 0) + 1); }
function proxied(obj, path) {
  return new Proxy(obj, {
    get(t, prop, recv) {
      if (typeof prop === 'string') logAccess(path + '.' + prop);
      const v = Reflect.get(t, prop, t);
      if (typeof v !== 'function') return v;
      if (/^class[\s{]/.test(Function.prototype.toString.call(v))) return v; // binding breaks classes
      return v.bind(t);
    },
    set(t, prop, v) {
      if (typeof prop === 'string') logAccess(path + '.' + prop + ' (set)');
      return Reflect.set(t, prop, v);
    },
    has(t, prop) {
      if (typeof prop === 'string') logAccess(path + '.' + prop + ' (in)');
      return Reflect.has(t, prop);
    },
  });
}

// ---------- parse comments / scripts / ids (verbatim slices) ----------
const comments = [];
for (const m of html.matchAll(/<!--([\s\S]*?)-->/g)) {
  comments.push({ text: m[1], index: m.index, end: m.index + m[0].length, raw: m[0] });
}
const scripts = [];
for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
  const attrs = {};
  for (const a of m[1].matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
  }
  scripts.push({ attrs, code: m[2], index: m.index, end: m.index + m[0].length });
}
const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

// ---------- fake DOM ----------
const writes = [];
let writeBytes = 0;
const innerHTMLSets = [];
const listeners = new Map(); // targetName -> Map(type -> [fn])
function addListener(target, type, fn) {
  if (!listeners.has(target)) listeners.set(target, new Map());
  const m = listeners.get(target);
  if (!m.has(type)) m.set(type, []);
  m.get(type).push(fn);
}

function makeNode(nodeType, nodeName, text) {
  return {
    nodeType, nodeName,
    nodeValue: text ?? null, data: text ?? null,
    textContent: text ?? '', length: (text ?? '').length,
    childNodes: [], children: [], parentNode: null, ownerDocument: null,
    nextSibling: null, previousSibling: null,
  };
}
function makeElement(tag, attrs = {}, text = '') {
  const el = makeNode(1, tag.toUpperCase(), null);
  el.tagName = tag.toUpperCase();
  el.localName = tag.toLowerCase();
  el.id = attrs.id || '';
  el.className = attrs.class || '';
  el.type = attrs.type || '';
  el.src = attrs.src || '';
  el.attributes = Object.entries(attrs).map(([name, value]) => ({ name, value }));
  el._attrs = { ...attrs };
  el._text = text;
  el.style = proxied({}, 'element.style');
  el.dataset = {};
  el.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  Object.defineProperty(el, 'textContent', {
    get() { return el._text; }, set(v) { el._text = String(v); },
  });
  Object.defineProperty(el, 'innerText', {
    get() { return el._text; }, set(v) { el._text = String(v); },
  });
  let _innerHTML = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return _innerHTML; },
    set(v) { _innerHTML = String(v); innerHTMLSets.push({ tag: el.tagName, id: el.id, length: _innerHTML.length, head: _innerHTML.slice(0, 120) }); },
  });
  el._setInnerHTMLRaw = (v) => { _innerHTML = v; };
  Object.defineProperty(el, 'outerHTML', {
    get() { return `<${tag}${el.id ? ` id="${el.id}"` : ''}>${_innerHTML || el._text}</${tag}>`; },
    set(v) { innerHTMLSets.push({ tag: el.tagName, id: el.id, length: String(v).length, head: String(v).slice(0, 120), outer: true }); },
  });
  el.getAttribute = (n) => (n in el._attrs ? el._attrs[n] : null);
  el.setAttribute = (n, v) => { el._attrs[n] = String(v); if (n === 'id') el.id = String(v); };
  el.hasAttribute = (n) => n in el._attrs;
  el.removeAttribute = (n) => { delete el._attrs[n]; };
  el.appendChild = (c) => { el.childNodes.push(c); if (c.nodeType === 1) el.children.push(c); c.parentNode = el; return c; };
  el.removeChild = (c) => { el.childNodes = el.childNodes.filter((x) => x !== c); return c; };
  el.insertBefore = (c) => el.appendChild(c);
  el.remove = () => {};
  el.querySelector = (sel) => querySelector(sel);
  el.querySelectorAll = (sel) => querySelectorAll(sel);
  el.getElementsByTagName = (t) => getElementsByTagName(t);
  el.addEventListener = (type, fn) => addListener('element:' + (el.id || tag), type, fn);
  el.removeEventListener = () => {};
  el.dispatchEvent = () => true;
  el.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
  el.focus = () => {}; el.click = () => {};
  el.cloneNode = () => makeElement(tag, { ...attrs }, text);
  return proxied(el, 'element<' + tag + (el.id ? '#' + el.id : '') + '>');
}

const commentNodes = comments.map((c) => {
  const n = makeNode(8, '#comment', c.text);
  n._index = c.index;
  return proxied(n, 'commentNode');
});
const doctypeNode = proxied(makeNode(10, 'html', null), 'doctype');

const headEl = makeElement('head');
const bodyEl = makeElement('body');
const htmlEl = makeElement('html');
htmlEl._setInnerHTMLRaw(html); // comment string visible via innerHTML scans

const byId = new Map();
const scriptEls = scripts.map((s) => {
  const el = makeElement('script', s.attrs, s.code); // textContent === verbatim core/loader
  el._index = s.index;
  if (s.attrs.id) byId.set(s.attrs.id, el);
  return el;
});
// any other id="..." elements (crude, non-script)
for (const m of html.matchAll(/<([a-zA-Z][\w-]*)\b([^>]*\bid\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*)>/g)) {
  const id = m[3] ?? m[4];
  if (id && !byId.has(id)) byId.set(id, makeElement(m[1], { id }));
}

// place comments by source position: before <html> -> document,
// inside head/body ranges -> head/body, else documentElement
const idxOf = (re) => { const m = html.match(re); return m ? m.index : -1; };
const htmlIdx = idxOf(/<html\b/i), headIdx = idxOf(/<head\b/i), headEnd = idxOf(/<\/head\s*>/i);
const bodyIdx = idxOf(/<body\b/i), bodyEnd = idxOf(/<\/body\s*>/i);
const docChildren = [doctypeNode];
comments.forEach((c, i) => {
  const n = commentNodes[i];
  if (htmlIdx === -1 || c.index < htmlIdx) docChildren.push(n);
  else if (headIdx !== -1 && c.index > headIdx && (headEnd === -1 || c.index < headEnd)) headEl.childNodes.push(n);
  else if (bodyIdx !== -1 && c.index > bodyIdx && (bodyEnd === -1 || c.index < bodyEnd)) bodyEl.childNodes.push(n);
  else htmlEl.childNodes.push(n);
});
docChildren.push(htmlEl);
htmlEl.childNodes.push(headEl, bodyEl);
htmlEl.children.push(headEl, bodyEl);
headEl.parentNode = htmlEl; bodyEl.parentNode = htmlEl;
for (const s of scriptEls) bodyEl.childNodes.push(s);

function allNodes() {
  const out = [...docChildren, ...commentNodes, htmlEl, headEl, bodyEl, ...scriptEls];
  return [...new Set(out)];
}
function getElementsByTagName(tag) {
  const t = String(tag).toLowerCase();
  if (t === '*') return [htmlEl, headEl, bodyEl, ...scriptEls];
  if (t === 'script') return scriptEls.slice();
  if (t === 'head') return [headEl];
  if (t === 'body') return [bodyEl];
  if (t === 'html') return [htmlEl];
  return [];
}
function querySelectorAll(sel) {
  sel = String(sel).trim();
  let out = [];
  const idm = sel.match(/^#([\w-]+)$/) || sel.match(/\[id\s*=\s*["']?([\w-]+)["']?\]/);
  if (idm) { const el = byId.get(idm[1]); out = el ? [el] : []; }
  else if (/^[a-zA-Z][\w-]*$/.test(sel)) out = getElementsByTagName(sel);
  else if (sel === '*') out = getElementsByTagName('*');
  out.item = (i) => out[i] ?? null;
  return out;
}
function querySelector(sel) { return querySelectorAll(sel)[0] ?? null; }

const locationObj = proxied({
  href: 'about:blank', protocol: 'about:', host: '', hostname: '', pathname: 'blank',
  search: '', hash: '', origin: 'null', assign() {}, replace() {}, reload() {},
}, 'location');

const documentObj = {
  nodeType: 9, nodeName: '#document',
  childNodes: docChildren, children: [htmlEl],
  firstChild: docChildren[0], lastChild: htmlEl,
  doctype: doctypeNode, documentElement: htmlEl, head: headEl, body: bodyEl,
  title: titleMatch ? titleMatch[1] : '',
  readyState: 'complete', characterSet: 'UTF-8', charset: 'UTF-8',
  URL: 'about:blank', documentURI: 'about:blank', location: locationObj,
  cookie: '', referrer: '', domain: '', compatMode: 'CSS1Compat',
  currentScript: null, scripts: scriptEls, forms: [], images: [], links: [], anchors: [],
  hidden: false, visibilityState: 'visible',
  getElementById: (id) => byId.get(String(id)) ?? null,
  getElementsByTagName, getElementsByClassName: () => [], getElementsByName: () => [],
  querySelector, querySelectorAll,
  createElement: (tag) => makeElement(String(tag)),
  createTextNode: (t) => proxied(makeNode(3, '#text', String(t)), 'textNode'),
  createComment: (t) => proxied(makeNode(8, '#comment', String(t)), 'commentNode'),
  createDocumentFragment: () => makeElement('#fragment'),
  createTreeWalker: (root, whatToShow) => {
    const SHOW_ALL = 0xFFFFFFFF, SHOW_COMMENT = 128, SHOW_ELEMENT = 1, SHOW_TEXT = 4;
    const show = whatToShow === undefined ? SHOW_ALL : whatToShow;
    const nodes = allNodes().filter((n) => {
      if (show === SHOW_ALL) return true;
      if (n.nodeType === 8) return !!(show & SHOW_COMMENT);
      if (n.nodeType === 1) return !!(show & SHOW_ELEMENT);
      if (n.nodeType === 3) return !!(show & SHOW_TEXT);
      return false;
    });
    let i = -1;
    return proxied({
      root, whatToShow: show, currentNode: root,
      nextNode() { i++; this.currentNode = nodes[i] ?? null; return this.currentNode; },
      previousNode() { i--; this.currentNode = nodes[i] ?? null; return this.currentNode; },
      firstChild: () => null, lastChild: () => null, nextSibling: () => null, previousSibling: () => null, parentNode: () => null,
    }, 'treeWalker');
  },
  createNodeIterator: (root, whatToShow) => documentObj.createTreeWalker(root, whatToShow),
  addEventListener: (type, fn) => addListener('document', type, fn),
  removeEventListener: () => {},
  dispatchEvent: () => true,
  hasFocus: () => true,
  open: (...a) => { logAccess('document.open(args=' + a.length + ')'); },
  write: (...a) => { const s = a.map(String).join(''); writeBytes += Buffer.byteLength(s); if (writeBytes > OUTPUT_CAP) throw new Error('output cap'); writes.push(s); },
  writeln: (...a) => { const s = a.map(String).join('') + '\n'; writeBytes += Buffer.byteLength(s); if (writeBytes > OUTPUT_CAP) throw new Error('output cap'); writes.push(s); },
  close: () => {},
};
const documentProxy = proxied(documentObj, 'document');
for (const n of allNodes()) { try { n.ownerDocument = documentProxy; } catch (_) {} }

// ---------- window / globals ----------
const consoleLog = [];
const timers = [];
let timerSeq = 0;
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: () => null, length: 0 }; };
const networkAttempts = [];

const sandbox = {};
sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox; sandbox.top = sandbox; sandbox.parent = sandbox; sandbox.frames = sandbox;
sandbox.document = documentProxy;
sandbox.location = locationObj;
sandbox.navigator = proxied({
  userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36',
  language: 'en-US', languages: ['en-US'], platform: 'Linux armv8l', onLine: true,
  cookieEnabled: true, hardwareConcurrency: 8, maxTouchPoints: 5, vendor: 'Google Inc.',
}, 'navigator');
sandbox.screen = proxied({ width: 412, height: 915, availWidth: 412, availHeight: 915, colorDepth: 24, pixelDepth: 24 }, 'screen');
sandbox.history = proxied({ length: 1, state: null, pushState() {}, replaceState() {}, back() {}, forward() {}, go() {} }, 'history');
sandbox.innerWidth = 412; sandbox.innerHeight = 915; sandbox.outerWidth = 412; sandbox.outerHeight = 915;
sandbox.devicePixelRatio = 2.625; sandbox.scrollX = 0; sandbox.scrollY = 0;
sandbox.localStorage = storage(); sandbox.sessionStorage = storage();
sandbox.console = {
  log: (...a) => consoleLog.push('log: ' + a.map(String).join(' ').slice(0, 200)),
  info: (...a) => consoleLog.push('info: ' + a.map(String).join(' ').slice(0, 200)),
  warn: (...a) => consoleLog.push('warn: ' + a.map(String).join(' ').slice(0, 200)),
  error: (...a) => consoleLog.push('error: ' + a.map(String).join(' ').slice(0, 200)),
  debug: () => {}, clear: () => {}, table: () => {}, dir: () => {},
};
sandbox.setTimeout = (fn, ms, ...a) => { const id = ++timerSeq; timers.push({ id, fn, ms: ms || 0, a, interval: false }); return id; };
sandbox.setInterval = (fn, ms, ...a) => { const id = ++timerSeq; timers.push({ id, fn, ms: ms || 0, a, interval: true }); return id; };
sandbox.clearTimeout = (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); };
sandbox.clearInterval = sandbox.clearTimeout;
sandbox.requestAnimationFrame = (fn) => sandbox.setTimeout(() => fn(Date.now()), 16);
sandbox.cancelAnimationFrame = sandbox.clearTimeout;
sandbox.queueMicrotask = queueMicrotask;
sandbox.addEventListener = (type, fn) => addListener('window', type, fn);
sandbox.removeEventListener = () => {};
sandbox.dispatchEvent = () => true;
sandbox.alert = (m) => consoleLog.push('alert: ' + String(m).slice(0, 200));
sandbox.confirm = () => true; sandbox.prompt = () => null;
sandbox.atob = atob; sandbox.btoa = btoa;
sandbox.TextEncoder = TextEncoder; sandbox.TextDecoder = TextDecoder;
sandbox.URL = URL; sandbox.URLSearchParams = URLSearchParams;
sandbox.performance = { now: () => Date.now() - t0, timeOrigin: t0 };
sandbox.getComputedStyle = () => proxied({}, 'computedStyle');
sandbox.matchMedia = (q) => ({ matches: false, media: String(q), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
sandbox.fetch = (...a) => { networkAttempts.push('fetch ' + String(a[0]).slice(0, 120)); return Promise.reject(new Error('network disabled')); };
sandbox.XMLHttpRequest = class { open(m, u) { networkAttempts.push('xhr ' + m + ' ' + String(u).slice(0, 120)); } send() { throw new Error('network disabled'); } setRequestHeader() {} addEventListener() {} };
sandbox.WebSocket = class { constructor(u) { networkAttempts.push('ws ' + String(u).slice(0, 120)); throw new Error('network disabled'); } };
sandbox.MutationObserver = class { observe() {} disconnect() {} takeRecords() { return []; } };
sandbox.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
sandbox.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
sandbox.Event = class Event { constructor(type, opts) { this.type = type; Object.assign(this, opts); } preventDefault() {} stopPropagation() {} };
sandbox.CustomEvent = class CustomEvent extends sandbox.Event { constructor(type, opts) { super(type, opts); this.detail = opts && opts.detail; } };
sandbox.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_TYPE_NODE: 10, DOCUMENT_FRAGMENT_NODE: 11 };
sandbox.NodeFilter = { SHOW_ALL: 0xFFFFFFFF, SHOW_ELEMENT: 1, SHOW_TEXT: 4, SHOW_COMMENT: 128, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 };
sandbox.HTMLElement = class HTMLElement {};
sandbox.Element = class Element {};
sandbox.Comment = class Comment {};
sandbox.crypto = crypto.webcrypto;
sandbox.name = ''; sandbox.closed = false; sandbox.isSecureContext = false;
sandbox.origin = 'null';

// Log sample accesses to provided window globals via getters (a Proxy
// around the vm global breaks intrinsics such as Uint8Array).
for (const key of ['window','self','document','navigator','location','history','screen',
  'TextDecoder','TextEncoder','atob','btoa','console','setTimeout','setInterval',
  'clearTimeout','clearInterval','requestAnimationFrame','fetch','XMLHttpRequest',
  'WebSocket','localStorage','sessionStorage','alert','confirm','prompt',
  'addEventListener','removeEventListener','innerWidth','innerHeight','performance',
  'crypto','URL','URLSearchParams','Event','CustomEvent','Node','NodeFilter',
  'HTMLElement','Element','Comment','MutationObserver','getComputedStyle','matchMedia']) {
  let val = sandbox[key];
  Object.defineProperty(sandbox, key, {
    configurable: true, enumerable: true,
    get() { logAccess('window.' + key); return val; },
    set(v) { logAccess('window.' + key + ' (set)'); val = v; },
  });
}
const ctx = vm.createContext(sandbox, { name: 'engsayed-sandbox', codeGeneration: { strings: true, wasm: false } });

// ---------- run executable scripts ----------
const errors = [];
const executable = scripts.filter((s) => {
  const type = (s.attrs.type || '').toLowerCase();
  return !s.attrs.src && (type === '' || type === 'text/javascript' || type === 'application/javascript' || type === 'module' ? type !== 'module' : false);
});
const execT0 = Date.now();
loggingEnabled = true;
const scriptMs = [];
for (const s of executable) {
  const el = scriptEls[scripts.indexOf(s)];
  documentObj.currentScript = el;
  const st = Date.now();
  try {
    new vm.Script(s.code, { filename: 'inline-script-' + scripts.indexOf(s) + '.js' })
      .runInContext(ctx, { timeout: SCRIPT_TIMEOUT_MS });
  } catch (e) {
    errors.push({ scriptIndex: scripts.indexOf(s), name: e.name, message: String(e.message).slice(0, 500), stackHead: String(e.stack || '').split('\n').slice(0, 4).map((l) => l.slice(0, 200)) });
  }
  scriptMs.push({ scriptIndex: scripts.indexOf(s), ms: Date.now() - st });
}
const scriptsDoneMs = Date.now() - execT0;
documentObj.currentScript = null;

// fire DOMContentLoaded / load listeners, then flush timers (capped)
async function flush() {
  for (const target of ['document', 'window']) {
    const m = listeners.get(target);
    if (!m) continue;
    for (const type of ['DOMContentLoaded', 'load']) {
      for (const fn of (m.get(type) || [])) {
        try { fn.call(sandbox, { type, target: documentProxy, preventDefault() {} }); }
        catch (e) { errors.push({ listener: target + ':' + type, name: e.name, message: String(e.message).slice(0, 300) }); }
      }
    }
  }
  loggingEnabled = false;
  const onloadFn = sandbox.onload;
  loggingEnabled = true;
  if (typeof onloadFn === 'function') {
    try { onloadFn({ type: 'load' }); } catch (e) { errors.push({ listener: 'window.onload', name: e.name, message: String(e.message).slice(0, 300) }); }
  }
  let rounds = 0;
  while (timers.length && rounds < 200) {
    rounds++;
    timers.sort((a, b) => a.ms - b.ms || a.id - b.id);
    const t = timers.shift();
    if (typeof t.fn !== 'function') continue; // string timers not evaluated
    try { t.fn(...t.a); } catch (e) { errors.push({ timer: t.id, name: e.name, message: String(e.message).slice(0, 300) }); }
    await Promise.resolve();
    if (writes.length && rounds > 20) break;
  }
  await new Promise((r) => setImmediate(r));
}

flush().then(() => {
  loggingEnabled = false;
  const execMs = Date.now() - execT0;
  const output = writes.join('');
  if (outPath === '-') process.stdout.write(output); else fs.writeFileSync(outPath, output);
  const outTitle = (output.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] ?? null;
  const markers = {};
  for (const pat of ['eng-protected-core', 'text/plain', '(0,eval)', 'document.write', 'document.open', 'Decode Alert', 'ASRAF', 'eng-', 'ENG SAYED', 'Eng Deep']) {
    markers[pat] = html.split(pat).length - 1;
  }
  const report = {
    inputBytes: htmlBuf.length, inputSha256: sha(htmlBuf),
    inputTitle: titleMatch ? titleMatch[1] : null,
    markers,
    comments: comments.map((c) => ({ index: c.index, textLength: c.text.length, sha256: sha(c.text), preview: c.text.slice(0, 200) })),
    scripts: scripts.map((s, i) => ({
      i, attrs: s.attrs, codeLength: s.code.length, codeSha256: sha(s.code), index: s.index,
      head: s.code.slice(0, 160), tail: s.code.slice(-160),
    })),
    executableScriptIndexes: executable.map((s) => scripts.indexOf(s)),
    errors, consoleLog: consoleLog.slice(0, 50), networkAttempts,
    innerHTMLSets,
    writeChunks: writes.length, writeChunkSizes: writes.map((w) => Buffer.byteLength(w)),
    outputBytes: Buffer.byteLength(output), outputSha256: sha(output), outputTitle: outTitle,
    outputHead: output.slice(0, 300), outputTail: output.slice(-300),
    execMs, scriptMs, scriptsDoneMs, flushMs: execMs - scriptsDoneMs, totalMs: Date.now() - t0,
    accessLog: Object.fromEntries([...access.entries()].sort((a, b) => b[1] - a[1])),
    listeners: Object.fromEntries([...listeners.entries()].map(([k, m]) => [k, Object.fromEntries([...m.entries()].map(([t, f]) => [t, f.length]))])),
  };
  if (reportPath === '-') console.error(JSON.stringify(report)); else fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  if (outPath !== '-') console.log(JSON.stringify({ outputBytes: report.outputBytes, outputTitle: outTitle, writeChunks: writes.length, errors: errors.length, execMs }));
  process.exit(errors.length && !output ? 4 : 0);
}).catch((e) => { console.error(e); process.exit(5); });
