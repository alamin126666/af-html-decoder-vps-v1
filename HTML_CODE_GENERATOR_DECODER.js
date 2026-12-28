#!/usr/bin/env node
/*
 * HTML_CODE_GENERATOR_DECODER.js
 * Decoder for html-code-generator.com "HTML Encrypt And Decrypt Tool" output.
 * One engine, all 3 modes:
 *   Normal : document.write(unescape('...'))            escape() encoding, %uXXXX for non-ASCII
 *   Full   : document.write(unescape('...'))            every char %XX (non-ASCII destroyed by
 *                                                        the encoder itself -> %<last hex digit>)
 *   UTF-8  : document.write(decodeURIComponent('...'))  encodeURIComponent encoding
 * Fully static: sample code is never executed. Plain / already-decoded input exits 4.
 * Usage: node HTML_CODE_GENERATOR_DECODER.js <input.html> <output.html> [report.json]
 */
'use strict';
const fs = require('fs');

function fail(msg, code) {
  console.error(msg);
  process.exit(code || 1);
}

// JS unescape() semantics: %uXXXX -> code unit, %XX -> Latin-1 char, rest literal.
function jsUnescape(s) {
  return s.replace(/%u([0-9a-fA-F]{4})|%([0-9a-fA-F]{2})/g, (m, u, h) =>
    String.fromCharCode(parseInt(u || h, 16)));
}

// Find document.write(unescape('...')) / document.write(decodeURIComponent('...'))
// wrappers. Payload is a single-quoted JS string; \' inside is an escaped quote.
function findWrappers(src) {
  const out = [];
  const re = /document\.write\s*\(\s*(unescape|decodeURIComponent)\s*\(\s*'/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    let i = re.lastIndex, buf = '', closed = false;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\\' && i + 1 < src.length) { buf += ch + src[i + 1]; i += 2; continue; }
      if (ch === "'") { closed = true; break; }
      buf += ch; i++;
    }
    if (closed && buf.length > 40) out.push({ fn: m[1], payload: buf, start: m.index, end: i });
  }
  return out;
}

function classify(fn, payload) {
  if (fn === 'decodeURIComponent') return 'utf8';
  // Full mode: letters/digits are %XX encoded too. Normal leaves them literal.
  const literal = (payload.replace(/%u[0-9a-fA-F]{4}|%[0-9a-fA-F]{2}/g, '').match(/[A-Za-z0-9]/g) || []).length;
  const encoded = (payload.match(/%[0-9a-fA-F]{2}/g) || []).length;
  return literal < encoded * 0.5 ? 'full' : 'normal';
}

function decodeOnce(wrapper) {
  const mode = classify(wrapper.fn, wrapper.payload);
  let text;
  if (mode === 'utf8') {
    // Encoder backslash-escapes single quotes for the JS string wrapper;
    // decodeURIComponent does not undo that, so undo it here (only \').
    const cleaned = wrapper.payload.replace(/\\'/g, "'");
    try { text = decodeURIComponent(cleaned); }
    catch (e) { text = jsUnescape(cleaned); } // tolerate stray % sequences
  } else {
    text = jsUnescape(wrapper.payload.replace(/\\'/g, "'"));
  }
  return { mode, text };
}

function main() {
  const [input, output, reportPath] = process.argv.slice(2);
  if (!input || !output) fail('usage: node HTML_CODE_GENERATOR_DECODER.js <input.html> <output.html> [report.json]', 2);
  const t0 = Date.now();
  const src = fs.readFileSync(input, 'utf8');

  const hasMarker = /html-code-generator\.com/i.test(src);
  let wrappers = findWrappers(src);
  if (!wrappers.length) fail('not html-code-generator encrypted / already decoded', 4);
  // Largest payload wins (real page, not a decoy snippet).
  wrappers.sort((a, b) => b.payload.length - a.payload.length);

  let { mode, text } = decodeOnce(wrappers[0]);
  const modes = [mode];
  // Nested re-encryption: keep peeling while another wrapper is the whole content.
  for (let depth = 0; depth < 5; depth++) {
    const inner = findWrappers(text);
    if (!inner.length) break;
    inner.sort((a, b) => b.payload.length - a.payload.length);
    if (inner[0].payload.length < text.length * 0.5) break;
    const next = decodeOnce(inner[0]);
    modes.push(next.mode);
    text = next.text;
  }

  if (!/<(html|head|body|div|script|style|title)[\s>]/i.test(text)) {
    fail('decoded payload is not HTML', 4);
  }
  // Fragment snippet (tool also encrypts snippets): wrap so output is a valid page.
  let wrapped = false;
  if (!/<html[\s>]/i.test(text)) {
    text = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8"/>\n</head>\n<body>\n' +
      text + '\n</body>\n</html>\n';
    wrapped = true;
  }
  if (!text.endsWith('\n')) text += '\n';

  fs.writeFileSync(output, text, 'utf8');
  const title = (text.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
  const report = {
    engine: 'html-code-generator',
    modes,
    marker: hasMarker,
    wrappedFragment: wrapped,
    inputBytes: Buffer.byteLength(src),
    outputBytes: Buffer.byteLength(text),
    lines: text.split('\n').length,
    title,
    _0x: (text.match(/_0x/g) || []).length,
    // Full mode only: encoder destroys non-ASCII into %<digit>; count leftovers.
    fullModeLossyArtifacts: mode === 'full'
      ? (text.match(/%[0-9a-fA-F](?![0-9a-fA-F])/g) || []).length : 0,
    ms: Date.now() - t0,
  };
  if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}

main();
