#!/usr/bin/env node
/*
 * GX SHIELD Engine decoder (static, sample code is NEVER executed)
 * Usage: node GX_SHIELD_DECODER.js <input.html> <output.html> [report.json]
 * Exit 4 = not GX SHIELD / already decoded.
 *
 * Protector: GX SHIELD OFFICIAL (@NIROB_GX_LEADER).
 * Layers reversed statically:
 *  1. Anti-copy / PC-blackout loader guard (dropped, never run)
 *  2. CJK-char payload: each char = 0x4E00 + ((byte*59 + (i%131)) % 0x3800)
 *  3. Byte array reversed
 *  4. Per-byte subtract ((i*23+9)&0xff), XOR with repeating key _k
 *  5. Result is Base64 of the UTF-8 original page
 * Constants are parsed from the loader so per-file variants still decode.
 */
'use strict';
const fs = require('fs');

function fail(msg, code) {
  console.error(msg);
  process.exit(code || 1);
}

function parseIntAuto(s) {
  return /^0x/i.test(s) ? parseInt(s, 16) : parseInt(s, 10);
}

function main() {
  const [inp, outp, reportPath] = process.argv.slice(2);
  if (!inp || !outp) fail('usage: GX_SHIELD_DECODER.js in.html out.html [report.json]', 2);
  const html = fs.readFileSync(inp, 'utf8');

  if (!html.includes('GX SHIELD OFFICIAL') || !html.includes('gxStage')) {
    fail('not GX SHIELD / already decoded', 4);
  }
  const km = html.match(/const\s+_k\s*=\s*"([^"]*)"\s*;/);
  const pm = html.match(/const\s+_p\s*=\s*"([^"]*)"\s*;/);
  if (!km || !pm || pm[1].length < 1000) fail('GX payload/key not found', 4);
  const key = km[1];
  const payload = pm[1];

  // Loader constants (defaults = observed sample), parsed per file.
  let base = 0x4E00, mul = 59, modI = 131, modV = 0x3800, kMul = 23, kAdd = 9;
  let m = html.match(/charCodeAt\(i\)\s*-\s*(0x[0-9a-fA-F]+|\d+)/);
  if (m) base = parseIntAuto(m[1]);
  m = html.match(/\(\(b\s*\*\s*(\d+)\s*\+\s*\(i\s*%\s*(\d+)\)\)\s*%\s*(0x[0-9a-fA-F]+|\d+)\)/);
  if (m) { mul = +m[1]; modI = +m[2]; modV = parseIntAuto(m[3]); }
  m = html.match(/\(i\s*\*\s*(\d+)\s*\+\s*(\d+)\)\s*&\s*0xff/);
  if (m) { kMul = +m[1]; kAdd = +m[2]; }

  // Invert CJK mapping. Precompute per residue class for speed:
  // target = (b*mul + r) % modV  =>  b lookup by (r, target).
  const rev = new Array(payload.length);
  const lut = new Map();
  for (let i = 0; i < payload.length; i++) {
    const target = payload.charCodeAt(i) - base;
    const r = i % modI;
    const lk = r + ':' + target;
    let b = lut.get(lk);
    if (b === undefined) {
      b = 0;
      for (let cand = 0; cand < 256; cand++) {
        if (((cand * mul + r) % modV) === target) { b = cand; break; }
      }
      lut.set(lk, b);
    }
    rev[i] = b;
  }
  rev.reverse();

  let b64 = '';
  for (let i = 0; i < rev.length; i++) {
    const orig = (rev[i] - ((i * kMul + kAdd) & 0xff) + 256) & 0xff;
    b64 += String.fromCharCode(orig ^ key.charCodeAt(i % key.length));
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) fail('GX decode: result is not Base64', 3);
  const decoded = Buffer.from(b64, 'base64').toString('utf8');
  if (!/<html[\s>]/i.test(decoded) || !/<\/html>/i.test(decoded)) {
    fail('GX decode: result is not a full HTML page', 3);
  }
  const ox = (decoded.match(/\b_0x[0-9a-fA-F]{3,}\b/g) || []).length;
  if (ox >= 20) fail('GX decode: inner JS still obfuscated', 3);

  const finalHtml = decoded.endsWith('\n') ? decoded : decoded + '\n';
  fs.writeFileSync(outp, finalHtml, 'utf8');
  if (reportPath) {
    const title = (decoded.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1].trim();
    fs.writeFileSync(reportPath, JSON.stringify({
      engine: 'GX SHIELD Engine', protector: 'GX SHIELD OFFICIAL',
      inputBytes: Buffer.byteLength(html), outputBytes: Buffer.byteLength(finalHtml),
      payloadChars: payload.length, title, oxCount: ox, static: true,
    }, null, 2));
  }
  console.log('GX SHIELD decoded:', Buffer.byteLength(html), '->', Buffer.byteLength(finalHtml));
}
main();
