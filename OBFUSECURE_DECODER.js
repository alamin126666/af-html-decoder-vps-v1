#!/usr/bin/env node
/*
 * OBFUSECURE_DECODER.js — decoder for Codeveil / Obfusecure HTML Obfuscator
 * (https://codeveil.vercel.app/html-obfuscator)
 *
 * Modes handled (all fully static — sample code is never executed):
 *  1. Entity HexEncoding : every text / attribute-value char -> &#xNN;
 *                          tag names, attribute names, <script> and <style>
 *                          blocks are left untouched by the protector.
 *  2. JS Wrapper         : page stored as Base64, restored with
 *                          document.write(atob(...)) style loader.
 *  3. JS Wrapper (Heavy) : page as a numeric array of shifted code points
 *                          inside a Function("...") string, restored with
 *                          String.fromCodePoint(arr[i]-KEY). Array and key
 *                          are parsed statically (shift-scan fallback), so
 *                          re-encodes decode. Legacy string-payload shift
 *                          route also kept.
 *
 * Usage: node OBFUSECURE_DECODER.js <input.html> <output.html> [report.json]
 * Exit codes: 0 decoded, 4 already decoded / not Obfusecure, 1 error.
 */
'use strict';
const fs = require('fs');

function fail(code, msg) { console.error(msg); process.exit(code); }

/* ---------- helpers ---------- */
function htmlScore(s) {
  if (!s) return -1;
  let score = 0;
  if (/<!doctype html/i.test(s)) score += 5;
  if (/<html[\s>]/i.test(s)) score += 5;
  if (/<head[\s>]/i.test(s)) score += 3;
  if (/<body[\s>]/i.test(s)) score += 3;
  if (/<title[\s>]/i.test(s)) score += 2;
  if (/<\/(html|body|div|script|style)>/i.test(s)) score += 3;
  const tags = (s.match(/<\/?[a-zA-Z][^>]*>/g) || []).length;
  score += Math.min(tags, 50) / 10;
  const printable = (s.match(/[\x09\x0a\x0d\x20-\x7e\u00a0-\uffff]/g) || []).length;
  if (printable / s.length < 0.95) score -= 20;
  return score;
}

function unescapeJsString(raw) {
  // raw = contents of a JS string literal (without quotes)
  return raw.replace(/\\(x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|n|r|t|b|f|v|0|\\|'|"|`|\/)/g,
    (m, esc) => {
      if (esc[0] === 'x') return String.fromCharCode(parseInt(esc.slice(1), 16));
      if (esc[0] === 'u') {
        if (esc[1] === '{') return String.fromCodePoint(parseInt(esc.slice(2, -1), 16));
        return String.fromCharCode(parseInt(esc.slice(1), 16));
      }
      return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }[esc] || esc;
    });
}

// Extract long string literals (single, double or backtick quoted).
function longStrings(src, minLen) {
  const out = [];
  const re = /'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\])*)`/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const raw = m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]);
    if (raw && raw.length >= minLen) out.push(unescapeJsString(raw));
  }
  return out;
}

/* ---------- mode 1: Entity HexEncoding ---------- */
function decodeEntities(src) {
  // Browsers do NOT decode entities inside <script>/<style>, and the
  // protector leaves those blocks untouched — so leave them byte-identical.
  const parts = src.split(/(<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>)/gi);
  let count = 0;
  const out = parts.map(part => {
    if (/^<(script|style)\b/i.test(part)) return part;
    return part.replace(/&#(?:x([0-9a-fA-F]+)|(\d+));/g, (m, hex, dec) => {
      count++;
      const cp = hex !== undefined ? parseInt(hex, 16) : parseInt(dec, 10);
      try { return String.fromCodePoint(cp); } catch (e) { return m; }
    });
  }).join('');
  return { text: out, count };
}

/* ---------- mode 2: JS Wrapper (Base64) ---------- */
function tryBase64Wrapper(src) {
  if (!/document\.write/.test(src) || !/atob\s*\(/.test(src)) return null;
  let best = null;
  for (const cand of longStrings(src, 100)) {
    const b64 = cand.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) continue;
    let decoded;
    try { decoded = Buffer.from(b64, 'base64').toString('utf8'); } catch (e) { continue; }
    const score = htmlScore(decoded);
    if (score > 5 && (!best || score > best.score)) best = { text: decoded, score };
  }
  return best ? best.text : null;
}

/* ---------- mode 3: JS Wrapper (Heavy, shift cipher) ---------- */
// Real Heavy output (verified 2026-12-28): the page is a numeric array of
// shifted code points inside a Function("...") string, restored with
// String.fromCodePoint(arr[i]-KEY) then document.write. Parse statically.
function tryHeavyNumericArray(src) {
  if (!/fromCodePoint/.test(src) || !/document\.write/.test(src)) return null;
  const arrays = [];
  const arrRe = /\[([\d,\s]{500,})\]/g;
  let m;
  while ((m = arrRe.exec(src)) !== null) {
    const nums = m[1].split(',').map(s => parseInt(s, 10)).filter(n => Number.isFinite(n));
    if (nums.length >= 100) arrays.push(nums);
  }
  if (!arrays.length) return null;
  arrays.sort((a, b) => b.length - a.length);
  const nums = arrays[0];
  // Shift keys: fromCodePoint(x - K) / (x + K) first, then scan small shifts.
  const shifts = [];
  const keyRe = /fromCodePoint\([^)]*?([+-])\s*(\d{1,6})\)/g;
  while ((m = keyRe.exec(src)) !== null) {
    const k = parseInt(m[2], 10);
    shifts.push(m[1] === '-' ? -k : k);
  }
  for (let k = 1; k <= 256; k++) shifts.push(-k, k);
  shifts.push(0);
  let best = null;
  const seen = new Set();
  for (const shift of shifts) {
    if (seen.has(shift)) continue;
    seen.add(shift);
    // Quick probe on the first chunk before building the whole page.
    let probe = '';
    let ok = true;
    for (let i = 0; i < Math.min(nums.length, 2000); i++) {
      const cp = nums[i] + shift;
      if (cp < 0 || cp > 0x10ffff) { ok = false; break; }
      probe += String.fromCodePoint(cp);
    }
    if (!ok || htmlScore(probe) <= 5) continue;
    let out = '';
    for (let i = 0; i < nums.length; i += 8192) {
      out += String.fromCodePoint(...nums.slice(i, i + 8192).map(n => n + shift));
    }
    const score = htmlScore(out);
    if (score > 5 && (!best || score > best.score)) best = { text: out, score, shift };
    if (best && best.score >= 20) break;
  }
  return best ? { text: best.text, shift: best.shift } : null;
}

function tryHeavyWrapper(src) {
  const numeric = tryHeavyNumericArray(src);
  if (numeric) return numeric;
  if (!/Function\s*\(/.test(src) && !/fromCharCode/.test(src)) return null;
  if (!/charCodeAt/.test(src)) return null;
  // Candidate payload = longest string literal in the file.
  const cands = longStrings(src, 100).sort((a, b) => b.length - a.length);
  if (!cands.length) return null;
  const payload = cands[0];
  // Shifts to try: keys mentioned near charCodeAt arithmetic first,
  // then every possible shift. Score each result as HTML; keep the best.
  const shifts = [];
  const keyRe = /charCodeAt\([^)]*\)\s*([+-])\s*(\d{1,6})/g;
  let m;
  while ((m = keyRe.exec(src)) !== null) {
    const k = parseInt(m[2], 10) % 65536;
    shifts.push(m[1] === '-' ? k : -k); // decode shift = inverse of encode op seen
    shifts.push(-k, k);
  }
  for (let k = 1; k < 256; k++) shifts.push(k, -k);
  let best = null;
  const seen = new Set();
  for (const shift of shifts) {
    if (seen.has(shift)) continue;
    seen.add(shift);
    let out = '';
    for (let i = 0; i < payload.length; i++) {
      out += String.fromCharCode((payload.charCodeAt(i) + shift) & 0xffff);
    }
    const score = htmlScore(out);
    if (score > 5 && (!best || score > best.score)) best = { text: out, score, shift };
    if (best && best.score >= 20) break;
  }
  return best ? { text: best.text, shift: best.shift } : null;
}

/* ---------- light beautify (only if protector minified the page) ---------- */
function maybeBeautify(page) {
  const lines = page.split('\n').length;
  if (lines > 30 || page.length < 3000) return page; // already formatted: keep exact
  // Minified: put block tags on their own lines with simple indentation.
  // Script/style bodies are left untouched apart from surrounding newlines.
  const tokens = page.replace(/>\s+</g, '>\n<').split('\n');
  let depth = 0;
  const voidTags = /^<(meta|link|br|hr|img|input|source|area|base|col|embed|track|wbr)\b/i;
  return tokens.map(line => {
    const t = line.trim();
    if (!t) return '';
    if (/^<\//.test(t)) depth = Math.max(0, depth - 1);
    const indented = '  '.repeat(depth) + t;
    if (/^<[a-zA-Z][^>]*[^/]>$/.test(t) && !voidTags.test(t) &&
        !/^<(script|style)\b/i.test(t)) depth++;
    return indented;
  }).join('\n') + '\n';
}

/* ---------- main ---------- */
function decode(src) {
  // Heavy / Base64 wrappers first: their payloads contain no entity markup.
  const heavy = tryHeavyWrapper(src);
  if (heavy) return { mode: 'JS Wrapper (Heavy) — shift cipher', text: heavy.text, detail: 'shift ' + heavy.shift };
  const b64 = tryBase64Wrapper(src);
  if (b64) return { mode: 'JS Wrapper — Base64', text: b64, detail: '' };
  const ent = decodeEntities(src);
  // Require a real entity density so plain pages are not claimed.
  if (ent.count >= 50 && ent.count / Math.max(src.length, 1) > 0.01) {
    return { mode: 'Entity HexEncoding', text: ent.text, detail: ent.count + ' entities decoded' };
  }
  return null;
}

function main() {
  const [input, output, reportPath] = process.argv.slice(2);
  if (!input || !output) fail(1, 'usage: node OBFUSECURE_DECODER.js <input.html> <output.html> [report.json]');
  const started = Date.now();
  const src = fs.readFileSync(input, 'utf8');
  const result = decode(src);
  if (!result) fail(4, 'Not Obfusecure-protected (or already decoded): no entity payload, Base64 wrapper or shift-cipher wrapper found.');
  // Protector's self-removing-script tail is not part of the original page.
  result.text = result.text.replace(/\s*document\.currentScript\s*&&\s*document\.currentScript\.remove\(\);\s*(?=<\/script>)/g, '\n');
  let page = maybeBeautify(result.text);
  if (!/<!doctype/i.test(page) && /<html[\s>]/i.test(page)) page = '<!DOCTYPE html>\n' + page;
  fs.writeFileSync(output, page, 'utf8');
  const title = (page.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  const report = {
    protector: 'Codeveil / Obfusecure HTML Obfuscator',
    mode: result.mode,
    detail: result.detail,
    inputBytes: Buffer.byteLength(src, 'utf8'),
    outputBytes: Buffer.byteLength(page, 'utf8'),
    outputLines: page.split('\n').length,
    title: title.trim(),
    zeroXCount: (page.match(/_0x/g) || []).length,
    ms: Date.now() - started,
  };
  if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) main();
module.exports = { decode, decodeEntities, tryBase64Wrapper, tryHeavyWrapper, tryHeavyNumericArray };
