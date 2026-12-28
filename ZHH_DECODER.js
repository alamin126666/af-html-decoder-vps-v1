#!/usr/bin/env node
/* ZHH HTML Encrypter decoder — Strict mode (no password).
   Layers: hex string P -> Base64 -> bytes -> unshift (FIXED_KEY + (k % 7)) -> UTF-8 page.
   Password mode (USE_PWD=true): exits 5, password required — never guessed/brute-forced.
   Static only: sample code is never executed.
   Usage: node ZHH_DECODER.js <input.html> <output.html> [report.json]
   Exit 4 = plain / already decoded / not this protector. Exit 5 = password mode. */
const fs = require('fs');

function decode(input) {
  const s = input.replace(/^\uFEFF/, '');
  const isZhh = /ZHH HTML Encrypter|encrypted by ZHH|Encrypted by ZHH/i.test(s);
  const pm = s.match(/var\s+P\s*=\s*"([0-9a-fA-F]{200,})"/);
  if (!pm || !isZhh) return null;
  if (/USE_PWD\s*=\s*true/.test(s)) return { password: true };
  const km = s.match(/FIXED_KEY\s*=\s*(\d+)/);
  if (!km) return null;
  const key = parseInt(km[1], 10) & 0xff;
  const modM = s.match(/key\s*\+\s*\(\s*k\s*%\s*(\d+)\s*\)/);
  const mod = modM ? parseInt(modM[1], 10) : 7;
  const b64 = Buffer.from(pm[1], 'hex').toString('utf8');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64)) return null;
  const bytes = Buffer.from(b64.replace(/\s/g, ''), 'base64');
  const out = Buffer.alloc(bytes.length);
  for (let k = 0; k < bytes.length; k++) out[k] = (bytes[k] - (key + (k % mod))) & 0xff;
  let html = out.toString('utf8');
  if (!/<(!doctype|html|head|body|div|script|style)[\s>]/i.test(html)) return null;
  const notes = [];
  // Light beautify only if page is minified (formatted originals stay byte-exact)
  if (html.split('\n').length < 20 && html.length > 2000) {
    html = html.replace(/>\s+</g, '><').replace(/></g, '>\n<').trim() + '\n';
    notes.push('minified page light-beautified (tag-per-line)');
  }
  return { html, mode: 'Strict (hex+base64+shift, no password)', key, mod, notes };
}

if (require.main === module) {
  const [inp, outp, report] = process.argv.slice(2);
  if (!inp || !outp) { console.error('usage: node ZHH_DECODER.js <input> <output> [report.json]'); process.exit(2); }
  const t0 = Date.now(), input = fs.readFileSync(inp, 'utf8');
  const r = decode(input);
  if (!r) { console.error('plain/already-decoded or unknown'); process.exit(4); }
  if (r.password) { console.error('ZHH password mode: password required'); process.exit(5); }
  fs.writeFileSync(outp, r.html);
  const title = (r.html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
  const rep = { input: inp, output: outp, mode: r.mode, key: r.key, shiftMod: r.mod, notes: r.notes, title,
    inBytes: Buffer.byteLength(input), outBytes: Buffer.byteLength(r.html),
    lines: r.html.split('\n').length, ms: Date.now() - t0,
    _0x: (r.html.match(/_0x/g) || []).length,
    mojibake: (r.html.match(/Ã|â€|�/g) || []).length };
  if (report) fs.writeFileSync(report, JSON.stringify(rep, null, 2));
  console.log(JSON.stringify(rep));
}
module.exports = { decode };
