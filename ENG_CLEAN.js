'use strict';
/* ENG SAYED output cleaner.
   Decoded ENG SAYED pages still carry javascript-obfuscator inner JS:
   string-array decoder + aliases, hex numbers, ['prop'] access, one-line
   script/style, and a protector header comment. This script:
     1. strips protector header comments, adds doctype, reindents HTML
     2. extracts ONLY the pure string-array decoder/array/shuffle chunks,
        runs them in a vm with no host globals, inlines every decoded
        string call (aliases tracked per scope), removes the decoder
     3. ['prop'] -> .prop, hex -> decimal, !0/!1 -> true/false
     4. beautifies CSS and JS (tokenizer based, strings/regex safe)
   Any failure leaves the input page untouched (exit 0, no write). */
const fs = require('fs');
const vm = require('vm');

const inPath = process.argv[2];
const outPath = process.argv[3] || inPath;

// ---------- JS tokenizer ----------
function tokenizeJs(code) {
  const toks = [];
  let i = 0, prev = null;
  const push = (t, v, start) => { const tok = { t, v, start, end: i }; toks.push(tok); prev = tok; };
  while (i < code.length) {
    const c = code[i];
    if (/\s/.test(c)) { i++; continue; }
    const start = i;
    if (c === '/' && code[i + 1] === '/') {
      let j = code.indexOf('\n', i); if (j < 0) j = code.length;
      i = j; push('comment', code.slice(start, j), start); continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      let j = code.indexOf('*/', i + 2); j = j < 0 ? code.length : j + 2;
      i = j; push('comment', code.slice(start, j), start); continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < code.length && code[j] !== c && code[j] !== '\n') { if (code[j] === '\\') j++; j++; }
      i = Math.min(j + 1, code.length); push('str', code.slice(start, i), start); continue;
    }
    if (c === '`') {
      let j = i + 1, depth = 0;
      while (j < code.length) {
        if (code[j] === '\\') { j += 2; continue; }
        if (depth === 0 && code[j] === '`') { j++; break; }
        if (code[j] === '$' && code[j + 1] === '{') { depth++; j += 2; continue; }
        if (depth > 0 && code[j] === '{') depth++;
        else if (depth > 0 && code[j] === '}') depth--;
        j++;
      }
      i = j; push('str', code.slice(start, i), start); continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < code.length && /[A-Za-z0-9_$]/.test(code[j])) j++;
      i = j; push('name', code.slice(start, i), start); continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(code[i + 1] || ''))) {
      const m = code.slice(i).match(/^(0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|(?:\d[\d_]*)?(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?)/);
      i += m ? m[0].length : 1; push('num', code.slice(start, i), start); continue;
    }
    if (c === '/') {
      const regexOk = !prev || (prev.t === 'op' && ![')', ']', '++', '--'].includes(prev.v)) ||
        (prev.t === 'name' && ['return','typeof','case','in','of','instanceof','new','delete','void','do','else','yield','await'].includes(prev.v));
      if (regexOk && code[i + 1] !== '=') {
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
          i = j; push('regex', code.slice(start, i), start); continue;
        }
      }
    }
    const three = code.slice(i, i + 3), two = code.slice(i, i + 2);
    let op;
    if (['===','!==','**=','<<=','>>=','>>>','...','&&=','||=','??='].includes(three)) op = three;
    else if (['==','!=','<=','>=','&&','||','??','?.','++','--','+=','-=','*=','/=','%=','&=','|=','^=','=>','<<','>>','**'].includes(two)) op = two;
    else op = c;
    i += op.length; push('op', op, start);
  }
  return toks;
}

function matchMap(toks) {
  const open = { '(': ')', '[': ']', '{': '}' };
  const close = { ')': '(', ']': '[', '}': '{' };
  const map = new Map(); const stack = [];
  toks.forEach((t, idx) => {
    if (t.t !== 'op') return;
    if (open[t.v]) stack.push(idx);
    else if (close[t.v]) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (toks[stack[s]].v === close[t.v]) {
          map.set(stack[s], idx); map.set(idx, stack[s]);
          stack.length = s; break;
        }
      }
    }
  });
  return map;
}

function strValue(tok) {
  try { return vm.runInNewContext(tok.v, Object.create(null), { timeout: 100 }); }
  catch (_) { return null; }
}

// ---------- string-array deobfuscation ----------
function deobfuscateJs(code, cache) {
  let toks = tokenizeJs(code);
  let match = matchMap(toks);
  // root decoders: function NAME(a,b){ a=a-0x..; const X=ARRAY(); ... }
  const decoders = new Map(); // name -> {array, fnStart, fnEnd}
  for (let i = 0; i < toks.length - 12; i++) {
    if (toks[i].v !== 'function' || toks[i + 1].t !== 'name' || toks[i + 2].v !== '(') continue;
    const name = toks[i + 1].v;
    const pEnd = match.get(i + 2); if (pEnd === undefined) continue;
    const bodyOpen = pEnd + 1;
    if (!toks[bodyOpen] || toks[bodyOpen].v !== '{') continue;
    const body = toks.slice(bodyOpen, bodyOpen + 14).map(t => t.v).join(' ');
    const m = body.match(/\{ [A-Za-z_$][\w$]* = [A-Za-z_$][\w$]* - (?:0x[0-9a-fA-F]+|\d+) ; (?:const|let|var) [A-Za-z_$][\w$]* = ([A-Za-z_$][\w$]*) \( \) ;/);
    if (!m) continue;
    decoders.set(name, { array: m[1], fnStart: i, fnEnd: match.get(bodyOpen) });
  }
  if (!decoders.size) return { code, replaced: 0 };
  const arrayNames = new Set([...decoders.values()].map(d => d.array));
  const chunks = []; const removeRanges = []; // token index ranges
  const addFn = (name) => {
    for (let i = 0; i < toks.length - 3; i++) {
      if (toks[i].v === 'function' && toks[i + 1].v === name && toks[i + 2].v === '(') {
        const pEnd = match.get(i + 2); const bodyOpen = pEnd + 1;
        if (toks[bodyOpen] && toks[bodyOpen].v === '{') {
          const end = match.get(bodyOpen);
          chunks.push(code.slice(toks[i].start, toks[end].end));
          removeRanges.push([i, end]);
          return true;
        }
      }
    }
    return false;
  };
  for (const name of arrayNames) if (!addFn(name)) return { code, replaced: 0 };
  for (const name of decoders.keys()) addFn(name);
  const shuffleChunkAt = chunks.length;
  const aliasChunks = [];
  for (const root of decoders.keys()) {
    const re = new RegExp('(?:^|[,;]|const|let|var)\\s*([A-Za-z_$][\\w$]*)\\s*=\\s*' + root + '\\s*(?=[,;])', 'g');
    let m;
    while ((m = re.exec(code))) {
      if (!decoders.has(m[1]) && !arrayNames.has(m[1])) aliasChunks.push(`const ${m[1]}=${root};`);
    }
  }
  // shuffle IIFEs: (function(a,b){...decoder...})(ARRAY, 0x..);
  for (let i = 0; i < toks.length - 4; i++) {
    if (toks[i].v !== '(' || toks[i + 1].v !== 'function' || toks[i + 2].v !== '(') continue;
    const closeParen = match.get(i); if (closeParen === undefined) continue;
    const callOpen = closeParen + 1;
    if (!toks[callOpen] || toks[callOpen].v !== '(') continue;
    const callClose = match.get(callOpen); if (callClose === undefined) continue;
    const argName = toks[callOpen + 1] && toks[callOpen + 1].v;
    if (!arrayNames.has(argName)) continue;
    const inner = toks.slice(i, closeParen).map(t => t.v);
    if (![...decoders.keys()].some(d => inner.includes(d)) &&
        !(inner.includes('while') && inner.includes('parseInt') && inner.includes('shift'))) continue;
    let end = callClose;
    if (toks[end + 1] && toks[end + 1].v === ';') end++;
    chunks.push(code.slice(toks[i].start, toks[end].end));
    removeRanges.push([i, end]);
  }
  // shuffle variant: (function(a,b){...}(ARRAY, 0x..), nextIIFE())
  for (let i = 0; i < toks.length - 4; i++) {
    if (toks[i].v !== 'function' || toks[i + 1].v !== '(') continue;
    if (removeRanges.some(([a, b]) => i >= a && i <= b)) continue;
    const pEnd = match.get(i + 1); if (pEnd === undefined) continue;
    const bodyOpen = pEnd + 1;
    if (!toks[bodyOpen] || toks[bodyOpen].v !== '{') continue;
    const bodyClose = match.get(bodyOpen); if (bodyClose === undefined) continue;
    const callOpen = bodyClose + 1;
    if (!toks[callOpen] || toks[callOpen].v !== '(') continue;
    const callClose = match.get(callOpen); if (callClose === undefined) continue;
    const argName = toks[callOpen + 1] && toks[callOpen + 1].v;
    if (!arrayNames.has(argName)) continue;
    const inner = toks.slice(i, bodyClose).map(t => t.v);
    if (![...decoders.keys()].some(d => inner.includes(d)) &&
        !(inner.includes('parseInt') && inner.includes('shift'))) continue;
    if (!inner.includes('while')) continue;
    chunks.push('(' + code.slice(toks[i].start, toks[bodyClose].end) + ')' +
      code.slice(toks[callOpen].start, toks[callClose].end) + ';');
    let end = callClose, start = i;
    if (toks[start - 1] && toks[start - 1].v === '(' &&
        toks[end + 1] && toks[end + 1].v === ')') { start--; end++; }
    if (toks[end + 1] && toks[end + 1].v === ',') end++;
    else if (toks[end + 1] && toks[end + 1].v === ';') end++;
    removeRanges.push([start, end]);
  }
  // run only the pure decoder chunks, no host globals
  const ctx = vm.createContext(Object.create(null));
  const expose = [...decoders.keys()].map(n => `${JSON.stringify(n)}:${n}`).join(',');
  let fns;
  const cacheKey = [...decoders.keys()].sort().join(',');
  if (cache && cache[cacheKey]) {
    fns = cache[cacheKey];
  } else {
    try {
      const ordered = [...chunks.slice(0, shuffleChunkAt), ...aliasChunks, ...chunks.slice(shuffleChunkAt)];
      fns = vm.runInContext(ordered.join('\n') + `\n;({${expose}});`, ctx, { timeout: 5000 });
      if (cache) cache[cacheKey] = fns;
    } catch (_) { return { code, replaced: 0 }; }
  }
  for (const n of decoders.keys()) if (typeof fns[n] !== 'function') return { code, replaced: 0 };

  // alias tracking with brace scopes; params shadow
  const removed = new Set();
  for (const [a, b] of removeRanges) for (let i = a; i <= b; i++) removed.add(i);
  const replacements = new Map(); // token idx -> {endIdx, text}
  const aliasDecls = []; // {stmtStart, stmtEnd, name} single-declarator alias statements
  const declTokens = new Set(); let unresolvedRefs = 0;
  let replaced = 0;
  const scopes = [new Map()]; // name -> root decoder name | null (shadowed/other)
  const lookup = (name) => {
    for (let s = scopes.length - 1; s >= 0; s--) if (scopes[s].has(name)) return scopes[s].get(name);
    return decoders.has(name) ? name : null;
  };
  // param names for a '{' that opens a function/arrow body
  const paramsForBrace = (braceIdx) => {
    const prev = toks[braceIdx - 1];
    if (!prev) return null;
    if (prev.v === '=>') {
      const p = toks[braceIdx - 2];
      if (p && p.v === ')') {
        const open = match.get(braceIdx - 2);
        return toks.slice(open + 1, braceIdx - 2).filter(t => t.t === 'name').map(t => t.v);
      }
      return p && p.t === 'name' ? [p.v] : [];
    }
    if (prev.v === ')') {
      const open = match.get(braceIdx - 1);
      const before = toks[open - 1];
      const before2 = toks[open - 2];
      if ((before && before.v === 'function') ||
          (before2 && before2.v === 'function') ||
          (before && before.t === 'name' && !['if','for','while','switch','catch','with'].includes(before.v) &&
           before2 && ['{', ',', ';'].includes(before2.v))) {
        return toks.slice(open + 1, braceIdx - 1).filter(t => t.t === 'name').map(t => t.v);
      }
    }
    return null;
  };
  for (let i = 0; i < toks.length; i++) {
    if (removed.has(i)) continue;
    const t = toks[i];
    if (t.v === '{' && t.t === 'op') {
      const scope = new Map();
      const params = paramsForBrace(i);
      if (params) for (const p of params) scope.set(p, null);
      scopes.push(scope); continue;
    }
    if (t.v === '}' && t.t === 'op') { if (scopes.length > 1) scopes.pop(); continue; }
    // declarations: const/let/var X = Y (, Z = W)* ;
    if (['const', 'let', 'var'].includes(t.v) && toks[i + 1] && toks[i + 1].t === 'name') {
      let j = i + 1; const declarators = [];
      while (j < toks.length) {
        const dName = toks[j].v; let dRoot = null; let dEnd = j;
        if (toks[j + 1] && toks[j + 1].v === '=') {
          const rhs = toks[j + 2];
          if (rhs && rhs.t === 'name' && (!toks[j + 3] || [';', ','].includes(toks[j + 3].v))) {
            dRoot = lookup(rhs.v);
          }
          // skip initializer to top-level , or ;
          let depth = 0; dEnd = j + 2;
          while (dEnd < toks.length) {
            const v = toks[dEnd].v;
            if (['(', '[', '{'].includes(v)) depth++;
            else if ([')', ']', '}'].includes(v)) { if (depth === 0) break; depth--; }
            else if (depth === 0 && (v === ',' || v === ';')) break;
            dEnd++;
          }
          dEnd--;
        }
        declarators.push({ name: dName, root: dRoot, start: j, end: dEnd });
        if (dRoot) { declTokens.add(j); declTokens.add(j + 2); }
        scopes[scopes.length - 1].set(dName, dRoot);
        if (toks[dEnd + 1] && toks[dEnd + 1].v === ',') { j = dEnd + 2; continue; }
        break;
      }
      const stmtEnd = declarators[declarators.length - 1].end +
        ((toks[declarators[declarators.length - 1].end + 1] || {}).v === ';' ? 1 : 0);
      if (declarators.length === 1 && declarators[0].root) {
        aliasDecls.push({ start: i, end: stmtEnd, name: declarators[0].name });
      } else {
        for (const d of declarators) if (d.root) aliasDecls.push({ start: d.start, end: d.end, name: d.name, multi: true, stmtStart: i, stmtEnd, stmtCount: declarators.length });
      }
      continue;
    }
    // plain assignment X = Y ;
    if (t.t === 'name' && toks[i + 1] && toks[i + 1].v === '=' &&
        toks[i + 2] && toks[i + 2].t === 'name' &&
        toks[i + 3] && [';', ','].includes(toks[i + 3].v) &&
        (!toks[i - 1] || [';', '{', '}', ')'].includes(toks[i - 1].v))) {
      const root = lookup(toks[i + 2].v);
      if (root) {
        scopes[scopes.length - 1].set(t.v, root);
        declTokens.add(i); declTokens.add(i + 2);
        if (toks[i + 3].v === ';') aliasDecls.push({ start: i, end: i + 3, name: t.v });
      }
      continue;
    }
    if (t.t === 'name' && lookup(t.v) && !declTokens.has(i) &&
        !(toks[i - 1] && toks[i - 1].v === '.') &&
        !(toks[i + 1] && toks[i + 1].v === '(')) unresolvedRefs++;
    // decoder call X(0x.., 'key') / X(123)
    if (t.t === 'name' && toks[i + 1] && toks[i + 1].v === '(' &&
        !(toks[i - 1] && toks[i - 1].v === '.')) {
      const root = lookup(t.v);
      if (!root) continue;
      const close = match.get(i + 1); if (close === undefined) continue;
      const args = toks.slice(i + 2, close);
      let num = null, key;
      if (args.length === 1 && args[0].t === 'num') num = parseInt(args[0].v, 0);
      else if (args.length === 3 && args[0].t === 'num' && args[1].v === ',' && args[2].t === 'str') {
        num = parseInt(args[0].v, 0); key = strValue(args[2]);
        if (key === null) continue;
      } else { unresolvedRefs++; continue; }
      let decoded;
      try { decoded = fns[root](num, key); } catch (_) { continue; }
      if (typeof decoded !== 'string') continue;
      replacements.set(i, { endIdx: close, text: JSON.stringify(decoded) });
      replaced++;
      i = close;
    }
  }
  if (!replaced && !removeRanges.length) return { code, replaced: 0 };
  // rebuild token stream without decoder chunks + alias declarations
  const keepDecoder = unresolvedRefs > 0;
  const drop = new Set(keepDecoder ? [] : removed);
  for (const [idx, r] of replacements) for (let i = idx; i <= r.endIdx; i++) drop.add(i);
  // only drop alias decls whose name has no remaining reference
  const refCount = new Map();
  for (let i = 0; i < toks.length; i++) {
    if (drop.has(i)) continue;
    if (toks[i].t === 'name') refCount.set(toks[i].v, (refCount.get(toks[i].v) || 0) + 1);
  }
  const multiGroups = new Map();
  if (keepDecoder) aliasDecls.length = 0;
  for (const d of aliasDecls) if (d.multi) {
    if (!multiGroups.has(d.stmtStart)) multiGroups.set(d.stmtStart, []);
    multiGroups.get(d.stmtStart).push(d);
  }
  for (const [stmtStart, group] of multiGroups) {
    if (group.length === group[0].stmtCount) {
      for (let i = stmtStart; i <= group[0].stmtEnd; i++) drop.add(i);
    }
  }
  for (const d of aliasDecls) {
    if (d.multi && drop.has(d.stmtStart)) continue;
    if (d.multi) {
      for (let i = d.start; i <= d.end; i++) drop.add(i);
      if (toks[d.end + 1] && toks[d.end + 1].v === ',') drop.add(d.end + 1);
      else if (toks[d.start - 1] && toks[d.start - 1].v === ',') drop.add(d.start - 1);
    } else {
      for (let i = d.start; i <= d.end; i++) drop.add(i);
    }
  }
  if (!keepDecoder) {
    for (let i = 0; i < toks.length; i++) {
      if (drop.has(i) || toks[i].t !== 'name') continue;
      if (decoders.has(toks[i].v) || arrayNames.has(toks[i].v)) return { code, replaced: 0 };
    }
  }
  const outToks = [];
  for (let i = 0; i < toks.length; i++) {
    if (replacements.has(i)) { outToks.push({ t: 'str', v: replacements.get(i).text }); continue; }
    if (drop.has(i)) continue;
    outToks.push(toks[i]);
  }
  // ['prop'] -> .prop ; hex -> decimal ; !0/!1 -> true/false
  const finalToks = [];
  for (let i = 0; i < outToks.length; i++) {
    const t = outToks[i];
    if (t.v === '[' && outToks[i + 1] && outToks[i + 1].t === 'str' &&
        outToks[i + 2] && outToks[i + 2].v === ']') {
      const prop = strValue(outToks[i + 1]);
      if (prop && /^[A-Za-z_$][\w$]*$/.test(prop)) {
        const prevTok = finalToks[finalToks.length - 1];
        if (!prevTok || prevTok.v !== '?.') finalToks.push({ t: 'op', v: '.' });
        finalToks.push({ t: 'name', v: prop });
        i += 2; continue;
      }
    }
    if (t.v === '!' && outToks[i + 1] && outToks[i + 1].t === 'num' &&
        (outToks[i + 1].v === '0' || outToks[i + 1].v === '1') &&
        !(finalToks.length && ['name','num','str',')',']'].includes(finalToks[finalToks.length - 1].t === 'op' ? finalToks[finalToks.length - 1].v : finalToks[finalToks.length - 1].t))) {
      finalToks.push({ t: 'name', v: outToks[i + 1].v === '0' ? 'true' : 'false' });
      i++; continue;
    }
    if (t.t === 'num' && /^0[xX][0-9a-fA-F]+n?$/.test(t.v)) {
      const big = t.v.endsWith('n');
      const dec = big ? BigInt(t.v.slice(0, -1)).toString() + 'n' : String(parseInt(t.v, 16));
      finalToks.push({ t: 'num', v: dec }); continue;
    }
    finalToks.push(t);
  }
  return { toks: finalToks, replaced };
}

// ---------- wrapper-object inlining + control-flow de-flattening ----------
function splitTopLevel(toks, start, end) {
  const parts = []; let depth = 0, cur = start;
  for (let i = start; i < end; i++) {
    const v = toks[i].v;
    if (['(', '[', '{'].includes(v)) depth++;
    else if ([')', ']', '}'].includes(v)) depth--;
    else if (v === ',' && depth === 0) { parts.push([cur, i]); cur = i + 1; }
  }
  parts.push([cur, end]);
  return parts.filter(([a, b]) => a < b);
}
function parseWrapperObject(toks, openIdx, match) {
  const closeIdx = match.get(openIdx);
  if (closeIdx === undefined) return null;
  const entries = new Map();
  for (const [a, b] of splitTopLevel(toks, openIdx + 1, closeIdx)) {
    if (!toks[a + 1] || toks[a + 1].v !== ':') return null;
    const key = toks[a].t === 'str' ? strValue(toks[a]) : toks[a].v;
    if (!key) return null;
    const val = toks.slice(a + 2, b);
    if (val.length === 1 && ['str', 'num'].includes(val[0].t)) {
      entries.set(key, { kind: 'lit', toks: val });
    } else if (val.length === 1 && ['true', 'false', 'null'].includes(val[0].v)) {
      entries.set(key, { kind: 'lit', toks: val });
    } else if (val[0].v === 'function') {
      const pOpen = val.findIndex(t => t.v === '(');
      if (pOpen < 0) return null;
      let depth = 0, pClose = -1;
      for (let i = pOpen; i < val.length; i++) {
        if (val[i].v === '(') depth++;
        else if (val[i].v === ')') { depth--; if (!depth) { pClose = i; break; } }
      }
      let body = val.slice(pClose + 2, -1); // inside { }
      while (body.length && ['const', 'let', 'var'].includes(body[0].v)) {
        const semi = body.findIndex(t => t.v === ';');
        if (semi < 0) return null;
        body = body.slice(semi + 1);
      }
      if (!body.length || body[0].v !== 'return') return null;
      let expr = body.slice(1);
      if (expr.length && expr[expr.length - 1].v === ';') expr = expr.slice(0, -1);
      const params = val.slice(pOpen + 1, pClose).filter(t => t.t === 'name').map(t => t.v);
      entries.set(key, { kind: 'fn', params, expr });
    } else if (val.every(t => ['str','num','name'].includes(t.t) || ['.','+','-','*','/','%','(',')','[',']',','].includes(t.v)) &&
               !val.some((t, idx) => t.v === '(' && val[idx - 1] && val[idx - 1].t === 'name')) {
      entries.set(key, { kind: 'lit', toks: val.length > 1 ? [{t:'op',v:'('}, ...val, {t:'op',v:')'}] : val });
    } else {
      const arrow = val.findIndex(t => t.v === '=>');
      if (arrow < 0) return null;
      const params = val.slice(0, arrow).filter(t => t.t === 'name').map(t => t.v);
      let expr = val.slice(arrow + 1);
      if (expr[0] && expr[0].v === '{') {
        const inner = expr.slice(1, -1);
        if (!inner.length || inner[0].v !== 'return') return null;
        expr = inner.slice(1);
        if (expr.length && expr[expr.length - 1].v === ';') expr = expr.slice(0, -1);
      }
      entries.set(key, { kind: 'fn', params, expr });
    }
  }
  return entries.size >= 1 ? { entries, closeIdx } : null;
}
function inlineWrappers(toks) {
  for (let pass = 0; pass < 8; pass++) {
    const match = matchMap(toks);
    const scopes = [new Map()];
    const lookup = (name) => {
      for (let s = scopes.length - 1; s >= 0; s--) if (scopes[s].has(name)) return scopes[s].get(name);
      return null;
    };
    const replacements = new Map(); const decls = []; let unresolved = 0; const skipRanges = [];
    const unresolvedById = new Map(); let wrapperSeq = 0;
    const markUnresolved = (w) => { unresolved++; if (w && w.id !== undefined) unresolvedById.set(w.id, (unresolvedById.get(w.id) || 0) + 1); };
    const paramsForBrace = (braceIdx) => {
      const prev = toks[braceIdx - 1];
      if (!prev) return null;
      if (prev.v === '=>') {
        const p = toks[braceIdx - 2];
        if (p && p.v === ')') {
          const open = match.get(braceIdx - 2);
          return toks.slice(open + 1, braceIdx - 2).filter(t => t.t === 'name').map(t => t.v);
        }
        return p && p.t === 'name' ? [p.v] : [];
      }
      if (prev.v === ')') {
        const open = match.get(braceIdx - 1);
        const before = toks[open - 1], before2 = toks[open - 2];
        if ((before && before.v === 'function') || (before2 && before2.v === 'function') ||
            (before && before.t === 'name' && !['if','for','while','switch','catch','with'].includes(before.v) &&
             before2 && ['{', ',', ';'].includes(before2.v))) {
          return toks.slice(open + 1, braceIdx - 1).filter(t => t.t === 'name').map(t => t.v);
        }
      }
      return null;
    };
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.v === '{' && t.t === 'op') {
        const scope = new Map();
        const params = paramsForBrace(i);
        if (params) for (const p of params) scope.set(p, null);
        scopes.push(scope); continue;
      }
      if (t.v === '}' && t.t === 'op') { if (scopes.length > 1) scopes.pop(); continue; }
      // declarations
      if (['const', 'let', 'var'].includes(t.v) && toks[i + 1] && toks[i + 1].t === 'name') {
        let j = i + 1; const declarators = [];
        while (j < toks.length) {
          const dName = toks[j].v; let dEnd = j, wrapper = null;
          if (toks[j + 1] && toks[j + 1].v === '=') {
            if (toks[j + 2] && toks[j + 2].v === '{') { wrapper = parseWrapperObject(toks, j + 2, match); if (wrapper) wrapper.id = wrapperSeq++; }
            else if (toks[j + 2] && toks[j + 2].t === 'name' &&
                     (!toks[j + 3] || [';', ','].includes(toks[j + 3].v))) wrapper = lookup(toks[j + 2].v);
            let depth = 0; dEnd = j + 2;
            while (dEnd < toks.length) {
              const v = toks[dEnd].v;
              if (['(', '[', '{'].includes(v)) depth++;
              else if ([')', ']', '}'].includes(v)) { if (depth === 0) break; depth--; }
              else if (depth === 0 && (v === ',' || v === ';')) break;
              dEnd++;
            }
            dEnd--;
          }
          declarators.push({ name: dName, start: j, end: dEnd, wrapper });
          scopes[scopes.length - 1].set(dName, wrapper);
          if (toks[dEnd + 1] && toks[dEnd + 1].v === ',') { j = dEnd + 2; continue; }
          break;
        }
        const stmtEnd = declarators[declarators.length - 1].end +
          ((toks[declarators[declarators.length - 1].end + 1] || {}).v === ';' ? 1 : 0);
        for (const d of declarators) if (d.wrapper) {
          decls.push({ ...d, stmtStart: i, stmtEnd, stmtCount: declarators.length, multi: declarators.length > 1 });
          skipRanges.push([d.start, d.end]);
        }
        continue;
      }
      // NAME.key / NAME.key(args)
      if (t.t === 'name' && toks[i + 1] && toks[i + 1].v === '.' &&
          toks[i + 2] && toks[i + 2].t === 'name' &&
          !(toks[i - 1] && toks[i - 1].v === '.')) {
        const wrapper = lookup(t.v);
        if (!wrapper) continue;
        const entry = wrapper.entries.get(toks[i + 2].v);
        if (!entry) { markUnresolved(wrapper); continue; }
        const callOpen = i + 3;
        if (entry.kind === 'lit') {
          if (toks[callOpen] && toks[callOpen].v === '(') { markUnresolved(wrapper); continue; }
          replacements.set(i, { endIdx: i + 2, toks: entry.toks });
          i += 2; continue;
        }
        if (!toks[callOpen] || toks[callOpen].v !== '(') { markUnresolved(wrapper); continue; }
        const callClose = match.get(callOpen);
        if (callClose === undefined) { markUnresolved(wrapper); continue; }
        const argRanges = callClose === callOpen + 1 ? [] : splitTopLevel(toks, callOpen + 1, callClose);
        if (argRanges.length !== entry.params.length) { markUnresolved(wrapper); continue; }
        const args = argRanges.map(([a, b]) => toks.slice(a, b));
        let ok = true;
        const out = [{ t: 'op', v: '(' }];
        for (const tok of entry.expr) {
          const pIdx = tok.t === 'name' ? entry.params.indexOf(tok.v) : -1;
          if (pIdx >= 0) {
            const arg = args[pIdx];
            const uses = entry.expr.filter(x => x.t === 'name' && x.v === tok.v).length;
            const complex = arg.length > 3 || arg.some(x => ['++', '--', '='].includes(x.v) || x.v === '(');
            if (uses > 1 && complex) { ok = false; break; }
            if (arg.length > 1) out.push({ t: 'op', v: '(' }, ...arg, { t: 'op', v: ')' });
            else out.push(...arg);
          } else out.push(tok);
        }
        if (!ok) { markUnresolved(wrapper); continue; }
        out.push({ t: 'op', v: ')' });
        replacements.set(i, { endIdx: callClose, toks: out });
        i = callClose; continue;
      }
      if (t.t === 'name' && lookup(t.v) && !(toks[i - 1] && toks[i - 1].v === '.') &&
          !(toks[i + 1] && toks[i + 1].v === '.')) {
        // bare reference to wrapper object (not declaration: those set scope above,
        // but declaration name token itself reaches here)
        const isDecl = decls.some(d => i >= d.start && i <= d.end);
        if (!isDecl) markUnresolved(lookup(t.v));
      }
    }
    if (!replacements.size) break;
    const drop = new Set();
    for (const [idx, r] of replacements) for (let i = idx; i <= r.endIdx; i++) drop.add(i);
    const declDrop = new Set();
    {
      const groups = new Map();
      for (const d of decls) {
        let refs = unresolvedById.get(d.wrapper.id) || 0;
        for (const r of replacements.values()) {
          for (let x = 0; x < r.toks.length - 1; x++) {
            if (r.toks[x].t === 'name' && r.toks[x].v === d.name && r.toks[x + 1].v === '.') refs++;
          }
        }
        if (refs) continue;
        if (!groups.has(d.stmtStart)) groups.set(d.stmtStart, []);
        groups.get(d.stmtStart).push(d);
      }
      for (const [stmtStart, group] of groups) {
        if (group.length === group[0].stmtCount) {
          for (let i = stmtStart; i <= group[0].stmtEnd; i++) declDrop.add(i);
        } else {
          for (const d of group) {
            for (let i = d.start; i <= d.end; i++) declDrop.add(i);
            if (toks[d.end + 1] && toks[d.end + 1].v === ',') declDrop.add(d.end + 1);
            else if (toks[d.start - 1] && toks[d.start - 1].v === ',') declDrop.add(d.start - 1);
          }
        }
      }
    }
    const next = [];
    for (let i = 0; i < toks.length; i++) {
      if (declDrop.has(i)) continue;
      if (replacements.has(i)) { next.push(...replacements.get(i).toks); continue; }
      if (drop.has(i)) continue;
      next.push(toks[i]);
    }
    toks = next;
  }
  return toks;
}
function deflatten(toks) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const match = matchMap(toks);
    let done = false;
    for (let i = 0; i < toks.length - 10 && !done; i++) {
      // A = "x|y|z".split('|')  (in a declaration or assignment)
      if (toks[i].t !== 'str') continue;
      const orderStr = strValue(toks[i]);
      if (!orderStr || !/^\d+(\|\d+)+$/.test(orderStr)) continue;
      let splitEnd = -1, eqIdx = -1;
      if (toks[i + 1] && toks[i + 1].v === '.' && toks[i + 2] && toks[i + 2].v === 'split' &&
          toks[i + 3] && toks[i + 3].v === '(' && toks[i + 4] && toks[i + 4].t === 'str' &&
          strValue(toks[i + 4]) === '|' && toks[i + 5] && toks[i + 5].v === ')') {
        splitEnd = i + 5; eqIdx = i - 1;
      } else if (toks[i - 1] && toks[i - 1].v === '(' &&
          toks[i + 1] && toks[i + 1].v === ')' && toks[i + 2] && toks[i + 2].v === '.' &&
          toks[i + 3] && toks[i + 3].v === 'split' && toks[i + 4] && toks[i + 4].v === '(' &&
          toks[i + 5] && toks[i + 5].t === 'str' && strValue(toks[i + 5]) === '|' &&
          toks[i + 6] && toks[i + 6].v === ')') {
        splitEnd = i + 6; eqIdx = i - 2;
      } else continue;
      if (!(toks[eqIdx] && toks[eqIdx].v === '=' && toks[eqIdx - 1] && toks[eqIdx - 1].t === 'name')) continue;
      const arrName = toks[eqIdx - 1].v;
      // find while(true){switch(arrName[idx++]){...}break;} after i
      for (let w = splitEnd + 1; w < Math.min(toks.length - 8, i + 80); w++) {
        if (toks[w].v !== 'while' || !toks[w + 1] || toks[w + 1].v !== '(') continue;
        const condClose = match.get(w + 1);
        const cond = toks.slice(w + 2, condClose).map(t => t.v).join('');
        if (!['true', '1', '!![]'].includes(cond)) continue;
        const bodyOpen = condClose + 1;
        if (!toks[bodyOpen] || toks[bodyOpen].v !== '{') continue;
        const bodyClose = match.get(bodyOpen);
        // switch inside
        let sw = -1;
        for (let s = bodyOpen + 1; s < bodyClose; s++) if (toks[s].v === 'switch') { sw = s; break; }
        if (sw < 0) continue;
        const swCondClose = match.get(sw + 1);
        const swOpen = swCondClose + 1;
        if (!toks[swOpen] || toks[swOpen].v !== '{') continue;
        const swClose = match.get(swOpen);
        const cases = new Map();
        let c = swOpen + 1, valid = true;
        while (c < swClose) {
          if (toks[c].v !== 'case' || !toks[c + 1] || toks[c + 1].t !== 'str' ||
              !toks[c + 2] || toks[c + 2].v !== ':') { valid = false; break; }
          const label = strValue(toks[c + 1]);
          let e = c + 3, depth = 0;
          while (e < swClose) {
            const v = toks[e].v;
            if (['(', '[', '{'].includes(v)) depth++;
            else if ([')', ']', '}'].includes(v)) depth--;
            else if (depth === 0 && (v === 'case' || v === 'default')) break;
            e++;
          }
          let body = toks.slice(c + 3, e);
          if (body.length >= 2 && ['continue', 'break'].includes(body[body.length - 2].v) &&
              body[body.length - 1].v === ';') body = body.slice(0, -2);
          cases.set(label, body);
          c = e;
        }
        if (!valid) continue;
        const order = orderStr.split('|');
        if (!order.every(o => cases.has(o))) continue;
        const reordered = [];
        for (const o of order) {
          const body = cases.get(o);
          reordered.push(...body);
          if (body.length && ![';', '}'].includes(body[body.length - 1].v)) {
            reordered.push({ t: 'op', v: ';' });
          }
        }
        // remove arrName declaration declarator + index var declaration if simple
        const drop = new Set();
        // declaration statement containing arrName
        let stmtStart = eqIdx - 1;
        while (stmtStart > 0 && ![';', '{', '}'].includes(toks[stmtStart - 1].v)) stmtStart--;
        let stmtEnd = splitEnd;
        while (stmtEnd < toks.length && toks[stmtEnd].v !== ';') stmtEnd++;
        const declToks = toks.slice(stmtStart, stmtEnd + 1);
        if (['const', 'let', 'var'].includes(declToks[0].v) &&
            splitTopLevel(toks, stmtStart + 1, stmtEnd).length === 1) {
          for (let x = stmtStart; x <= stmtEnd; x++) drop.add(x);
        }
        // index var: let B = 0; between decl and while
        for (let x = splitEnd + 1; x < w - 3; x++) {
          if (['const', 'let', 'var'].includes(toks[x].v) && toks[x + 1].t === 'name' &&
              toks[x + 2].v === '=' && toks[x + 3].v === '0' && toks[x + 4] && toks[x + 4].v === ';') {
            for (let y = x; y <= x + 4; y++) drop.add(y);
          }
        }
        const next = [];
        for (let x = 0; x < toks.length; x++) {
          if (x === w) { next.push(...reordered); x = bodyClose; continue; }
          if (drop.has(x)) continue;
          next.push(toks[x]);
        }
        toks = next; done = true; break;
      }
    }
    if (!done) break;
  }
  return toks;
}
function foldStrings(toks) {
  let folded = true;
  while (folded) {
    folded = false;
    for (let i = 0; i < toks.length - 2; i++) {
      if (toks[i].t === 'str' && toks[i + 1].v === '+' && toks[i + 2].t === 'str') {
        const a = strValue(toks[i]), b = strValue(toks[i + 2]);
        if (a !== null && b !== null) {
          toks.splice(i, 3, { t: 'str', v: JSON.stringify(a + b) });
          folded = true; break;
        }
      }
    }
  }
  return toks;
}

function simplifyToks(toks) {
  for (let iter = 0; iter < 6; iter++) {
    let changed = false;
    const out = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      // ["prop"] -> .prop
      if (t.v === '[' && toks[i + 1] && toks[i + 1].t === 'str' &&
          toks[i + 2] && toks[i + 2].v === ']') {
        const prop = strValue(toks[i + 1]);
        const prev = out[out.length - 1];
        if (prop && /^[A-Za-z_$][\w$]*$/.test(prop) && prev &&
            (['name','num','str',')',']'].includes(prev.t) || prev.v === '?.')) {
          if (prev.v !== '?.') out.push({ t: 'op', v: '.' });
          out.push({ t: 'name', v: prop });
          i += 2; changed = true; continue;
        }
      }
      // !![] -> true, ![] -> false
      if (t.v === '!' && toks[i + 1] && toks[i + 1].v === '!' &&
          toks[i + 2] && toks[i + 2].v === '[' && toks[i + 3] && toks[i + 3].v === ']') {
        out.push({ t: 'name', v: 'true' }); i += 3; changed = true; continue;
      }
      if (t.v === '!' && toks[i + 1] && toks[i + 1].v === '[' &&
          toks[i + 2] && toks[i + 2].v === ']') {
        out.push({ t: 'name', v: 'false' }); i += 2; changed = true; continue;
      }
      // "a" === "b" / !== / == / !=  -> true/false
      if (t.t === 'str' && toks[i + 1] && ['===','!==','==','!='].includes(toks[i + 1].v) &&
          toks[i + 2] && toks[i + 2].t === 'str') {
        const a = strValue(t), b = strValue(toks[i + 2]);
        if (a !== null && b !== null) {
          const eq = a === b;
          out.push({ t: 'name', v: String(toks[i + 1].v.includes('!') ? !eq : eq) });
          i += 2; changed = true; continue;
        }
      }
      // (literal) / (name) -> literal/name, not after keyword
      if (t.v === '(' && toks[i + 1] && ['str','num','name'].includes(toks[i + 1].t) &&
          toks[i + 2] && toks[i + 2].v === ')') {
        const prev = out[out.length - 1];
        const prevPrev = out[out.length - 2];
        if ((!prev || (prev.t === 'op' && ![')',']','++','--'].includes(prev.v)) || ['return','case','typeof','void','delete','new','in','of','instanceof','else','do'].includes(prev.v)) &&
            !(prevPrev && prevPrev.v === '.')) {
          out.push(toks[i + 1]); i += 2; changed = true; continue;
        }
      }
      out.push(t);
    }
    toks = out;
    // ((expr)) -> (expr)
    const match = matchMap(toks);
    const drop = new Set();
    for (let i = 0; i < toks.length - 3; i++) {
      if (toks[i].v === '(' && toks[i + 1].v === '(') {
        const innerClose = match.get(i + 1), outerClose = match.get(i);
        if (innerClose !== undefined && outerClose === innerClose + 1) {
          drop.add(i); drop.add(outerClose); changed = true;
        }
      }
    }
    if (drop.size) toks = toks.filter((_, i) => !drop.has(i));
    if (!changed) break;
  }
  return toks;
}

function removeDeadBranches(toks) {
  for (let iter = 0; iter < 10; iter++) {
    // true ? A : B  /  false ? A : B  (simple branches only)
    let ternaryDone = false;
    for (let i = 0; i < toks.length - 4; i++) {
      if (!['true', 'false'].includes(toks[i].v) || toks[i + 1].v !== '?') continue;
      if (toks[i - 1] && ['.', '?'].includes(toks[i - 1].v)) continue;
      let depth = 0, colon = -1, end = -1;
      for (let e = i + 2; e < toks.length; e++) {
        const v = toks[e].v;
        if (['(', '[', '{'].includes(v)) depth++;
        else if ([')', ']', '}'].includes(v)) { if (depth === 0) { end = e; break; } depth--; }
        else if (depth === 0 && v === ':' && colon < 0) colon = e;
        else if (depth === 0 && [';', ','].includes(v)) { end = e; break; }
      }
      if (colon < 0 || end < 0) continue;
      const keep = toks[i].v === 'true' ? toks.slice(i + 2, colon) : toks.slice(colon + 1, end);
      toks = [...toks.slice(0, i), { t: 'op', v: '(' }, ...keep, { t: 'op', v: ')' }, ...toks.slice(end)];
      ternaryDone = true;
      break;
    }
    if (ternaryDone) continue;
    const match = matchMap(toks);
    let changed = false;
    for (let i = 0; i < toks.length - 6; i++) {
      if (toks[i].v !== 'if' || toks[i + 1].v !== '(' ||
          !['true', 'false'].includes(toks[i + 2].v) || toks[i + 3].v !== ')') continue;
      const cond = toks[i + 2].v === 'true';
      const stmtRange = (start) => {
        if (toks[start] && toks[start].v === '{') {
          const close = match.get(start);
          return close === undefined ? null : [start + 1, close, close + 1];
        }
        let depth = 0;
        for (let e = start; e < toks.length; e++) {
          const v = toks[e].v;
          if (['(', '[', '{'].includes(v)) depth++;
          else if ([')', ']', '}'].includes(v)) { if (depth === 0) return [start, e, e]; depth--; }
          else if (v === ';' && depth === 0) return [start, e + 1, e + 1];
          else if (v === 'else' && depth === 0) return [start, e, e];
        }
        return null;
      };
      const thenR = stmtRange(i + 4);
      if (!thenR) continue;
      let elseR = null, end = thenR[2];
      if (toks[end] && toks[end].v === 'else') {
        if (toks[end + 1] && toks[end + 1].v === 'if') continue; // else-if chain: skip
        elseR = stmtRange(end + 1);
        if (!elseR) continue;
        end = elseR[2];
      }
      const keep = cond ? thenR : elseR;
      const kept = keep ? toks.slice(keep[0], keep[1]) : [];
      // wrap kept block contents in braces if original was a block and
      // declarations inside would leak / clash
      const wrapped = keep && toks[keep[0] - 1] && toks[keep[0] - 1].v === '{'
        ? [{ t: 'op', v: '{' }, ...kept, { t: 'op', v: '}' }] : kept;
      toks = [...toks.slice(0, i), ...wrapped, ...toks.slice(end)];
      changed = true;
      break;
    }
    if (!changed) break;
  }
  return toks;
}

// ---------- JS beautifier ----------
const BINOPS = new Set(['=','==','===','!=','!==','<','>','<=','>=','+','-','*','/','%','&&','||','??','&','|','^','<<','>>','>>>','+=','-=','*=','/=','%=','&=','|=','^=','**','**=','<<=','>>=','&&=','||=','??=','=>']);
function beautifyJsToks(toks) {
  const match = matchMap(toks);
  // classify braces: block vs object; mark ternary ? :
  const braceKind = new Map(); const qStack = [];
  let pd = 0, bd = 0, kd = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]; if (t.t !== 'op') continue;
    if (t.v === '(') pd++; else if (t.v === ')') pd--;
    else if (t.v === '[') kd++; else if (t.v === ']') kd--;
    else if (t.v === '{') {
      const p = toks[i - 1];
      const block = !p || [')', ';', '}', '{', '=>'].includes(p.v) ||
        (p.t === 'name' && ['else','do','try','finally'].includes(p.v));
      braceKind.set(i, block ? 'block' : 'object');
      const close = match.get(i); if (close !== undefined) braceKind.set(close, block ? 'block' : 'object');
      bd++;
    } else if (t.v === '}') bd--;
    else if (t.v === '?') qStack.push(pd + '/' + bd + '/' + kd);
    else if (t.v === ':') {
      if (qStack.length && qStack[qStack.length - 1] === pd + '/' + bd + '/' + kd) { qStack.pop(); t.ternary = true; }
    }
  }
  const lines = []; let cur = ''; let indent = 0;
  const parenStack = []; // true if for-header
  const flush = () => { if (cur.trim()) lines.push('  '.repeat(Math.max(0, indent)) + cur.trim()); cur = ''; };
  const needSpace = (prev, tok, idx) => {
    if (!prev) return false;
    const p = prev.v, t = tok.v;
    if ([';', ',', ')', ']', '?.', '++', '--'].includes(t)) return false;
    if (['(', '[', '.', '?.', '!', '~'].includes(p)) return false;
    if (p === '++' || p === '--') {
      const pp = toks[idx - 2];
      return !(pp && (pp.t === 'name' || pp.v === ')' || pp.v === ']'));
    }
    if (t === '(') {
      if (prev.t === 'name' && ['if','for','while','switch','catch','with','function','return','typeof','case','new'].includes(p)) return true;
      return BINOPS.has(p) || p === '?' || p === ':';
    }
    if (t === '[') return BINOPS.has(p) || p === '?' || p === ':';
    if (t === '{') return !(p === '(' || p === '[' || p === ',');
    if (p === ';' || p === ',') return true;
    if (t === ':') return !!tok.ternary;
    if (p === ':' || p === '?') return true;
    if (t === '?') return true;
    if ((p === '+' || p === '-') && toks[idx - 2] &&
        (toks[idx - 2].t === 'op' && ![')', ']', '++', '--'].includes(toks[idx - 2].v) ||
         ['return','case','typeof'].includes(toks[idx - 2].v))) return false;
    if (BINOPS.has(t) || BINOPS.has(p)) return true;
    if (prev.t === 'name' && ['typeof','void','delete','new','in','of','instanceof','return','case','yield','await','else','do','const','let','var','function','class','extends'].includes(p)) return true;
    if (tok.t === 'name' && ['else','catch','finally','while','in','of','instanceof'].includes(t)) return true;
    if (['name','num','str','regex'].includes(prev.t) && ['name','num','str','regex'].includes(tok.t)) return true;
    if (p === '}' && tok.t === 'name') return true;
    return false;
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i], prev = toks[i - 1], next = toks[i + 1];
    if (t.t === 'comment') { flush(); lines.push('  '.repeat(indent) + t.v); continue; }
    if (t.v === '(') {
      parenStack.push(!!(prev && prev.v === 'for'));
    }
    if (t.v === '{') {
      const kind = braceKind.get(i);
      const empty = next && next.v === '}';
      if (cur && needSpace(prev, t, i)) cur += ' ';
      cur += '{';
      if (!empty) { flush(); indent++; }
      continue;
    }
    if (t.v === '}') {
      const empty = prev && prev.v === '{';
      if (!empty) { flush(); indent = Math.max(0, indent - 1); }
      cur += '}';
      if (next && (['else','catch','finally','while'].includes(next.v) ||
          [';', ',', ')', ']', '.', '?.'].includes(next.v) || BINOPS.has(next.v))) {
        // stays on line
      } else flush();
      continue;
    }
    if (t.v === ';') {
      cur += ';';
      if (!parenStack[parenStack.length - 1]) flush();
      continue;
    }
    if (t.v === ',') {
      cur += ',';
      // newline after comma inside object/array literal at this level
      let depthObj = false;
      for (let s = i - 1, d = 0; s >= 0; s--) {
        const v = toks[s].v;
        if ([')', ']', '}'].includes(v)) d++;
        else if (['(', '[', '{'].includes(v)) {
          if (d === 0) { depthObj = v === '{' && braceKind.get(s) === 'object' || v === '['; break; }
          d--;
        }
      }
      let declComma = false;
      {
        let d = 0;
        for (let s2 = i - 1; s2 >= 0; s2--) {
          const v = toks[s2].v;
          if ([')', ']', '}'].includes(v)) d++;
          else if (['(', '[', '{'].includes(v)) { if (d === 0) break; d--; }
          else if (d === 0 && v === ';') break;
          else if (d === 0 && ['var', 'let', 'const'].includes(v) &&
                   (!toks[s2 - 1] || [';', '{', '}', '(', ','].includes(toks[s2 - 1].v))) { declComma = true; break; }
        }
      }
      if (declComma || (depthObj && !parenStack[parenStack.length - 1])) flush(); else cur += ' ';
      continue;
    }
    if ((t.v === 'case' || t.v === 'default') && prev && (prev.v === '{' || prev.v === ';' || prev.v === ':')) {
      flush(); indent = Math.max(0, indent - 1);
      cur = t.v; indent++;
      continue;
    }
    if (cur && needSpace(prev, t, i)) cur += ' ';
    cur += t.v;
    if (t.v === ')') parenStack.pop();
    if (t.v === ':' && !t.ternary && prev && (prev.t === 'name' || prev.t === 'num' || prev.t === 'str')) {
      // case label colon: newline if inside switch block (prev chain has case)
      let isCase = false;
      for (let s = i - 1; s >= 0 && toks[s].v !== ';' && toks[s].v !== '{' && toks[s].v !== '}'; s--) {
        if (toks[s].v === 'case' || toks[s].v === 'default') { isCase = true; break; }
      }
      if (isCase) flush();
    }
  }
  flush();
  return lines.join('\n') + '\n';
}

function cleanJs(code) {
  let totalReplaced = 0;
  const decoderCache = {};
  let toks = tokenizeJs(code);
  for (let iter = 0; iter < 4; iter++) {
    const res = deobfuscateJs(code, decoderCache);
    totalReplaced += res.replaced || 0;
    toks = res.toks || tokenizeJs(code);
    toks = foldStrings(toks);
    toks = inlineWrappers(toks);
    toks = deflatten(toks);
    toks = simplifyToks(foldStrings(toks));
    toks = removeDeadBranches(toks);
    const nextCode = toks.map(t => t.v).join(' ');
    if (nextCode === code) { code = nextCode; break; }
    code = nextCode;
  }
  const pretty = beautifyJsToks(toks);
  new vm.Script(pretty); // syntax guard, throws -> caller keeps original
  return { code: pretty, replaced: totalReplaced };
}

// ---------- CSS beautifier ----------
function beautifyCss(css) {
  const toks = []; let i = 0;
  while (i < css.length) {
    const c = css[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2); const j = end < 0 ? css.length : end + 2;
      toks.push({ t: 'comment', v: css.slice(i, j) }); i = j; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c) { if (css[j] === '\\') j++; j++; }
      toks.push({ t: 'str', v: css.slice(i, j + 1) }); i = j + 1; continue;
    }
    if ('{};:,'.includes(c)) { toks.push({ t: c, v: c }); i++; continue; }
    let j = i, depth = 0;
    while (j < css.length) {
      const d = css[j];
      if (d === '"' || d === "'") {
        j++; while (j < css.length && css[j] !== d) { if (css[j] === '\\') j++; j++; } j++; continue;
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
  const spaceVal = v => v.replace(/,(?=\S)/g, ', ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  let out = '', indent = 0, lineStart = true;
  const blockStack = []; let prelude = '';
  const inDecl = () => blockStack[blockStack.length - 1] === 'decl';
  const pad = () => '  '.repeat(indent);
  const nl = () => { out = out.replace(/[ \t]+$/, ''); if (!out.endsWith('\n')) out += '\n'; lineStart = true; };
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k], next = toks[k + 1];
    if (tok.t === 'comment') { if (!lineStart) nl(); out += pad() + tok.v + '\n'; lineStart = true; continue; }
    if (tok.t === '}') {
      if (inDecl() && /[^;{}\n]$/.test(out.replace(/\s+$/, ''))) out = out.replace(/\s+$/, '') + ';';
      blockStack.pop(); prelude = ''; indent = Math.max(0, indent - 1);
      if (!lineStart) nl();
      out += pad() + '}\n'; lineStart = true; continue;
    }
    if (lineStart) { out += pad(); lineStart = false; }
    if (tok.t === '{') {
      out = out.replace(/ $/, '') + ' {\n'; indent++;
      blockStack.push(/^@(media|supports|layer|container|scope|document|.*keyframes)\b/.test(prelude.trim()) ? 'container' : 'decl');
      prelude = ''; lineStart = true; continue;
    }
    if (tok.t === ';') { out += ';\n'; lineStart = true; prelude = ''; continue; }
    if (tok.t === ':') { out += inDecl() ? ': ' : ':'; continue; }
    if (tok.t === ',') {
      out += ',';
      if (next && next.t === 'word' && !inDecl()) { out += '\n'; lineStart = true; } else out += ' ';
      continue;
    }
    if (!out.endsWith(' ') && !out.endsWith('\n') && !out.endsWith('(') && !out.endsWith(':')) out += ' ';
    out += spaceVal(tok.v); prelude += tok.v + ' ';
    if (next && next.t === 'word') out += ' ';
  }
  return out.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ---------- HTML clean ----------
function cleanPage(page) {
  let out = page;
  // strip leading protector header comments + any Eng_Sayed comment
  out = out.replace(/^\s*(<!--[\s\S]*?-->\s*)+/, '');
  out = out.replace(/<!--[^>]*Eng_Sayed_Dev[\s\S]*?-->\s*/g, '');
  if (!/^\s*<!DOCTYPE/i.test(out)) out = '<!DOCTYPE html>\n' + out.replace(/^\s+/, '');
  out = out.replace(/<html><head>/i, '<html>\n<head>');
  // inline event handlers may carry their own obfuscated JS
  {
    const blocks = [];
    let masked = out.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, (m) => {
      blocks.push(m); return 'BLOCK' + (blocks.length - 1) + '';
    });
    masked = masked.replace(/(\son\w+\s*=\s*")([^"]*)(")/gi, (m, pre, code, post) => {
      if (code.length < 80) return m;
      try {
        const decoded = code.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
        const cleaned = cleanJs(decoded).code.trim();
        return pre + cleaned.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + post;
      } catch (e) { if (process.env.ENG_DEBUG) console.error('clean fail', e.message); return m; }
    });
    out = masked.replace(/BLOCK(\d+)/g, (m, i) => blocks[Number(i)]);
  }
  let totalReplaced = 0;
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi, (m, attrs, css) => {
    if (css.trim().length < 50) return m;
    try {
      const pretty = beautifyCss(css).trimEnd().split('\n').map(l => l ? '    ' + l : l).join('\n');
      return '<style' + attrs + '>\n' + pretty + '\n  </style>';
    } catch (e) { if (process.env.ENG_DEBUG) console.error('clean fail', e.message); return m; }
  });
  out = out.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (m, attrs, js) => {
    if (js.trim().length < 50 || /\bsrc\s*=/.test(attrs)) return m;
    try {
      const res = cleanJs(js);
      totalReplaced += res.replaced;
      const pretty = res.code.trimEnd().split('\n').map(l => l ? '    ' + l : l).join('\n');
      return '<script' + attrs + '>\n' + pretty + '\n  </script>';
    } catch (e) { if (process.env.ENG_DEBUG) console.error('clean fail', e.message); return m; }
  });
  // reindent HTML lines outside script/style blocks
  const voidTags = new Set(['meta','link','img','br','hr','input','source','area','base','col','embed','track','wbr']);
  const lines = out.split('\n'); const result = [];
  let depth = 0, inRaw = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (inRaw) {
      result.push(rawLine);
      if (/<\/(script|style)>/i.test(line)) { inRaw = false; depth = Math.max(0, depth - 1); }
      continue;
    }
    const closeFirst = /^<\//.test(line);
    if (closeFirst) depth = Math.max(0, depth - 1);
    result.push('  '.repeat(depth) + line);
    if (/<(script|style)\b[^>]*>/i.test(line) && !/<\/(script|style)>/i.test(line)) { inRaw = true; depth++; continue; }
    const opens = [...line.matchAll(/<([a-zA-Z][\w-]*)\b[^>]*?(\/?)>/g)]
      .filter(m => !voidTags.has(m[1].toLowerCase()) && m[2] !== '/').length;
    const closes = [...line.matchAll(/<\/([a-zA-Z][\w-]*)\s*>/g)].length;
    depth = Math.max(0, depth + opens - closes + (closeFirst ? 1 : 0));
  }
  return { page: result.join('\n') + '\n', replaced: totalReplaced };
}

try {
  const page = fs.readFileSync(inPath, 'utf8');
  const { page: cleaned, replaced } = cleanPage(page);
  if (cleaned && cleaned.length > 1000) {
    fs.writeFileSync(outPath, cleaned, 'utf8');
    console.log(JSON.stringify({ ok: true, replaced, bytes: Buffer.byteLength(cleaned), lines: cleaned.split('\n').length }));
  } else {
    console.log(JSON.stringify({ ok: false, reason: 'too small' }));
  }
} catch (e) {
  console.log(JSON.stringify({ ok: false, reason: String(e && e.message || e).slice(0, 200) }));
}
