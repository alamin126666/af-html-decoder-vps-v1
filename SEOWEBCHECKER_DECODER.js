#!/usr/bin/env node
/* SEO Web Checker HTML Obfuscator decoder — one engine, all observed modes.
   Modes: Base64 wrapper, Hex Entity, Decimal Entity, Unicode Escape,
          Rename/Minify (plain), Multi-Layer (Base64 -> Decimal Entity).
   Static only: sample code is never executed.
   Usage: node SEOWEBCHECKER_DECODER.js <input.html> <output.html> [report.json]
   Exit 4 = plain / already decoded / not this protector. */
const fs = require('fs');

function b64utf8(b64) { return Buffer.from(b64.replace(/\s/g, ''), 'base64').toString('utf8'); }
function entityDecode(s) {
  return s.replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
          .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
}
function jsStringDecode(s) {
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
          .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
          .replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t')
          .replace(/\\"/g, '"').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
}

function peelOnce(s) {
  let m;
  // Multi-layer / IIFE: var _=atob("...");document.write(decodeURIComponent(escape(_)))
  if ((m = s.match(/atob\(\s*["']([A-Za-z0-9+/=\s]{100,})["']\s*\)/)) && /document\.write/.test(s)) {
    const inner = b64utf8(m[1]);
    if (inner.length > 50) return { mode: /&#\d+;/.test(inner) ? 'Multi-Layer (Base64+Entity)' : 'Base64 Wrapper', out: inner };
  }
  // Unicode escape: document.write("\u003c...")
  if ((m = s.match(/document\.write\(\s*"((?:\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|[^"\\]){100,})"\s*\)/)) && /\\u00/.test(m[1])) {
    return { mode: 'Unicode Escape', out: jsStringDecode(m[1]) };
  }
  // Hex entity: whole page &#xNN;
  const hex = (s.match(/&#x[0-9a-fA-F]+;/g) || []).length;
  if (hex > 50 && hex / Math.max(1, s.length) > 0.02) return { mode: 'Hex Entity', out: entityDecode(s) };
  // Decimal entity: &#60; etc. (tags/quotes encoded, text plain)
  const dec = (s.match(/&#\d+;/g) || []).length;
  if (dec > 20 && /&#60;|&#x3c;/i.test(s)) return { mode: 'Decimal Entity', out: entityDecode(s) };
  return null;
}

function restoreRenamed(s, notes) {
  // Rename IDs/Classes mode: body uses _0,_1.. while CSS/JS keep originals.
  const renamedClasses = [...new Set([...s.matchAll(/class="(_\d+)"/g)].map(x => x[1]))]
    .sort((a, b) => +a.slice(1) - +b.slice(1));
  if (!renamedClasses.length) return s;
  const cssClasses = [];
  for (const st of s.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi))
    for (const c of st[1].matchAll(/\.([A-Za-z][\w-]*)\s*[,{]/g))
      if (!cssClasses.includes(c[1])) cssClasses.push(c[1]);
  const used = new Set([...s.matchAll(/class="([^"]+)"/g)].flatMap(x => x[1].split(/\s+/)));
  const unused = cssClasses.filter(c => !used.has(c));
  const map = {};
  renamedClasses.forEach((r, i) => { if (unused[i]) map[r] = unused[i]; });
  if (Object.keys(map).length) {
    s = s.replace(/class="([^"]+)"/g, (_, v) => 'class="' + v.split(/\s+/).map(c => map[c] || c).join(' ') + '"');
    notes.push('renamed classes restored from CSS selector order: ' + JSON.stringify(map));
  }
  // Missing getElementById target -> renamed id on interactive element (a/button/input), else last renamed id
  const ids = new Set([...s.matchAll(/id="([^"]+)"/g)].map(x => x[1]));
  const wanted = [...new Set([...s.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(x => x[1]))].filter(i => !ids.has(i));
  for (const w of wanted) {
    const inter = s.match(new RegExp('<(a|button|input)\\b[^>]*\\bid="(_\\d+)"', 'i'));
    const any = [...s.matchAll(/id="(_\d+)"/g)].pop();
    const target = inter ? inter[2] : (any && any[1]);
    if (target) { s = s.replace(`id="${target}"`, `id="${w}"`); notes.push(`renamed id ${target} restored to JS-referenced "${w}"`); }
  }
  const left = [...new Set([...s.matchAll(/(?:class|id)="(_\d+)"/g)].map(x => x[1]))];
  if (left.length) notes.push('irreversible renamed names left as-is (no CSS/JS reference): ' + left.join(','));
  return s;
}

function beautify(s) {
  s = s.replace(/>\s+</g, '><').trim();
  // CSS beautify inside <style>
  s = s.replace(/<style([^>]*)>([\s\S]*?)<\/style>/gi, (_, a, css) => {
    const pretty = css.trim().replace(/\s*\{\s*/g, ' {\n    ').replace(/;\s*/g, ';\n    ')
      .replace(/\s*\}\s*/g, '\n}\n').replace(/\n\s*\n/g, '\n').trim();
    return `<style${a}>\n${pretty}\n</style>`;
  });
  // Tag-per-line with simple indent
  const voidTags = new Set(['meta','link','br','hr','img','input','source','area','base','col','embed','track','wbr']);
  let depth = 0; const lines = [];
  for (const tok of s.split(/(<[^>]+>)/).filter(t => t.trim() !== '')) {
    if (!tok.startsWith('<')) { lines.push('  '.repeat(depth) + tok.trim()); continue; }
    const close = /^<\//.test(tok), name = (tok.match(/^<\/?([a-zA-Z][\w-]*)/) || [])[1]?.toLowerCase();
    if (close) depth = Math.max(0, depth - 1);
    if (name === 'style' || name === 'script') { lines.push('  '.repeat(depth) + tok); if (!close) depth++; continue; }
    lines.push('  '.repeat(depth) + tok);
    if (!close && name && !voidTags.has(name) && !/\/>$/.test(tok) && !/^<!/.test(tok)) depth++;
  }
  return lines.join('\n') + '\n';
}

function decode(input) {
  let s = input.replace(/^\uFEFF/, ''), modes = [], notes = [];
  for (let i = 0; i < 6; i++) {
    const p = peelOnce(s);
    if (!p) break;
    modes.push(p.mode); s = p.out;
  }
  const renamed = /class="_\d+"/.test(s) && /<style[\s\S]*?\.[A-Za-z][\w-]*\s*\{/.test(s);
  if (!modes.length && !renamed) return null; // plain / already decoded
  if (!modes.length && renamed) modes.push('Rename/Minify (plain)');
  s = restoreRenamed(s, notes);
  return { html: beautify(s), modes, notes };
}

if (require.main === module) {
  const [inp, outp, report] = process.argv.slice(2);
  if (!inp || !outp) { console.error('usage: node SEOWEBCHECKER_DECODER.js <input> <output> [report.json]'); process.exit(2); }
  const t0 = Date.now(), input = fs.readFileSync(inp, 'utf8');
  const r = decode(input);
  if (!r) { console.error('plain/already-decoded or unknown'); process.exit(4); }
  fs.writeFileSync(outp, r.html);
  const title = (r.html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '';
  const rep = { input: inp, output: outp, modes: r.modes, notes: r.notes, title,
    inBytes: Buffer.byteLength(input), outBytes: Buffer.byteLength(r.html),
    lines: r.html.split('\n').length, ms: Date.now() - t0,
    _0x: (r.html.match(/_0x/g) || []).length };
  if (report) fs.writeFileSync(report, JSON.stringify(rep, null, 2));
  console.log(JSON.stringify(rep));
}
module.exports = { decode };
