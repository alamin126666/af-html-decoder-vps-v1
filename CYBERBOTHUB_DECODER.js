'use strict';
/*
 * CyberBotHub HVM6 sandbox decode runner (AF HTML Decoder Bot engine).
 * Protector: @Cyber_bot_hub / Developer @KAIFEEMOD1 (header credits in
 * sample). Format: HVS8 outer loader (AES-256-GCM config) -> eval'd
 * HVM6 bytecode VM -> OBF3 payloads (__a/__b) -> S6P7/K129/HVL3/HVM2
 * layers -> document.write HTML with IJS1 inline-script hooks.
 * Strategy: run ONLY the outer loader in a Node vm with a fake DOM
 * (no require/process/fetch/network in context), capture
 * document.open/write/close, then statically AES-GCM-decrypt every
 * IJS1 hook and splice it in place. The decoded page's own scripts
 * are never executed. Any tamper/failure -> non-zero exit, no output.
 * NOTE: vm is not a security boundary; run as a separate,
 * resource-limited, network-less child process.
 * Usage: node CYBERBOTHUB_DECODER.js <input.html> <output.html>
 */
const fs = require('fs');
const vm = require('vm');
const webcrypto = globalThis.crypto || require('crypto').webcrypto;

const MAX_IN = 25 * 1024 * 1024, MAX_OUT = 20 * 1024 * 1024, TIMEOUT_MS = 25000;
const inPath = process.argv[2], outPath = process.argv[3];
if (!inPath || !outPath) {
  console.error('usage: node CYBERBOTHUB_DECODER.js <input.html> <output.html>');
  process.exit(2);
}
const atobFn = globalThis.atob || (s => Buffer.from(s, 'base64').toString('binary'));
const btoaFn = globalThis.btoa || (s => Buffer.from(s, 'binary').toString('base64'));

async function main() {
  const stat = fs.statSync(inPath);
  if (stat.size > MAX_IN) throw new Error('input too large');
  const text = fs.readFileSync(inPath, 'utf8');
  const scripts = [...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    .map(m => ({ attrs: m[1], body: m[2] }));
  const payload = {};
  for (const id of ['__a', '__b']) {
    const s = scripts.filter(x => new RegExp(`id\\s*=\\s*["']${id}["']`).test(x.attrs));
    if (s.length !== 1) throw new Error(`expected one ${id}, got ${s.length}`);
    payload[id] = s[0].body;
  }
  const loaders = scripts.filter(x => !x.attrs.includes('application/octet-stream'));
  if (loaders.length !== 1) throw new Error(`expected one loader, got ${loaders.length}`);

  // ---- fake DOM ---------------------------------------------------------
  const writes = []; let closes = 0, statusText = '', writeTotal = 0;
  function makeEl(tag) {
    const el = { tagName: String(tag).toUpperCase(), type: '', id: '', children: [],
      _text: '', _html: '', removed: false,
      setAttribute(k, v) { this[k] = v; },
      getAttribute(k) { return this[k]; },
      appendChild(c) { this.children.push(c); return c; },
      remove() { this.removed = true; } };
    Object.defineProperty(el, 'textContent', {
      get() { return this._text; },
      set(v) { this._text = String(v); if (this.id === '_status') statusText = this._text; } });
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._html; }, set(v) { this._html = String(v); } });
    Object.defineProperty(el, 'value', { get() {  // textarea entity decoding
      return this._html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&amp;/g, '&'); } });
    return el;
  }
  const els = {};
  for (const id of ['__a', '__b']) {
    const el = makeEl('script'); el.id = id;
    el.type = 'application/octet-stream'; el._text = payload[id]; els[id] = el;
  }
  const statusEl = makeEl('p'); statusEl.id = '_status'; els._status = statusEl;
  const documentObj = {
    readyState: 'complete',
    documentElement: makeEl('html'), body: makeEl('body'), head: makeEl('head'),
    getElementById(id) { return els[id] || null; },
    querySelectorAll(sel) {
      const m = String(sel).match(/__[ab]/);
      return m && els[m[0]] && !els[m[0]].removed ? [els[m[0]]] : [];
    },
    createElement(tag) { return makeEl(tag); },
    open() { writes.length = 0; writeTotal = 0; },
    write(s) { s = String(s); writeTotal += s.length;
               if (writeTotal > MAX_OUT) throw new Error('output too large');
               writes.push(s); },
    close() { closes++; },
  };
  for (const el of Object.values(els)) el.ownerDocument = documentObj;
  const listeners = {};
  const windowObj = { crypto: webcrypto, document: documentObj,
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener() {} };
  windowObj.window = windowObj; windowObj.self = windowObj;

  const sandbox = {
    document: documentObj, window: windowObj,
    location: { hostname: 'localhost', href: 'http://localhost/' },
    navigator: { userAgent: 'decoder' },
    crypto: webcrypto,
    atob: atobFn, btoa: btoaFn,
    setTimeout, clearTimeout, setInterval, clearInterval,
    console: { log() {}, error() {}, warn() {} },
    __hostEncode: s => new TextEncoder().encode(s),
    __hostDecoder: (label, opts) => new TextDecoder(label, opts),
  };
  sandbox.globalThis = sandbox; sandbox.self = sandbox;
  vm.createContext(sandbox);
  // Realm-correct TextEncoder/Decoder (context Uint8Array, so the
  // sample's `instanceof Uint8Array` checks pass); host factories are
  // captured in closure and removed before the sample runs.
  vm.runInContext(`(() => {
    const enc = __hostEncode, dec = __hostDecoder;
    globalThis.TextEncoder = class {
      encode(s) { const h = enc(String(s)); const u = new Uint8Array(h.length); u.set(h); return u; } };
    globalThis.TextDecoder = class {
      constructor(label, opts) { this._d = dec(label, opts); this.encoding = this._d.encoding; }
      decode(input, opts) { return this._d.decode(input, opts); } };
  })()`, sandbox);
  delete sandbox.__hostEncode; delete sandbox.__hostDecoder;

  const started = Date.now();
  vm.runInContext(loaders[0].body, sandbox, { timeout: 8000, filename: 'loader.js' });
  await new Promise((resolve, reject) => {
    const iv = setInterval(() => {
      if (closes > 0) { clearInterval(iv); resolve(); }
      else if (statusText) { clearInterval(iv); reject(new Error('sample status: ' + statusText)); }
      else if (Date.now() - started > TIMEOUT_MS) {
        clearInterval(iv); reject(new Error('timeout waiting for document.close')); }
    }, 25);
  });
  const raw = writes.join('');
  if (!raw) throw new Error('empty capture');

  // ---- IJS1 inline hooks -------------------------------------------------
  // <script>globalThis[Symbol.for("<64hex>")]("<b64>",document.currentScript);</script>
  // IJS1: magic(4) charsetLen(1) charset(e) iv(12) keyShareA(32)
  //       keyShareB(32) AES-GCM ct+tag; key = A^B, aad = header[0..81+e].
  let out = '', last = 0, count = 0;
  for (const m of raw.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const hm = m[2].trim().match(
      /^globalThis\[Symbol\.for\(["']([a-f0-9]{64})["']\)\]\(\s*["']([A-Za-z0-9+/=]+)["']\s*,\s*document\.currentScript\s*\);?$/);
    if (!hm) continue;
    const buf = Buffer.from(hm[2], 'base64');
    if (buf.subarray(0, 4).toString() !== 'IJS1') throw new Error('bad IJS1 magic');
    const e = buf[4], charset = buf.subarray(5, 5 + e).toString(), i = 5 + e, r = 81 + e;
    const key = Buffer.alloc(32);
    for (let k = 0; k < 32; k++) key[k] = buf[i + 12 + k] ^ buf[i + 44 + k];
    const ck = await webcrypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = new Uint8Array(await webcrypto.subtle.decrypt(
      { name: 'AES-GCM', iv: buf.subarray(i, i + 12),
        additionalData: buf.subarray(0, r), tagLength: 128 }, ck, buf.subarray(r)));
    const s = new TextDecoder(charset).decode(plain);
    out += raw.slice(last, m.index) + s;
    last = m.index + m[0].length; count++;
  }
  out += raw.slice(last);
  if (/Symbol\.for\(["'][a-f0-9]{64}["']\)/.test(out)) {
    throw new Error('IJS1 hooks remain after splice');
  }
  if (out.length > MAX_OUT) throw new Error('output too large');
  fs.writeFileSync(outPath, out);
  console.error(`cyberbothub: ijs1=${count} outChars=${out.length} ms=${Date.now() - started}`);
}

main().catch(err => { console.error('cyberbothub decode failed:', err.message); process.exit(1); });
