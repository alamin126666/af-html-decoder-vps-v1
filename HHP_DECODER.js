#!/usr/bin/env node
// HHP DECODER — static decoder for @HHP_VIP / Master Web Toolkit (M6) protection.
// Sample code is NEVER executed: every layer is parsed and reversed as data.
// Usage: node HHP_DECODER.js <input.html> <output.html> [report.json]
// Exit 4 = already decoded / not HHP protected.
const fs = require('fs');

function fail(msg, code) { console.error('HHP DECODER: ' + msg); process.exit(code || 1); }

// Extract a balanced [...] literal starting at index i (string-aware).
function balanced(src, i) {
  let depth = 0, instr = false, esc = false;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (instr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') instr = false;
    } else {
      if (c === '"') instr = true;
      else if (c === '[') depth++;
      else if (c === ']') { depth--; if (depth === 0) return src.slice(i, j + 1); }
    }
  }
  throw new Error('unbalanced array literal');
}
function parseArr(src, i) { return JSON.parse(balanced(src, i)); }

// Find all top-level pass blocks: {let _a=N,_b=N,_fb=(N^_k[0])&255,_bb=(N^_k2[0])&255;for(...){...}}
// Returns [{initA,initB,ops:[...],mask,mul,addA,addB,sboxIdx}]
function parsePasses(src) {
  const passes = [];
  const re = /\{let\s+(_0x[0-9a-f]+)=(\d+),(_0x[0-9a-f]+)=(\d+),(_0x[0-9a-f]+)=\((\d+)\^(_0x[0-9a-f]+)\[0\]\)&255,(_0x[0-9a-f]+)=\((\d+)\^(_0x[0-9a-f]+)\[0\]\)&255;for\(let\s+(_0x[0-9a-f]+)=0;/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const [, dfName, initA, msName, initB, fbName, , keyAName, bbName, , keyBName, iName] = m;
    // pass body until the closing of this block: find update statements
    const tail = src.slice(m.index, m.index + 2500);
    const upd = tail.match(new RegExp(dfName + '=\\(' + dfName + '\\*(\\d+)\\+(\\d+)\\)&255;' + msName + '=\\(' + msName + '\\+(\\d+)\\+\\(' + iName + '&7\\)\\)&255;'));
    if (!upd) continue;
    const body = tail.slice(0, upd.index);
    const ops = [];
    // statements assigning the working var, in order
    const stmtRe = /(_0x[0-9a-f]+)=([^;]+);/g;
    let s, sboxIdx = -1, mask = 63;
    while ((s = stmtRe.exec(body)) !== null) {
      const rhs = s[2];
      if (rhs.includes(fbName) && rhs.includes(bbName)) continue; // final feedback xor
      let mm;
      if ((mm = rhs.match(/(_0x[0-9a-f]+)\[(\d+)\]\[\(_0x[0-9a-f]+\^_0x[0-9a-f]+\)&255\]/))) {
        ops.push('sbox'); sboxIdx = parseInt(mm[2], 10);
      } else if ((mm = rhs.match(/>>>(\d+)\)\|\(/))) {
        ops.push('rot' + mm[1]);
      } else if (rhs.includes('-' + msName)) {
        ops.push('sub');
      } else if (rhs.includes('^' + dfName + '^')) {
        ops.push('xor');
        const mk = rhs.match(new RegExp('\\(' + iName + '&(\\d+)\\)'));
        if (mk) mask = parseInt(mk[1], 10);
      }
    }
    if (ops.length >= 3) passes.push({
      initA: +initA, initB: +initB, ops, mask, sboxIdx,
      mul: +upd[1], addA: +upd[2], addB: +upd[3], keyAName, keyBName,
    });
  }
  return passes;
}

function runPass(data, pass, sbox, keyA, keyB) {
  let df = pass.initA, ms = pass.initB;
  let fb = (pass.initA ^ keyA[0]) & 255, bb = (pass.initB ^ keyB[0]) & 255;
  for (let i = 0; i < data.length; i++) {
    const c = data[i]; let p = c;
    const ce = keyA[i & 3], cf = keyB[i & 3];
    for (const op of pass.ops) {
      if (op === 'sbox') p = sbox[pass.sboxIdx][(p ^ ce) & 255];
      else if (op === 'sub') p = (p - ms) & 255;
      else if (op === 'xor') p = (p ^ df ^ cf ^ (i & pass.mask)) & 255;
      else if (op.startsWith('rot')) { const r = +op.slice(3); p = ((p >>> r) | (p << (8 - r))) & 255; }
    }
    p = (p ^ fb ^ bb) & 255;
    data[i] = p; fb = p; bb = c;
    df = (df * pass.mul + pass.addA) & 255;
    ms = (ms + pass.addB + (i & 7)) & 255;
  }
}
const le = x => [x & 255, (x >>> 8) & 255, (x >>> 16) & 255, (x >>> 24) & 255];
function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

function decode(html) {
  if (!html.includes('@HHP_VIP') || !html.includes('Master Web Toolkit') ||
      !html.includes('__M6_P_HASH__')) return null;
  const scriptM = html.match(/<script>([\s\S]*?)<\/script>/);
  if (!scriptM) return null;
  const js = scriptM[1];

  // ---- Outer layer data ----
  // sboxes: const _t=Date.now(),_sbox=[[..256..],[..256..]];
  const sbM = js.match(/Date\.now\(\),(_0x[0-9a-f]+)=\[\[/);
  if (!sbM) throw new Error('outer sbox not found');
  const sboxOuter = parseArr(js, js.indexOf('=[[', sbM.index) + 1);
  // declarations after sbox: const _alpha=[65 syms],_meta=[[..]x24],_order=[24],_blocks=[24 strings]
  const after = js.slice(sbM.index);
  const declM = after.match(/const\s+(_0x[0-9a-f]+)=\[/);
  if (!declM) throw new Error('payload declarations not found');
  let pos = sbM.index + declM.index + declM[0].length - 1;
  const alpha = parseArr(js, pos); pos += balanced(js, pos).length;
  pos = js.indexOf('=[', pos) + 1;
  const meta = parseArr(js, pos); pos += balanced(js, pos).length;
  pos = js.indexOf('=[', pos) + 1;
  const order = parseArr(js, pos); pos += balanced(js, pos).length;
  pos = js.indexOf('=[', pos) + 1;
  const blocks = parseArr(js, pos);
  const N = blocks.length;
  if (alpha.length !== 65 || meta.length !== N || order.length !== N)
    throw new Error('payload shape mismatch');

  // shard extraction constants (parsed, with sample defaults)
  const shardM = js.match(/let\s+_pH=\((0x[0-9a-fA-F]+)\^\(\w+\*(0x[0-9a-fA-F]+)\)\)>>>0/);
  const seedA = shardM ? parseInt(shardM[1], 16) : 0x9e3779b9;
  const seedB = shardM ? parseInt(shardM[2], 16) : 0x45d9f3b;
  const strideM = js.match(/charCodeAt\(\(_q\*(\d+)\)%(\d+)\)/);
  const stride = strideM ? +strideM[1] : 5, strideMod = strideM ? +strideM[2] : 120;

  const std = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const map = {};
  for (let i = 0; i < 64; i++) map[alpha[i]] = std[i];
  map[alpha[64]] = '=';
  let c290f = 0x811c9dc5;
  const shards = new Array(N);
  for (let b = 0; b < N; b++) {
    const blk = blocks[b], fL = blk.length;
    let pH = (seedA ^ Math.imul(b, seedB)) >>> 0;
    for (let q = 0; q < 24; q++) {
      const cu = blk.charCodeAt((q * stride) % strideMod) & 0xFFFF;
      pH = (Math.imul(pH ^ cu, 0x01000193) ^ (cu << (q & 15))) >>> 0;
    }
    const st = (meta[b][0] ^ (pH & 0x7FFFFFFF)) >>> 0;
    const ln = (meta[b][1] ^ ((pH >>> 11) & 0xFFFF)) >>> 0;
    shards[b] = blk.slice(st, st + ln);
    const tCu = blk.charCodeAt(fL - 3) & 0xFFFF, hCu = blk.charCodeAt(st - 3) & 0xFFFF;
    c290f = (Math.imul(c290f ^ fL ^ pH, 0x01000193) ^ (tCu << 7) ^ hCu) >>> 0;
  }
  let joined = '';
  for (let l = 0; l < N; l++) joined += shards[order[l]];
  let b64 = '';
  for (const ch of joined) b64 += (ch in map ? map[ch] : ch);
  let data = Buffer.from(b64, 'base64');

  // header hash + env fingerprint keys
  const commentM = html.match(/<!--([\s\S]*?)-->/);
  if (!commentM) throw new Error('credit header comment not found');
  const norm = commentM[1].replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  const headerHash = fnv(norm);
  let envBits = 0;
  const envM = js.match(/\|=1;[\s\S]{0,900}?\|=128;/);
  if (envM) for (const b of envM[0].matchAll(/\|=(\d+);/g)) envBits |= +b[1];
  if (!envBits) envBits = 255;
  const envKey = Math.imul(envBits, 0x9e3779b9) >>> 0;

  // mk pass (keyed by shard checksum c290f)
  const mkM = js.match(/_mkR=\(_mkB\[0\]\^_mkB\[2\]\^(0x[0-9a-fA-F]+|\d+)\)&255/);
  const mkXor = mkM ? parseInt(mkM[1]) : 0x3C;
  const mkAddM = js.match(/_mkR=\(_mkR\+_c\+\(_i&15\)\+(\d+)\)&255/);
  const mkAdd = mkAddM ? +mkAddM[1] : 19;
  const mkB = le(c290f);
  let mkR = (mkB[0] ^ mkB[2] ^ mkXor) & 255;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    data[i] = (c ^ mkB[i & 3] ^ mkR) & 255;
    mkR = (mkR + c + (i & 15) + mkAdd) & 255;
  }
  // outer sbox passes (2) keyed by headerHash / envKey
  const outerPasses = parsePasses(js);
  if (outerPasses.length < 2) throw new Error('outer passes not parsed: ' + outerPasses.length);
  for (const p of outerPasses.slice(0, 2)) runPass(data, p, sboxOuter, le(headerHash), le(envKey));
  const innerJs = data.subarray(32).toString('utf8');
  if (!innerJs.startsWith('(function')) throw new Error('outer layer did not open');

  // ---- Inner layer: base64 vault + 4 sbox passes -> JSON parts ----
  const pHashM = js.match(/(_0x[0-9a-f]+)=(\d+);window\.__M6_P_HASH__=/);
  const pHash = pHashM ? (+pHashM[2]) >>> 0 : 2654435769;
  const b64M = innerJs.match(/="([A-Za-z0-9+/=]{10000,})"/);
  if (!b64M) throw new Error('inner base64 not found');
  let vaultData = Buffer.from(b64M[1], 'base64');
  const sb2M = innerJs.match(/new Uint8Array\(_0x[0-9a-f]+\),(_0x[0-9a-f]+)=\[\[/);
  if (!sb2M) throw new Error('inner sbox not found');
  const sboxInner = parseArr(innerJs, innerJs.indexOf('=[[', sb2M.index) + 1);
  const kM = innerJs.match(/const\s+_kA=(\d+)>>>0,_kB=\(window\.__M6_P_HASH__!==undefined\?\(\(window\.__M6_P_HASH__\^(-?\d+)\)>>>0\):\((\d+)>>>0\)\)/);
  if (!kM) throw new Error('inner keys not found');
  const kA = (+kM[1]) >>> 0;
  const kB = ((pHash ^ (parseInt(kM[2], 10) >>> 0)) >>> 0);
  const innerPasses = parsePasses(innerJs);
  if (innerPasses.length < 4) throw new Error('inner passes not parsed: ' + innerPasses.length);
  for (const p of innerPasses.slice(0, 4)) runPass(vaultData, p, sboxInner, le(kA), le(kB));
  const vault = JSON.parse(vaultData.subarray(32).toString('utf8'));

  // ---- Vault parts: [k,step,rot,mask,add,base64] each ----
  const partM = innerJs.match(/_pp=\(_k\^(0x[0-9a-fA-F]+)\)&255,_pc=\(_st\^(0x[0-9a-fA-F]+)\)&255/);
  const ppXor = partM ? parseInt(partM[1]) : 0x5A;
  const pcXor = partM ? parseInt(partM[2]) : 0xA5;
  function part(d) {
    if (!d || !d[5]) return '';
    let k = d[0]; const st = d[1], rt = d[2], mk = d[3], ad = d[4];
    const raw = Buffer.from(d[5], 'base64');
    const bf = Buffer.alloc(raw.length);
    let pp = (k ^ ppXor) & 255, pc = (st ^ pcXor) & 255;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      let v = ((c >>> rt) | (c << (8 - rt))) & 255;
      v = (v - ad) & 255;
      v = (v ^ k ^ pp ^ pc) & 255;
      bf[i] = v; pp = v; pc = c;
      k = (k + st + (i & mk)) & 255;
    }
    return bf.subarray(16).toString('utf8');
  }
  const bodyAttrs = JSON.parse(part(vault[0]) || '[]');
  const extUrls = (vault[1] || []).map(part).filter(Boolean);
  const bodyHtml = part(vault[2]);
  const inlineScripts = (vault[3] || []).map(part);
  let cssList = (vault[4] || []).map(part);
  const title = part(vault[5]);
  const loaderHtml = part(vault[6]);

  // Drop protector-added anti-select CSS block (not part of original page).
  cssList = cssList.filter(c => !(c.includes('-webkit-user-select:none!important') && c.trim().length < 400));

  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const attrEsc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  let out = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="UTF-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
    '<title>' + esc(title) + '</title>\n';
  for (const css of cssList) out += '<style>' + css + '</style>\n';
  out += '</head>\n<body';
  for (const [k, v] of bodyAttrs) out += ' ' + k + '="' + attrEsc(v) + '"';
  out += '>\n' + (loaderHtml || '') + bodyHtml + '\n';
  for (const u of extUrls) out += '<script src="' + attrEsc(u) + '"></script>\n';
  for (let s of inlineScripts) {
    // Drop protector-added global-export tail.
    s = s.replace(/;\(function\(_g\)\{if\(!_g\)return;[\s\S]*?\}\)\(typeof window!=="undefined"\?window:[\s\S]*?\);\s*$/, '');
    out += '<script>' + s + '</script>\n';
  }
  out += '</body>\n</html>\n';
  return { html: out, title, blocks: N, outerPasses: outerPasses.length, innerPasses: innerPasses.length };
}

function main() {
  const [inp, outp, report] = process.argv.slice(2);
  if (!inp || !outp) fail('usage: node HHP_DECODER.js <input.html> <output.html> [report.json]', 2);
  const html = fs.readFileSync(inp, 'utf8');
  let res;
  try { res = decode(html); } catch (e) { fail(e.message, 1); }
  if (!res) fail('not HHP protected / already decoded', 4);
  fs.writeFileSync(outp, res.html);
  if (report) fs.writeFileSync(report, JSON.stringify({
    engine: 'HHP DECODER', title: res.title, inputBytes: Buffer.byteLength(html),
    outputBytes: Buffer.byteLength(res.html), blocks: res.blocks,
    outerPasses: res.outerPasses, innerPasses: res.innerPasses,
  }, null, 2));
  console.log('HHP DECODER: decoded "' + res.title + '" -> ' + outp);
}
if (require.main === module) main();
module.exports = { decode };
