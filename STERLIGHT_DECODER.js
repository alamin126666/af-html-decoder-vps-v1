'use strict';
/*
 * ARIYAN / STERLIGHT (TpXScriptDevXbot, DHIRAJ*_HTMLOBF_PROTECTED) decoder.
 * Single command: node STERLIGHT_DECODER.js <input.html> <output.html> [report.json]
 *
 * Primary route is fully static (sample code is never executed):
 *   hex payload chunks -> bytes -> subtract LCG keystream -> permutation
 *   scatter -> XOR LCG keystream -> drop 2 checksum bytes -> UTF-8 page.
 * Fallback route (only if static parse/validation fails): run loader in a
 * Node vm fake DOM with hostname spoofed to the char-code domain-lock value
 * and capture document.write.
 * Exit codes: 0 ok, 2 usage/io, 3 not this protection / decode failed,
 *             4 already decoded (no protection signature).
 */
const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');

const [inPath, outPath, reportPath] = process.argv.slice(2);
if (!inPath || !outPath) {
  console.error('usage: node STERLIGHT_DECODER.js <input.html> <output.html> [report.json]');
  process.exit(2);
}
const t0 = Date.now();
const html = fs.readFileSync(inPath, 'utf8');
const report = {
  ok: false, route: null, inputBytes: Buffer.byteLength(html),
  inputSha256: crypto.createHash('sha256').update(html).digest('hex'),
  signature: null, domains: [], title: null, outputBytes: 0,
  output_0x: null, mojibake: null, ms: null, errors: [],
};
function finish(code) {
  report.ms = Date.now() - t0;
  if (reportPath) { try { fs.writeFileSync(reportPath, JSON.stringify(report, null, 2)); } catch (e) {} }
  console.log(JSON.stringify({ ok: report.ok, route: report.route, title: report.title, outputBytes: report.outputBytes, ms: report.ms }));
  process.exit(code);
}

const sigMatch = html.match(/<meta[^>]*name=['"]obf-signature['"][^>]*content=['"]([^'"]*_HTMLOBF_PROTECTED)['"]/i)
  || html.match(/([A-Z0-9]+_HTMLOBF_PROTECTED)/);
report.signature = sigMatch ? sigMatch[1] : null;
if (!report.signature) {
  report.errors.push('no *_HTMLOBF_PROTECTED signature (already decoded or other protection)');
  finish(4);
}
// char-code domain-lock values
for (const m of html.matchAll(/\[((?:\d{2,3},){5,}\d{2,3})\]/g)) {
  const s = m[1].split(',').map(n => String.fromCharCode(+n)).join('');
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s) && /\.[a-z]{2,}$/i.test(s) && !report.domains.includes(s)) report.domains.push(s);
}

function validate(out) {
  if (!out || out.length < 1000) return 'output too small';
  if (!/<title[^>]*>[\s\S]*?<\/title>/i.test(out)) return 'no title';
  if (out.includes('ACCESS DENIED') || out.includes('PROTECTED FILE MODIFIED')) return 'tamper/denied page';
  if ((out.match(/_0x/g) || []).length > 0) return 'still _0x obfuscated';
  // every inline script must parse
  for (const m of out.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\bsrc\s*=/.test(m[1])) continue;
    try { new vm.Script(m[2]); } catch (e) { return 'inner script syntax: ' + e.message.slice(0, 120); }
  }
  return null;
}
function accept(out, route) {
  const err = validate(out);
  if (err) { report.errors.push(route + ': ' + err); return false; }
  fs.writeFileSync(outPath, out);
  report.ok = true; report.route = route;
  report.title = (out.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || null;
  report.outputBytes = Buffer.byteLength(out);
  report.outputSha256 = crypto.createHash('sha256').update(out).digest('hex');
  report.output_0x = (out.match(/_0x/g) || []).length;
  report.mojibake = (out.match(/â€|Â·|Ã©|Ã¨/g) || []).length;
  return true;
}

/* ---------- static route ---------- */
function staticDecode() {
  // long hex payload chunks, in source order
  const chunks = [...html.matchAll(/["']([0-9a-fA-F]{10000,})["']/g)].map(m => m[1]);
  if (!chunks.length) throw new Error('no hex payload chunks');
  const H = chunks.join('');
  if (H.length % 2) throw new Error('odd hex length');
  const n = H.length / 2;
  // constants PT/PB/S1/S2 as `var PT=206448^127909;` (xor of two ints) or plain int
  const consts = {};
  for (const name of ['PT', 'PB', 'S1', 'S2']) {
    const m = html.match(new RegExp('\\b' + name + '\\s*=\\s*(\\d+)\\s*(?:\\^\\s*(\\d+))?\\s*;'));
    if (!m) throw new Error('missing constant ' + name);
    consts[name] = m[2] !== undefined ? ((+m[1]) ^ (+m[2])) : (+m[1]);
  }
  const { PT, PB, S1, S2 } = consts;
  const y = new Uint8Array(n);
  for (let i = 0; i < n; i++) y[i] = parseInt(H.substr(i * 2, 2), 16);
  // subtract keystream (LCG seeds swapped vs second pass)
  const o = new Uint8Array(n);
  let r1 = S2, r2 = S1;
  for (let i = 0; i < n; i++) {
    r1 = (r1 * 48271) % 2147483647;
    r2 = (r2 * 16807) % 2147483647;
    const k2 = (((r1 >> 9) ^ (r2 >> 11) ^ (i * 97)) % 256 + 256) % 256;
    o[i] = (y[i] - k2 + 256) % 256;
  }
  // permutation scatter
  const x = new Uint8Array(n);
  for (let j = 0; j < n; j++) x[(PT * j + PB) % n] = o[j];
  // XOR keystream
  const a = new Uint8Array(n);
  let t1 = S1, t2 = S2;
  for (let i = 0; i < n; i++) {
    t1 = (t1 * 48271) % 2147483647;
    t2 = (t2 * 16807) % 2147483647;
    const k = (((t1 >> 7) ^ (t2 >> 5) ^ (i * 31)) % 256 + 256) % 256;
    a[i] = x[i] ^ k;
  }
  const body = a.subarray(0, n - 2); // last 2 bytes: checksum trailer
  return new TextDecoder('utf-8', { fatal: true }).decode(body);
}
try {
  if (accept(staticDecode(), 'static')) finish(0);
} catch (e) {
  report.errors.push('static: ' + String(e.message).slice(0, 200));
}

/* ---------- vm capture fallback ---------- */
function vmCapture(host) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map(m => m[2]);
  const writes = [];
  const el = () => ({ style: {}, children: [], appendChild(c) { this.children.push(c); return c; }, setAttribute() {}, getAttribute() { return null; }, addEventListener() {} });
  const documentObj = {
    addEventListener() {}, createElement: el,
    getElementsByTagName(t) {
      if (t === 'meta') return [{ getAttribute: k => k === 'name' ? 'obf-signature' : k === 'content' ? report.signature : null }];
      return [];
    },
    createTreeWalker() { throw new Error('no treewalker'); }, // loader falls back to outerHTML check
    documentElement: { outerHTML: html.slice(0, 4000), appendChild() {}, style: {} },
    body: { style: {} }, title: '',
    open() {}, write(s) { writes.push(String(s)); }, close() {},
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} }, document: documentObj,
    location: { hostname: host, href: 'https://' + host + '/index.html', protocol: 'https:', host, pathname: '/index.html', origin: 'https://' + host },
    navigator: { userAgent: 'Mozilla/5.0', webdriver: false },
    TextDecoder, TextEncoder, Uint8Array, escape, unescape, decodeURIComponent, encodeURIComponent,
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const code of scripts) {
    try { new vm.Script(code, { filename: 'https://' + host + '/index.html' }).runInContext(ctx, { timeout: 15000 }); }
    catch (e) { report.errors.push('vm script: ' + String(e.message).slice(0, 160)); }
  }
  return writes.join('');
}
for (const host of (report.domains.length ? report.domains : ['example.com'])) {
  try {
    if (accept(vmCapture(host), 'vm-capture:' + host)) finish(0);
  } catch (e) {
    report.errors.push('vm-capture: ' + String(e.message).slice(0, 200));
  }
}
finish(3);
