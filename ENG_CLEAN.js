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
     4. humanizes JS: comma chains split, braces added, dead branches
        removed, ugly names renamed from context (scope-aware)
     5. beautifies CSS and JS (tokenizer based, strings/regex safe)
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
    // Pre-scan wrapper declarations: lifted/obfuscated code often
    // declares the wrapper object AFTER the functions that use it
    // (var hoisting), so sequential scope lookup misses those uses.
    const predeclared = new Map();
    for (let i = 0; i + 3 < toks.length; i++) {
      if (['const', 'let', 'var'].includes(toks[i].v) && toks[i + 1].t === 'name' &&
          toks[i + 2].v === '=' && toks[i + 3].v === '{') {
        const w = parseWrapperObject(toks, i + 3, match);
        if (w) {
          if (predeclared.has(toks[i + 1].v)) predeclared.set(toks[i + 1].v, null);
          else predeclared.set(toks[i + 1].v, w);
        }
      }
    }
    const lookup = (name) => {
      for (let s = scopes.length - 1; s >= 0; s--) if (scopes[s].has(name)) return scopes[s].get(name);
      return predeclared.get(name) || null;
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
  // Array-literal order form: var A = ["7","3",...]; while(true)
  // switch(A[i++]) — rewrite to split form when A is only used there.
  for (let i = 0; i + 4 < toks.length; i++) {
    if (!['const','let','var'].includes(toks[i].v) || toks[i+1].t !== 'name' ||
        toks[i+2].v !== '=' || toks[i+3].v !== '[') continue;
    const close = matchMap(toks).get(i + 3);
    if (close === undefined) continue;
    const items = toks.slice(i + 4, close).filter(t => t.v !== ',');
    if (items.length < 3 || !items.every(t => t.t === 'str' && /^\d+$/.test(strValue(t) || ''))) continue;
    const name = toks[i+1].v;
    const uses = toks.filter((t, x) => t.t === 'name' && t.v === name && x !== i + 1 &&
      !(toks[x-1] && toks[x-1].v === '.')).length;
    if (uses > 3) continue;
    const order = items.map(t => strValue(t)).join('|');
    toks = [...toks.slice(0, i + 3),
      { t: 'str', v: JSON.stringify(order) }, { t: 'op', v: '.' },
      { t: 'name', v: 'split' }, { t: 'op', v: '(' },
      { t: 'str', v: '"|"' }, { t: 'op', v: ')' },
      ...toks.slice(close + 1)];
    break;
  }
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
          const isDefault = toks[c].v === 'default' && toks[c + 1] && toks[c + 1].v === ':';
          if (!isDefault && (toks[c].v !== 'case' || !toks[c + 1] || toks[c + 1].t !== 'str' ||
              !toks[c + 2] || toks[c + 2].v !== ':')) { valid = false; break; }
          const label = isDefault ? null : strValue(toks[c + 1]);
          let e = c + (isDefault ? 2 : 3), depth = 0;
          while (e < swClose) {
            const v = toks[e].v;
            if (['(', '[', '{'].includes(v)) depth++;
            else if ([')', ']', '}'].includes(v)) depth--;
            else if (depth === 0 && (v === 'case' || v === 'default')) break;
            e++;
          }
          let body = toks.slice(c + (isDefault ? 2 : 3), e);
          if (body.length >= 2 && ['continue', 'break'].includes(body[body.length - 2].v) &&
              body[body.length - 1].v === ';') body = body.slice(0, -2);
          if (!isDefault) cases.set(label, body);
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

// ---------- humanize: normal human JS ----------
// After deobfuscation the JS is correct but still "hibijibi": one/two-letter
// names, comma chains, redundant parentheses, brace-less ifs, dead
// if(true)/if(false) junk, quoted keys. This stage rewrites it the way a
// person would write it, without changing behaviour:
//   * comma chains -> separate statements, declarations split one per line
//   * if/else/for/while bodies always get braces, else-if flattened
//   * a && b() / cond ? a() : b() statements -> plain if / if-else
//   * redundant parentheses, !!x, void x;, quoted keys, bare blocks removed
//   * ugly bindings renamed from context (DOM id, strings, usage) with
//     proper scope analysis; already-meaningful names are left alone
const RESERVED = new Set(['break','case','catch','class','const','continue','debugger','default','delete','do','else','export','extends','false','finally','for','function','if','import','in','instanceof','new','null','return','super','switch','this','throw','true','try','typeof','var','void','while','with','yield','let','static','await','async','of','get','set','arguments','eval','undefined','NaN','Infinity']);
const GLOBALS = new Set(['document','window','navigator','location','history','localStorage','sessionStorage','console','Math','JSON','Object','Array','String','Number','Boolean','BigInt','Promise','Date','RegExp','Error','Map','Set','WeakMap','WeakSet','Symbol','parseInt','parseFloat','isNaN','isFinite','encodeURIComponent','decodeURIComponent','fetch','setTimeout','setInterval','clearTimeout','clearInterval','requestAnimationFrame','cancelAnimationFrame','alert','confirm','prompt','globalThis','self','top','parent','frames','crypto','performance','screen','innerWidth','innerHeight','devicePixelRatio','getComputedStyle','matchMedia','MutationObserver','IntersectionObserver','AbortController','AudioContext','webkitAudioContext','Image','Audio','URL','URLSearchParams','FormData','Blob','FileReader','CustomEvent','Event','HTMLElement','Node','Element']);
function braceKindMap(toks) {
  const match = matchMap(toks); const kind = new Map();
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].v !== '{') continue;
    const p = toks[i - 1];
    const block = !p || [')', ';', '}', '{', '=>'].includes(p.v) ||
      (p.t === 'name' && ['else','do','try','finally'].includes(p.v));
    kind.set(i, block ? 'block' : 'object');
    const close = match.get(i); if (close !== undefined) kind.set(close, block ? 'block' : 'object');
  }
  return kind;
}
function depthsAt(toks) {
  const kind = braceKindMap(toks);
  const paren = [], bracket = [], object = [];
  let p = 0, b = 0, o = 0;
  for (let i = 0; i < toks.length; i++) {
    paren.push(p); bracket.push(b); object.push(o);
    const v = toks[i].v;
    if (v === '(') p++; else if (v === ')') p = Math.max(0, p - 1);
    else if (v === '[') b++; else if (v === ']') b = Math.max(0, b - 1);
    else if (v === '{' && kind.get(i) === 'object') o++;
    else if (v === '}' && kind.get(i) === 'object') o = Math.max(0, o - 1);
  }
  return { paren, bracket, object, kind };
}
function statementExtent(toks, start, match) {
  if (start >= toks.length) return start;
  const v = toks[start].v;
  if (v === '{') { const c = match.get(start); return c === undefined ? toks.length : c + 1; }
  if (['if','for','while','with','switch'].includes(v) && toks[start + 1] && toks[start + 1].v === '(') {
    const close = match.get(start + 1); if (close === undefined) return toks.length;
    let end = statementExtent(toks, close + 1, match);
    if (v === 'if' && toks[end] && toks[end].v === 'else') end = statementExtent(toks, end + 1, match);
    return end;
  }
  if (v === 'do') {
    let end = statementExtent(toks, start + 1, match);
    if (toks[end] && toks[end].v === 'while' && toks[end + 1] && toks[end + 1].v === '(') {
      const close = match.get(end + 1); end = close === undefined ? toks.length : close + 1;
      if (toks[end] && toks[end].v === ';') end++;
    }
    return end;
  }
  if (v === 'try') {
    let end = statementExtent(toks, start + 1, match);
    while (toks[end] && ['catch','finally'].includes(toks[end].v)) {
      let s = end + 1;
      if (toks[s] && toks[s].v === '(') { const c = match.get(s); s = c === undefined ? toks.length : c + 1; }
      end = statementExtent(toks, s, match);
    }
    return end;
  }
  if (v === 'function' || v === 'class' || (v === 'async' && toks[start + 1] && toks[start + 1].v === 'function')) {
    let depth = 0;
    for (let i = start; i < toks.length; i++) {
      const t = toks[i].v;
      if (['(','['].includes(t)) depth++;
      else if ([')',']'].includes(t)) depth--;
      else if (t === '{' && depth === 0) { const c = match.get(i); return c === undefined ? toks.length : c + 1; }
      else if (t === ';' && depth === 0) return i + 1;
    }
    return toks.length;
  }
  let depth = 0;
  for (let i = start; i < toks.length; i++) {
    const t = toks[i].v;
    if (['(','[','{'].includes(t)) depth++;
    else if ([')',']','}'].includes(t)) { if (depth === 0) return i; depth--; }
    else if (t === ';' && depth === 0) return i + 1;
  }
  return toks.length;
}
function humanizeStatements(toks) {
  for (let round = 0; round < 30; round++) {
    let changed = false;
    // quoted keys -> plain keys; single-quoted strings -> double-quoted
    {
      const kind = braceKindMap(toks);
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        if (t.t !== 'str') continue;
        const val = strValue(t);
        if (val === null) continue;
        const prev = toks[i - 1], next = toks[i + 1];
        const isKey = next && next.v === ':' && prev && (prev.v === ',' ||
          (prev.v === '{' && kind.get(i - 1) === 'object'));
        if (isKey && /^[A-Za-z_$][\w$]*$/.test(val) && !RESERVED.has(val)) {
          toks[i] = { t: 'name', v: val }; changed = true; continue;
        }
        if (t.v.startsWith("'") && !val.includes('"') && !/[\n\r\t\\]/.test(val)) {
          toks[i] = { t: 'str', v: JSON.stringify(val) }; changed = true;
        }
      }
    }
    // !!x -> Boolean(x); void x; -> x;   (batch rebuild)
    {
      const match = matchMap(toks); const out = []; let did = false;
      for (let i = 0; i < toks.length; i++) {
        if (toks[i].v === '!' && toks[i + 1] && toks[i + 1].v === '!' &&
            toks[i + 2] && (toks[i + 2].t === 'name' || toks[i + 2].v === '(') &&
            !(toks[i - 1] && toks[i - 1].v === '!')) {
          let end = i + 2;
          if (toks[end].v === '(') end = match.get(end);
          else while (toks[end + 1] && toks[end + 1].v === '.' && toks[end + 2] && toks[end + 2].t === 'name') end += 2;
          if (end !== undefined) {
            out.push({ t: 'name', v: 'Boolean' }, { t: 'op', v: '(' },
              ...toks.slice(i + 2, end + 1), { t: 'op', v: ')' });
            i = end; did = true; continue;
          }
        }
        if (toks[i].v === 'void' && toks[i - 1] && [';','{','}'].includes(toks[i - 1].v)) {
          did = true; continue;
        }
        out.push(toks[i]);
      }
      if (did) { toks = out; changed = true; }
    }
    if (changed) continue;
    // redundant parentheses
    {
      const match = matchMap(toks); const drop = new Set();
      for (let i = 0; i < toks.length; i++) {
        if (toks[i].v !== '(') continue;
        const close = match.get(i); if (close === undefined || close === i + 1) continue;
        const prev = toks[i - 1], next = toks[close + 1];
        if (next && next.v === '=>') continue; // arrow parameter list
        if (prev && (['num','str','regex'].includes(prev.t) || [')',']','.','?.'].includes(prev.v))) continue;
        if (prev && prev.t === 'name' && toks[i - 2] && toks[i - 2].v === '.') continue; // method call args
        if (prev && prev.t === 'name' &&
            !['return','case','typeof','await','yield','new','delete','void','in','of','instanceof','else','do'].includes(prev.v)) continue;
        if (prev && ['if','for','while','switch','catch','with','function'].includes(prev.v)) continue;
        const first = toks[i + 1];
        if (first.v === '{' && prev && ['return','=',';',',','(',':','?','case','=>'].includes(prev.v) &&
            (!next || [';',',',')',']','}'].includes(next.v))) {
          drop.add(i); drop.add(close); continue;
        }
        if (['function','class','{','[','async','await','yield','new','typeof','void','delete','!','~','++','--'].includes(first.v) && !(first.v === '-' || first.v === '+')) continue;
        let depth = 0; const topOps = [];
        for (let j = i + 1; j < close; j++) {
          const v = toks[j].v;
          if (['(','[','{'].includes(v)) depth++;
          else if ([')',']','}'].includes(v)) depth--;
          else if (depth === 0 && toks[j].t === 'op') topOps.push(v);
        }
        if (topOps.includes('=>')) continue;
        const primary = topOps.every(v => v === '.' || v === '?.');
        const unaryNum = (first.v === '-' || first.v === '+') &&
          toks[i + 2] && toks[i + 2].t === 'num' && close === i + 3 &&
          !(prev && prev.v === first.v);
        const additive = topOps.length && topOps.every(v => v === '+' || v === '-') &&
          prev && ['=','return',':',',','(','?','case'].includes(prev.v) &&
          (!next || ['+','-',',',';',')',']','}'].includes(next.v));
        const prevSlot = !prev || [';','{','}','=',',','(',':','?','return','case','=>','&&','||','??','!'].includes(prev.v);
        const nextSlot = !next || [';',',',')',']','}',':','?','&&','||','??'].includes(next.v);
        const plainBinary = prevSlot && nextSlot &&
          !topOps.some(v => [',','?','=', '+=','-=','*=','/=','=>'].includes(v));
        if (primary || plainBinary || unaryNum || additive) { drop.add(i); drop.add(close); }
      }
      if (drop.size) { toks = toks.filter((_, i) => !drop.has(i)); continue; }
    }
    // wrap brace-less if/else/for/while/do bodies (batch insertions)
    {
      const match = matchMap(toks); const inserts = [];
      for (let i = 0; i < toks.length; i++) {
        let bodyStart = -1;
        const v = toks[i].v;
        if (['if','for','while','with'].includes(v) && toks[i + 1] && toks[i + 1].v === '(' &&
            !(toks[i - 1] && toks[i - 1].v === '.')) {
          const close = match.get(i + 1); if (close === undefined) continue;
          bodyStart = close + 1;
        } else if (v === 'else' && toks[i + 1] && toks[i + 1].v !== 'if') bodyStart = i + 1;
        else if (v === 'do' && !(toks[i - 1] && toks[i - 1].v === '.')) bodyStart = i + 1;
        if (bodyStart < 0 || bodyStart >= toks.length) continue;
        if (['{',';'].includes(toks[bodyStart].v)) continue;
        const end = statementExtent(toks, bodyStart, match);
        if (end <= bodyStart) continue;
        inserts.push({ at: bodyStart, tok: { t: 'op', v: '{' } });
        inserts.push({ at: end, tok: { t: 'op', v: '}' } });
      }
      if (inserts.length) {
        inserts.sort((a, b) => b.at - a.at);
        for (const ins of inserts) toks.splice(ins.at, 0, ins.tok);
        continue;
      }
    }
    // else { if (...) {...} } -> else if ... ; bare blocks unwrap (batch)
    {
      const match = matchMap(toks); const kind = braceKindMap(toks);
      const drop = new Set();
      for (let i = 0; i < toks.length - 3; i++) {
        if (toks[i].v !== 'else' || toks[i + 1].v !== '{' || toks[i + 2].v !== 'if') continue;
        const blockClose = match.get(i + 1);
        const ifEnd = statementExtent(toks, i + 2, match);
        if (blockClose === ifEnd && !drop.has(i + 1)) { drop.add(i + 1); drop.add(blockClose); }
      }
      if (drop.size) { toks = toks.filter((_, i) => !drop.has(i)); continue; }
      for (let i = 0; i < toks.length; i++) {
        if (toks[i].v !== '{' || kind.get(i) !== 'block') continue;
        const prev = toks[i - 1];
        if (!prev || ![';','{','}'].includes(prev.v)) continue;
        const close = match.get(i); if (close === undefined) continue;
        let depth = 0, hasScoped = false;
        for (let j = i + 1; j < close; j++) {
          const v = toks[j].v;
          if (['{','(','['].includes(v)) depth++;
          else if (['}',')',']'].includes(v)) depth--;
          else if (depth === 0 && ['let','const','class','function'].includes(v)) { hasScoped = true; break; }
        }
        if (hasScoped) continue;
        drop.add(i); drop.add(close);
      }
      if (drop.size) { toks = toks.filter((_, i) => !drop.has(i)); continue; }
    }
    // statement-level rewrites: comma chains, declaration splitting,
    // ternary / && / || statements (batch, applied back to front)
    {
      const { paren, bracket, object, kind } = depthsAt(toks);
      const edits = [];
      const semi = { t: 'op', v: ';' };
      const wrapPart = (part) => {
        if (part.length && ['function','class','{'].includes(part[0].v)) {
          return [{ t: 'op', v: '(' }, ...part, { t: 'op', v: ')' }];
        }
        return part;
      };
      const matchAll = matchMap(toks);
      const forRanges = [];
      for (let i = 0; i < toks.length - 1; i++) {
        if (toks[i].v === 'for' && toks[i + 1].v === '(') {
          const c = matchAll.get(i + 1);
          if (c !== undefined) forRanges.push([i + 1, c]);
        }
      }
      const inForHeader = (idx) => forRanges.some(([a, b]) => idx > a && idx < b);
      const starts = [0];
      for (let i = 0; i < toks.length; i++) {
        if (toks[i].v === ';') starts.push(i + 1);
        else if ((toks[i].v === '{' || toks[i].v === '}') && kind.get(i) === 'block') starts.push(i + 1);
      }
      for (const start of starts) {
        if (start >= toks.length) continue;
        if (inForHeader(start)) continue;
        let end = start, depth = 0;
        while (end < toks.length) {
          const v = toks[end].v;
          if (['(','[','{'].includes(v)) depth++;
          else if ([')',']','}'].includes(v)) { if (depth === 0) break; depth--; }
          else if (v === ';' && depth === 0) break;
          end++;
        }
        if (end <= start) continue;
        const seg = toks.slice(start, end);
        const first = seg[0].v;
        if (['if','for','while','switch','with','try','catch','finally','do','else',
             'function','class','case','default','break','continue','throw','}',
             ')',']','.','?.','async'].includes(first)) continue;
        if (seg[1] && seg[1].v === ':' && seg[0].t === 'name') continue; // label
        if (seg[0].t === 'op' && !['(','[','{','!','~','-','+','++','--'].includes(first)) continue;
        const topIdx = [];
        { let d = 0;
          for (let j = 0; j < seg.length; j++) {
            const v = seg[j].v;
            if (['(','[','{'].includes(v)) d++;
            else if ([')',']','}'].includes(v)) d--;
            else if (d === 0 && seg[j].t === 'op') topIdx.push(j);
          } }
        const topVals = topIdx.map(j => seg[j].v);
        const assignBefore = (pos) => topIdx.some((j, x) =>
          j < pos && ['=','+=','-=','*=','/=','%=','&=','|=','^=','&&=','||=','??='].includes(topVals[x]));
        if (['var','let','const'].includes(first) && topVals.includes(',')) {
          const parts = splitTopLevel(toks, start + 1, end);
          if (parts.length > 1) {
            const out = [];
            parts.forEach(([a, b], idx) => {
              if (idx) out.push(semi);
              out.push({ t: 'name', v: first }, ...toks.slice(a, b));
            });
            edits.push({ start, end, out });
          }
          continue;
        }
        if (first === 'return' && topVals.includes(',')) {
          const parts = splitTopLevel(toks, start + 1, end);
          if (parts.length > 1) {
            const out = [];
            parts.forEach(([a, b], idx) => {
              if (idx) out.push(semi);
              if (idx === parts.length - 1) out.push({ t: 'name', v: 'return' });
              out.push(...wrapPart(toks.slice(a, b)));
            });
            edits.push({ start, end, out });
          }
          continue;
        }
        if (first === '(' && seg.length > 2) {
          const mAll = matchMap(toks);
          if (mAll.get(start) === end - 1) {
            const parts = splitTopLevel(toks, start + 1, end - 1);
            if (parts.length > 1) {
              const out = [];
              parts.forEach(([a, b], idx) => {
                if (idx) out.push(semi);
                out.push(...wrapPart(toks.slice(a, b)));
              });
              edits.push({ start, end, out });
              continue;
            }
          }
        }
        if (['return','var','let','const'].includes(first)) continue;
        if (topVals.includes(',')) {
          if (topVals.includes('?') || topVals.includes('=>')) continue;
          const parts = splitTopLevel(toks, start, end);
          if (parts.length > 1) {
            const out = [];
            parts.forEach(([a, b], idx) => {
              if (idx) out.push(semi);
              out.push(...wrapPart(toks.slice(a, b)));
            });
            edits.push({ start, end, out });
          }
          continue;
        }
        const qPos = topVals.indexOf('?');
        if (qPos >= 0) {
          const qIdx = topIdx[qPos];
          if (assignBefore(qIdx)) continue;
          let colon = -1, nested = 0, d = 0;
          for (let j = qIdx + 1; j < seg.length; j++) {
            const v = seg[j].v;
            if (['(','[','{'].includes(v)) d++;
            else if ([')',']','}'].includes(v)) d--;
            else if (d === 0 && v === '?') nested++;
            else if (d === 0 && v === ':') { if (nested === 0) { colon = j; break; } nested--; }
          }
          if (colon > 0) {
            edits.push({ start, end, out: [
              { t: 'name', v: 'if' }, { t: 'op', v: '(' }, ...seg.slice(0, qIdx), { t: 'op', v: ')' },
              { t: 'op', v: '{' }, ...wrapPart(seg.slice(qIdx + 1, colon)), semi, { t: 'op', v: '}' },
              { t: 'name', v: 'else' },
              { t: 'op', v: '{' }, ...wrapPart(seg.slice(colon + 1)), semi, { t: 'op', v: '}' },
            ] });
          }
          continue;
        }
        const logicPos = topVals.findIndex(v => v === '&&' || v === '||');
        if (logicPos >= 0) {
          const j = topIdx[logicPos];
          if (assignBefore(j)) continue;
          const left = seg.slice(0, j), right = seg.slice(j + 1);
          if (!left.length || !right.length) continue;
          const cond = seg[j].v === '&&' ? left
            : [{ t: 'op', v: '!' }, { t: 'op', v: '(' }, ...left, { t: 'op', v: ')' }];
          edits.push({ start, end, out: [
            { t: 'name', v: 'if' }, { t: 'op', v: '(' }, ...cond, { t: 'op', v: ')' },
            { t: 'op', v: '{' }, ...wrapPart(right), semi, { t: 'op', v: '}' },
          ] });
        }
      }
      // drop overlapping edits (nested statements are separate starts, but a
      // segment containing a nested block may overlap inner edits)
      edits.sort((a, b) => a.start - b.start);
      const clean = [];
      for (const e of edits) {
        if (clean.length && e.start < clean[clean.length - 1].end) continue;
        clean.push(e);
      }
      if (clean.length) {
        for (let i = clean.length - 1; i >= 0; i--) {
          toks.splice(clean[i].start, clean[i].end - clean[i].start, ...clean[i].out);
        }
        continue;
      }
    }
    // stray semicolon after a block statement: if (...) { ... };
    {
      const match = matchMap(toks); const kind = braceKindMap(toks); const drop = new Set();
      for (let i = 1; i < toks.length; i++) {
        if (toks[i].v !== ';' || toks[i - 1].v !== '}' || kind.get(i - 1) !== 'block') continue;
        const open = match.get(i - 1); if (open === undefined) continue;
        const before = toks[open - 1];
        let isBlockStmt = false;
        if (before && before.v === ')') {
          const parenOpen = match.get(open - 1);
          const kw = parenOpen !== undefined ? toks[parenOpen - 1] : null;
          isBlockStmt = !!(kw && ['if','for','while','with','switch','catch'].includes(kw.v));
        } else if (before && (['else','try','finally','do'].includes(before.v) ||
            before.v === '{' || before.v === '}' || before.v === ';')) isBlockStmt = true;
        if (isBlockStmt) drop.add(i);
      }
      if (drop.size) { toks = toks.filter((_, i) => !drop.has(i)); continue; }
    }
    // catch (e) {} with unused e -> catch {} (batch)
    {
      const match = matchMap(toks); const drop = new Set();
      for (let i = 0; i < toks.length - 4; i++) {
        if (toks[i].v !== 'catch' || toks[i + 1].v !== '(' || toks[i + 2].t !== 'name' ||
            toks[i + 3].v !== ')' || !toks[i + 4] || toks[i + 4].v !== '{') continue;
        const close = match.get(i + 4); if (close === undefined) continue;
        const name = toks[i + 2].v;
        const used = toks.slice(i + 5, close).some((t, idx, arr) =>
          t.t === 'name' && t.v === name && !(arr[idx - 1] && arr[idx - 1].v === '.'));
        if (!used) { drop.add(i + 1); drop.add(i + 2); drop.add(i + 3); }
      }
      if (drop.size) { toks = toks.filter((_, i) => !drop.has(i)); continue; }
    }
    break;
  }
  return toks;
}

// ---------- scope-aware renaming ----------
function camelWords(text) {
  const abbrev = { pred:'prediction', img:'image', btn:'button', pass:'password', num:'number',
    msg:'message', cfg:'config', el:'element', ctx:'context', val:'value', idx:'index',
    len:'length', arr:'array', obj:'object', fn:'function', cb:'callback', req:'request',
    res:'response', err:'error', prd:'period', amt:'amount', qty:'quantity', desc:'description' };
  const words = String(text).replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/).filter(Boolean)
    .map(w => abbrev[w.toLowerCase()] || w);
  if (!words.length) return '';
  return words.map((w, i) => i === 0
    ? w.charAt(0).toLowerCase() + w.slice(1)
    : w.charAt(0).toUpperCase() + w.slice(1)).join('');
}
function isUglyName(name) {
  if (['id','ok'].includes(name)) return false;
  if (name.length <= 2) return true;
  if (/^_0x/.test(name)) return true;
  if (/^(value|helper|temp|item|data|result)\d+$/.test(name)) return true;
  if (/^[A-Za-z][A-Za-z0-9]$/.test(name)) return true;
  if (/^[A-Z]{2,3}$/.test(name)) return true;
  if (!/[aeiouAEIOU]/.test(name) && name.length <= 4) return true;
  return false;
}
function analyzeScopes(toks) {
  const match = matchMap(toks);
  const kind = braceKindMap(toks);
  const scopes = [];
  const mkScope = (start, end, scopeKind) => {
    const s = { id: scopes.length, start, end, kind: scopeKind, parent: null,
      bindings: new Map(), children: [] };
    scopes.push(s); return s;
  };
  const root = mkScope(0, toks.length - 1, 'root');
  const funcs = []; // {start,end,bodyOpen,bodyClose,nameIdx,isDecl,params:[{name,idx,key}],scope}
  const parseParams = (open, close) => {
    const params = [];
    if (close <= open + 1) return params;
    for (const [a, b] of splitTopLevel(toks, open + 1, close)) {
      collectPatternNames(toks, a, b, params);
    }
    return params;
  };
  function collectPatternNames(toks2, a, b, out) {
    // binding names inside a declaration/param pattern range [a,b)
    let i = a;
    if (toks2[i] && toks2[i].v === '...') i++;
    if (!toks2[i]) return;
    if (toks2[i].t === 'name') { out.push({ name: toks2[i].v, idx: i, key: null }); return; }
    if (toks2[i].v === '{') {
      const close = match.get(i); if (close === undefined) return;
      for (const [pa, pb] of splitTopLevel(toks2, i + 1, Math.min(close, b))) {
        if (toks2[pa].v === '...') { collectPatternNames(toks2, pa, pb, out); continue; }
        // key : pattern  |  shorthand  |  shorthand = default
        let colon = -1, d = 0;
        for (let j = pa; j < pb; j++) {
          const v = toks2[j].v;
          if (['(','[','{'].includes(v)) d++;
          else if ([')',']','}'].includes(v)) d--;
          else if (d === 0 && v === ':') { colon = j; break; }
          else if (d === 0 && v === '=') break;
        }
        if (colon > 0) {
          const keyTok = toks2[pa];
          const key = keyTok.t === 'str' ? strValue(keyTok) : keyTok.v;
          const before = out.length;
          collectPatternNames(toks2, colon + 1, pb, out);
          for (let x = before; x < out.length; x++) if (!out[x].key) out[x].key = key;
        } else if (toks2[pa].t === 'name') {
          out.push({ name: toks2[pa].v, idx: pa, key: toks2[pa].v, shorthand: true });
        }
      }
      return;
    }
    if (toks2[i].v === '[') {
      const close = match.get(i); if (close === undefined) return;
      for (const [pa, pb] of splitTopLevel(toks2, i + 1, Math.min(close, b))) {
        collectPatternNames(toks2, pa, pb, out);
      }
    }
  }
  // function declarations / expressions
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].v !== 'function') continue;
    let j = i + 1;
    if (toks[j] && toks[j].v === '*') j++;
    let nameIdx = -1;
    if (toks[j] && toks[j].t === 'name') { nameIdx = j; j++; }
    if (!toks[j] || toks[j].v !== '(') continue;
    const pClose = match.get(j); if (pClose === undefined) continue;
    const bodyOpen = pClose + 1;
    if (!toks[bodyOpen] || toks[bodyOpen].v !== '{') continue;
    const bodyClose = match.get(bodyOpen); if (bodyClose === undefined) continue;
    const prev = toks[i - 1];
    const isDecl = !prev || [';','{','}'].includes(prev.v) ||
      (prev.t === 'name' && ['export','default','async'].includes(prev.v) &&
       (!toks[i - 2] || [';','{','}'].includes(toks[i - 2].v)));
    funcs.push({ start: i, end: bodyClose, bodyOpen, bodyClose, nameIdx, isDecl,
      params: parseParams(j, pClose), paramOpen: j, paramClose: pClose });
  }
  // arrow functions
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].v !== '=>') continue;
    let paramStart, params;
    if (toks[i - 1] && toks[i - 1].v === ')') {
      const open = match.get(i - 1); if (open === undefined) continue;
      paramStart = open; params = parseParams(open, i - 1);
    } else if (toks[i - 1] && toks[i - 1].t === 'name') {
      paramStart = i - 1; params = [{ name: toks[i - 1].v, idx: i - 1, key: null }];
    } else continue;
    let bodyOpen = i + 1, bodyClose, end;
    if (toks[bodyOpen] && toks[bodyOpen].v === '{') {
      bodyClose = match.get(bodyOpen); if (bodyClose === undefined) continue;
      end = bodyClose;
    } else {
      let d = 0; end = bodyOpen;
      while (end < toks.length) {
        const v = toks[end].v;
        if (['(','[','{'].includes(v)) d++;
        else if ([')',']','}'].includes(v)) { if (d === 0) break; d--; }
        else if (d === 0 && [',',';'].includes(v)) break;
        end++;
      }
      end--; bodyClose = end;
    }
    funcs.push({ start: paramStart, end, bodyOpen, bodyClose, nameIdx: -1, isDecl: false,
      params, arrow: true, paramOpen: paramStart, paramClose: i - 1 });
  }
  funcs._paramOpens = new Set(funcs.map(f => f.paramOpen));
  // methods: name ( params ) { body }  (object / class)
  for (let i = 0; i < toks.length - 2; i++) {
    const t = toks[i];
    if (t.t !== 'name' || RESERVED.has(t.v)) continue;
    if (!toks[i + 1] || toks[i + 1].v !== '(') continue;
    const prev = toks[i - 1];
    if (!prev || !['{',',',';','}'].includes(prev.v) &&
        !(prev.t === 'name' && ['get','set','async','static'].includes(prev.v))) continue;
    if (funcs._paramOpens && funcs._paramOpens.has(i + 1)) continue;
    const pClose = match.get(i + 1); if (pClose === undefined) continue;
    const bodyOpen = pClose + 1;
    if (!toks[bodyOpen] || toks[bodyOpen].v !== '{' || kind.get(bodyOpen) !== 'block') continue;
    const bodyClose = match.get(bodyOpen); if (bodyClose === undefined) continue;
    funcs.push({ start: i, end: bodyClose, bodyOpen, bodyClose, nameIdx: -1, isDecl: false,
      params: parseParams(i + 1, pClose), method: true, paramOpen: i + 1, paramClose: pClose });
  }
  for (const f of funcs) f.scope = mkScope(f.start, f.end, 'function');
  // catch scopes + block scopes
  const catchScopes = [];
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].v === 'catch' && toks[i + 1] && toks[i + 1].v === '(' &&
        toks[i + 2] && toks[i + 2].t === 'name' && toks[i + 3] && toks[i + 3].v === ')' &&
        toks[i + 4] && toks[i + 4].v === '{') {
      const close = match.get(i + 4); if (close === undefined) continue;
      const s = mkScope(i, close, 'catch');
      catchScopes.push({ scope: s, name: toks[i + 2].v, idx: i + 2 });
    }
  }
  const funcBodyOpens = new Set(funcs.map(f => f.bodyOpen));
  const catchBodyCloses = new Set(catchScopes.map(c => c.scope.end));
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].v === '{' && kind.get(i) === 'block') {
      const close = match.get(i); if (close === undefined) continue;
      if (funcBodyOpens.has(i)) continue;
      if (catchBodyCloses.has(close)) continue;
      mkScope(i, close, 'block');
    }
  }
  // parent by smallest containing range
  const sorted = [...scopes].sort((a, b) => (a.end - a.start) - (b.end - b.start));
  for (const s of scopes) {
    if (s === root) continue;
    let best = root;
    for (const cand of sorted) {
      if (cand === s) continue;
      if (cand.start <= s.start && s.end <= cand.end &&
          (cand.end - cand.start) < (best.end - best.start)) best = cand;
    }
    s.parent = best; best.children.push(s);
  }
  root.parent = null;
  const tokenScope = new Array(toks.length).fill(root);
  {
    const byStart = new Map();
    for (const s of scopes) {
      if (s === root) continue;
      if (!byStart.has(s.start)) byStart.set(s.start, []);
      byStart.get(s.start).push(s);
    }
    for (const list of byStart.values()) list.sort((a, b) => (b.end - b.start) - (a.end - a.start));
    const stack = [root];
    for (let i = 0; i < toks.length; i++) {
      while (stack.length > 1 && i > stack[stack.length - 1].end) stack.pop();
      const starting = byStart.get(i);
      if (starting) for (const s of starting) {
        if (s.end >= i) stack.push(s);
      }
      // innermost containing scope (stack may hold a non-containing scope
      // if ranges overlap oddly; walk down to a containing one)
      let top = stack[stack.length - 1];
      while (top !== root && !(top.start <= i && i <= top.end)) { stack.pop(); top = stack[stack.length - 1]; }
      tokenScope[i] = top;
    }
  }
  const scopeAt = (idx) => tokenScope[Math.max(0, Math.min(idx, toks.length - 1))] || root;
  const declTokens = new Set();
  const addBinding = (scope, name, info) => {
    let b = scope.bindings.get(name);
    if (!b) {
      b = { name, scope, declTokens: [], refs: [], shorthandRefs: [], kinds: [],
        inits: [], func: null, key: null, paramOf: null, newName: null };
      scope.bindings.set(name, b);
    }
    if (info.idx !== undefined && info.idx >= 0) { b.declTokens.push(info.idx); declTokens.add(info.idx); }
    if (info.kind) b.kinds.push(info.kind);
    if (info.init) b.inits.push(info.init);
    if (info.func) b.func = info.func;
    if (info.key) b.key = info.key;
    if (info.shorthand) b.shorthandDecl = true;
    if (info.paramOf) b.paramOf = info.paramOf;
    return b;
  };
  // function names + params
  for (const f of funcs) {
    if (f.nameIdx >= 0) {
      const name = toks[f.nameIdx].v;
      if (f.isDecl) {
        let s = scopeAt(f.start);
        // declaration binds in the enclosing scope, not its own
        while (s && s.kind === 'function' && s.start === f.start) s = s.parent;
        addBinding(s || root, name, { idx: f.nameIdx, kind: 'function', func: f });
      } else {
        addBinding(f.scope, name, { idx: f.nameIdx, kind: 'function', func: f });
      }
    }
    f.params.forEach((p, pi) => {
      addBinding(f.scope, p.name, { idx: p.idx, kind: 'param', key: p.key,
        shorthand: p.shorthand, paramOf: { func: f, index: pi } });
    });
  }
  for (const c of catchScopes) {
    addBinding(c.scope, c.name, { idx: c.idx, kind: 'catch' });
  }
  // var / let / const / class declarations
  for (let i = 0; i < toks.length; i++) {
    const v = toks[i].v;
    if (v === 'class' && toks[i + 1] && toks[i + 1].t === 'name') {
      addBinding(scopeAt(i), toks[i + 1].v, { idx: i + 1, kind: 'class' });
      continue;
    }
    if (!['var','let','const'].includes(v)) continue;
    if (toks[i - 1] && toks[i - 1].v === '.') continue;
    let j = i + 1;
    while (j < toks.length) {
      // one declarator: pattern (= init)?
      const patStart = j;
      let patEnd = j;
      if (toks[j].v === '{' || toks[j].v === '[') {
        const c = match.get(j); if (c === undefined) break;
        patEnd = c + 1;
      } else if (toks[j].t === 'name') patEnd = j + 1;
      else break;
      let init = null, dEnd = patEnd;
      if (toks[patEnd] && toks[patEnd].v === '=') {
        let d = 0; dEnd = patEnd + 1;
        while (dEnd < toks.length) {
          const tv = toks[dEnd].v;
          if (['(','[','{'].includes(tv)) d++;
          else if ([')',']','}'].includes(tv)) { if (d === 0) break; d--; }
          else if (d === 0 && [',',';'].includes(tv)) break;
          dEnd++;
        }
        init = [patEnd + 1, dEnd];
      }
      const names = [];
      collectPatternNames(toks, patStart, patEnd, names);
      let scope = scopeAt(i);
      if (v === 'var') {
        while (scope && scope.kind !== 'function' && scope.kind !== 'root') scope = scope.parent;
        scope = scope || root;
      }
      for (const n of names) {
        const initFunc = init ? funcs.find(f => f.start >= init[0] && f.start < init[1] &&
          (toks[init[0]].v === 'function' || toks[init[0]].v === 'async' ||
           f.arrow && f.start === init[0])) : null;
        addBinding(scope, n.name, { idx: n.idx, kind: v, init, key: n.key,
          shorthand: n.shorthand, func: initFunc || undefined });
      }
      if (toks[dEnd] && toks[dEnd].v === ',') { j = dEnd + 1; continue; }
      break;
    }
  }
  // references
  const allBindings = [];
  for (const s of scopes) for (const b of s.bindings.values()) allBindings.push(b);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.t !== 'name' || RESERVED.has(t.v)) continue;
    if (declTokens.has(i)) continue;
    const prev = toks[i - 1], next = toks[i + 1];
    if (prev && (prev.v === '.' || prev.v === '?.')) continue;
    if (next && next.v === ':' && prev && (prev.v === '{' || prev.v === ',')) continue; // object key
    if (next && next.v === ':' && (!prev || [';','{','}'].includes(prev.v))) continue; // label
    if (prev && ['break','continue'].includes(prev.v)) continue;
    let s = scopeAt(i), binding = null;
    while (s) {
      if (s.bindings.has(t.v)) { binding = s.bindings.get(t.v); break; }
      s = s.parent;
    }
    if (!binding) continue;
    const shorthand = prev && (prev.v === '{' || prev.v === ',') &&
      next && (next.v === ',' || next.v === '}') &&
      kind.get(prev.v === '{' ? i - 1 : (() => { let d = 0; for (let x = i - 1; x >= 0; x--) { const vv = toks[x].v; if ([')',']','}'].includes(vv)) d++; else if (['(','[','{'].includes(vv)) { if (d === 0) return x; d--; } } return -1; })()) === 'object';
    if (shorthand) binding.shorthandRefs.push(i);
    else binding.refs.push(i);
  }
  const funcByScope = new Map(funcs.map(f => [f.scope, f]));
  return { root, scopes, funcs, allBindings, scopeAt, match, kind, funcByScope };
}
function inferName(b, toks, ctx) {
  // Translate already-renamed bindings so nested locals can be inferred
  // from readable context (countA, sides, scoreA...) not original ugly names.
  const textOf = (a, e) => toks.slice(a, e).map((t, k) =>
    (ctx.renamedByIdx && ctx.renamedByIdx.get(a + k)) || t.v).join(' ');
  const initText = b.inits.map(([a, e]) => textOf(a, e)).join(' ; ');
  const bodyText = b.func ? textOf(b.func.bodyOpen, b.func.bodyClose + 1) : '';
  const strings = [];
  const collectStrings = (a, e) => {
    for (let i = a; i < e; i++) if (toks[i].t === 'str') { const v = strValue(toks[i]); if (v) strings.push(v); }
  };
  b.inits.forEach(([a, e]) => collectStrings(a, e));
  if (b.func) collectStrings(b.func.bodyOpen, b.func.bodyClose + 1);
  const allText = initText + ' ' + bodyText;
  const props = new Set();
  for (const r of b.refs) {
    if (toks[r + 1] && toks[r + 1].v === '.' && toks[r + 2]) props.add(toks[r + 2].v);
  }
  const refTextEarly = b.refs.map(r => textOf(Math.max(0, r - 6), Math.min(toks.length, r + 40))).join(' ; ');
  let encFuncEarly = b.paramOf ? b.paramOf.func : null;
  if (!encFuncEarly && ctx.funcByScope) {
    let sc = b.scope;
    if (b.func && sc === b.func.scope) sc = sc.parent;
    while (sc && !ctx.funcByScope.has(sc)) sc = sc.parent;
    if (sc) encFuncEarly = ctx.funcByScope.get(sc);
  }
  const encBindingEarly = encFuncEarly && ctx.allBindings
    ? ctx.allBindings.find(x => x.func === encFuncEarly && x !== b) : null;
  const encNameEarly = (encBindingEarly && (encBindingEarly.newName || encBindingEarly.name)) || '';
  const has = (re) => re.test(allText);
  const strHas = (re) => strings.some(s => re.test(s));
  // destructured key with a known meaning
  if (b.key) {
    const keyMap = { n:'name', d:'decay', w:'weight', th:'threshold', p:'progress',
      s:'side', pred:'prediction', conf:'confidence', ok:'isOk', pw:'password' };
    if (keyMap[b.key] && b.key.length <= 4) {
      if (b.key === 'n' && strHas(/rec-|streak|markov/)) return 'strategyName';
      return keyMap[b.key];
    }
    if (b.key.length > 2) return camelWords(b.key);
  }
  // DOM element from id / selector
  {
    const m = initText.match(/getElementById \( (["'])((?:(?!\1).)+)\1 \)/) ||
      initText.match(new RegExp('(?:' + [...ctx.domHelpers].join('|') + ') \\( (["\'])((?:(?!\\1).)+)\\1 \\)'));
    if (m && ctx.domHelpers.size || initText.includes('getElementById')) {
      const mm = initText.match(/\( (["'])((?:(?!\1).)+)\1 \)/);
      if (mm) { const n = camelWords(mm[2]); if (n) return n; }
    }
    const qs = initText.match(/querySelector(All)? \( (["'])((?:(?!\2).)+)\2 \)/);
    if (qs) {
      const base = camelWords(qs[3].replace(/^[.#]/, ''));
      if (base) return qs[1] ? (base.endsWith('s') ? base : base + 's') : base;
    }
    if (/getContext \(/.test(initText)) {
      const obj = initText.split(' . ')[0].trim();
      const objBinding = ctx.byName.get(obj);
      const prefix = objBinding && objBinding.newName ? objBinding.newName.replace(/Canvas$/, '') : '';
      return prefix ? prefix + 'CanvasContext' : 'canvasContext';
    }
  }
  const isFunction = b.kinds.includes('function') ||
    /^(async )?function\b/.test(initText.trim()) || /=>/.test(initText) && b.inits.length &&
    toks[b.inits[0][0]] && (toks[b.inits[0][0]].v === '(' || toks[b.inits[0][0]].t === 'name') &&
    initText.includes('=>') && !initText.includes(' . map') && !initText.includes(' . filter');
  if (isFunction || b.func) {
    if (b.func && /initPanelDrag/.test(encNameEarly)) return 'endDrag';
    if (b.func && /combineStrategyVotes/.test(encNameEarly)) {
      return /push/.test(bodyText) ? 'addVote' : 'markovVote';
    }
    if (b.func && /fetchDrawHistory/.test(encNameEarly)) return 'tryNextProxy';
    if (b.func && /showScanningAnimation/.test(encNameEarly)) return 'scanFrame';
    const rules = [
      [/return document \. getElementById/, 'getElementById'],
      [/pointerdown/, 'initPanelDrag'],
      [/AudioContext/, 'playBeepSound'],
      [/\/passwords\/.*DELETE|DELETE.*\/passwords\//, 'verifyPasswordOnServer'],
      [/sessionStorage.*fetch|fetch.*sessionStorage/, 'restoreSavedLogin'],
      [/classList \. remove \( "minimized"/, 'showPanel'],
      [/classList \. add \( "minimized"/, 'hidePanel'],
      [/ACCESS LOCKED/, 'showLockedStatus'],
      [/classList \. toggle \( "denied"/, 'setStatusMessage'],
      [/vibrate/, 'showErrorMessage'],
      [/auth-locked.*LOGOUT|LOGOUT.*auth-locked/, 'onLoginSuccess'],
      [/removeItem.*LOGIN|LOGIN.*removeItem/, 'logout'],
      [/VERIFYING/, 'handleLogin'],
      [/createOscillator/, 'playBeepSound'],
      [/push \( \{[^}]*vy/, 'launchConfetti'],
      [/clearRect.*requestAnimationFrame|requestAnimationFrame.*clearRect/, 'animateConfetti'],
      [/return \{ level : 1 , lossCount/, 'createDefaultState'],
      [/localStorage \. getItem/, 'loadSavedState'],
      [/localStorage \. setItem/, 'saveState'],
      [/pending.*lastResolved|lastResolved.*pending|expired.*pending|pending.*won/, 'resolvePendingPrediction'],
      [/result-3d-badge|img-glow/, 'showPredictionResult'],
      [/return String \( Number \(.*\) \+ 1 \)|return \( Number \(.*\) \+ 1 \) \. toString/, 'getNextPeriodText'],
      [/fallbackDigitMap|Hb \[/, 'showFallbackPrediction'],
      [/BIG.*5 \+|5 \+.*BIG/, 'pickPredictionDigit'],
      [/votes.*reasons|reasons.*votes/, 'combineStrategyVotes'],
      [/strategyScores.*total \+\+|total \+\+.*strategyScores/, 'updateStrategyScores'],
      [/win \+ 2.*total \+ 4|total \+ 4.*win/, 'getStrategyWeight'],
      [/log2/, 'calculateEntropy'],
      [/pred.*conf.*skip|skip.*conf.*pred/, 'makePrediction'],
      [/\. pred ===|pred ===/, 'isPredictionCorrect'],
      [/openCode|winNumber/, 'getDrawNumber'],
      [/issueNumber|periodNumber/, 'getPeriodId'],
      [/return [^;]*\? "big" : "small"|return [^;]*\? 'big' : 'small'/, 'getBigSmallSide'],
      [/RED.*GREEN|GREEN.*RED/, 'getOppositeColor'],
      [/GetHistoryIssuePage|GetHistory/, 'getHistoryUrl'],
      [/localeCompare/, 'comparePeriods'],
      [/level.*lossCount.*winStreak|lossCount.*winStreak.*pending/, 'createDefaultState'],
      [/localStorage \. getItem/, 'loadSavedState'],
      [/localStorage \. setItem/, 'saveState'],
      [/pending = \{/, 'updatePrediction'],
      [/pending.*won|won.*pending/, 'resolvePendingPrediction'],
      [/AbortController/, 'fetchDrawHistory'],
      [/setInterval.*1000|1000.*setInterval/, 'startAutoRefresh'],
      [/pending = null.*is-scanning|is-scanning.*pending = null/, 'resetPredictionState'],
      [/SIGNAL LOCKED/, 'showScanningAnimation'],
      [/result-3d-badge|img-glow/, 'showPredictionResult'],
      [/#prd/, 'showNextPeriod'],
      [/ACCURACY|accuracyValue|65 \+ Math \. floor \( Math \. random/, 'updateAccuracyDisplay'],
      [/clientWidth.*clientHeight|clientHeight.*clientWidth/, 'resizeCanvas'],
      [/getBoundingClientRect.*offsetWidth|offsetWidth.*getBoundingClientRect/, 'keepPanelOnScreen'],
      [/BIG.*SMALL.*slice|slice.*BIG.*SMALL/, 'predictBigSmall'],
      [/addEventListener/, 'initEventHandlers'],
      [/fetch \(/, 'fetchData'],
      [/textContent =/, 'updateDisplayText'],
      [/classList/, 'updatePanelState'],
    ];
    for (const [re, name] of rules) if (has(re) || strHas(re)) return name;
    if (strHas(/https?:\/\//)) return 'buildUrl';
    // fall through to enclosing-context inference below
  }
  // parameters from usage
  if (b.kinds.includes('catch')) return 'error';
  if (b.kinds.includes('param')) {
    if (props.has('target') || props.has('pointerId') || props.has('clientX') ||
        props.has('preventDefault') || props.has('key')) return 'event';
    if (props.has('pred')) return 'prediction';
    if (props.has('votes') && props.has('period')) return 'pendingPrediction';
    if (props.has('votes')) return 'predictionResult';
    if (props.has('number') || props.has('openCode') || props.has('winNumber')) return 'drawResult';
    if (props.has('issueNumber') || props.has('issue')) return 'drawResult';
    if (props.has('x') && props.has('y') && (props.has('vy') || props.has('color'))) return 'particle';
    if (props.has('n') && props.has('s')) return 'result';
    if (props.has('expiry')) return 'passwordData';
    if (/scanFrame|animateConfetti|animationFrame/.test(encNameEarly)) return 'frameTime';
    if (/resolvePendingPrediction \( [A-Za-z_$][\w$]* \)/.test(refTextEarly) && /predictBigSmall/.test(refTextEarly)) return 'drawHistory';
    if (/encodeURIComponent \( [A-Za-z_$][\w$]* \)/.test(refTextEarly) && /https?:/.test(refTextEarly)) return 'url';
    if (/resolvePendingPrediction/.test(encNameEarly)) return 'drawHistory';
    if (/showPredictionResult/.test(encNameEarly)) return 'result';
    // callback params: receiver context
    const f = b.paramOf && b.paramOf.func;
    if (f) {
      const before = textOf(Math.max(0, f.start - 14), f.start);
      if (/addEventListener/.test(before) && toks[f.start - 1] &&
          ['(', ','].includes(toks[f.start - 1].v)) return 'event';
      if (/\. (map|filter|forEach|find|some|every) \(/.test(before) || /\b(map|filter|forEach|find|some|every) \(/.test(before)) {
        if (b.paramOf.index === 1) return 'index';
        const recv = before.match(/([A-Za-z_$][\w$]*) \. (?:map|filter|forEach|find|some|every)/);
        const recvBinding = recv && ctx.byName.get(recv[1]);
        const recvName = (recvBinding && recvBinding.newName) || (recv && recv[1]) || '';
        if (/image/i.test(recvName)) return 'imageUrl';
        if (/ball/i.test(recvName)) return 'scanBall';
        if (/side|history/i.test(recvName)) return 'side';
        if (/strateg/i.test(recvName)) return 'strategy';
        if (/entries/.test(before)) return 'entry';
        return 'item';
      }
      if (/\. reduce \(/.test(before)) return b.paramOf.index === 0 ? 'total' : 'item';
      if (/\. then \(/.test(before)) return 'response';
      if (/\. catch \(/.test(before)) return 'error';
      if (/setTimeout|setInterval|requestAnimationFrame/.test(before) && b.paramOf.index === 0 &&
          /performance|now|timestamp/.test(textOf(f.bodyOpen, Math.min(f.bodyClose, f.bodyOpen + 60)))) return 'frameTime';
    }
  }
  // nested prediction locals (init/ref text already translated to readable names)
  {
    const init = initText.trim();
    const refs = refTextEarly + ' ; ' + (b.declTokens[0] != null ? textOf(Math.max(0, b.declTokens[0] - 10), Math.min(toks.length, b.declTokens[0] + 90)) : '');
    const declIdx = b.declTokens[0];
    const isForVar = declIdx != null && toks[declIdx - 1] &&
      ['let','var','const'].includes(toks[declIdx - 1].v) &&
      toks[declIdx - 2] && toks[declIdx - 2].v === '(' &&
      toks[declIdx - 3] && toks[declIdx - 3].v === 'for';
    if (isForVar && !init) {
      if (/"cycle-/.test(refs)) return 'cycleLength';
      if (/"ac-/.test(refs)) return 'lagLength';
      if (/"ngram-/.test(refs)) return 'patternLength';
      return 'item';
    }
    if (isForVar) {
      if (/alt-strong|alt-mid/.test(refs)) return 'altIndex';
      if (/runLengths|averageRunLength/.test(refs)) return 'runIndex';
      if (/changeRatio|lastIndex/.test(refs) && /changeCount/.test(refs)) return 'changeIndex';
      if (/streakLength/.test(refs) && /latestSide/.test(refs)) return 'streakIndex';
      if (/cycleLength/.test(refs)) return init === '1' ? 'stepIndex' : 'cycleIndex';
      if (/lagLength/.test(refs)) return 'lagIndex';
      if (/candidatePattern|latestPattern|markov|ngram|antipattern/.test(refs)) return 'patternIndex';
      if (/patternLength|valueValue/.test(init) && /ngram/.test(refs)) return 'startIndex';
      const indexTaken = ctx.assigned && ctx.assigned.some(a => a.name === 'index' &&
        a.start <= b.scope.end && b.scope.start <= a.end);
      return indexTaken ? 'innerIndex' : 'index';
    }
    if (/^Math \. pow \( decay/.test(init)) return 'itemWeight';
    if (init === '0' && /\+= itemWeight/.test(refs) &&
        (refs.match(/\+= itemWeight/g) || []).length >= 1 &&
        /countA/.test(refs) && /countB/.test(refs) && /totalWeight|countA \/ /.test(refs + init)) {
      // third accumulator in rec block is total weight; countA/countB handled earlier by order
    }
    if (/^countA \/ totalWeight$/.test(init)) return 'weightedRatioA';
    if (/^countA \+ countB$/.test(init)) return 'totalMatches';
    if (/^\( countA \+ 1 \) \/ \( totalMatches \+ 2 \)$/.test(init)) return 'smoothedRatioA';
    if (/^Math \. abs \( smoothedRatioA - 0\.5 \) \* 2$/.test(init)) return 'confidenceStrength';
    if (/^Math \. min \( 1 , totalMatches \/ 3 \)$/.test(init)) return 'sampleFactor';
    if (/\. length$/.test(init) && /wilson|zScore/.test(refs)) return 'sampleSize';
    if (/^countA \/ sampleSize$/.test(init)) return 'ratioA';
    if (/^1 \+ .*zScore \* zScore.*\/ (sampleSize|totalCount)/.test(init)) return 'wilsonDenominator';
    if (/^\( (ratioA|observedWinRate) \+ .*zScore.*\/ [A-Za-z_$][\w$]*$/.test(init) && !/sqrt/.test(init)) return 'wilsonCenter';
    if (/^[A-Za-z_$][\w$]* - marginOfError$/.test(init)) return 'lowerBound';
    if (/^winRate$/.test(init)) return 'observedWinRate';
    if (/^[A-Za-z_$][\w$]* \+ marginOfError$/.test(init)) return 'upperBound';
    if (/^sides \[ 0 \]$/.test(init)) return /runLengths|averageRunLength/.test(refs) ? 'runSide' : (/antipattern/.test(refs) ? 'antipatternSide' : (/= sides \[/.test(refs) ? 'currentSide' : 'latestSide'));
    if (/^sides \[ \(? ?(index|innerIndex\d*|patternIndex) - 1/.test(init)) return 'nextSide';
    if (/\. slice \(.*\. join \( "" \)$/.test(init)) {
      return /=== (latestPattern|recentItems)|!== (latestPattern|recentItems)/.test(refs)
        ? 'candidatePattern' : 'latestPattern';
    }
    if (init === '[ ]' && /push \( \{[^}]*vy/.test(refs)) return 'confettiParticles';
    if (init === '[ ]' && (/averageRunLength|maxRunLength/.test(refs) || (/\. reduce \(/.test(refs) && /Math \. max \( \.\.\./.test(refs)))) return 'runLengths';
    if (init === '1' && /(runLengths|reasonsElement) \. push/.test(refs)) return 'currentRunLength';
    if (/\. slice \( 5 , 10 \)/.test(init) && /filter/.test(init) && !/\/ 5$/.test(init)) return 'previousCountA';
    if (/\. slice \( 5 , 10 \).*\/ 5$/.test(init)) return 'middleRatioA';
    if (/\. slice \( 10 , 15 \).*\/ 5$/.test(init)) return 'olderRatioA';
    if (/^countA - previousCountA$/.test(init)) return 'momentumDiff';
    if (/^ratioA - middleRatioA/.test(init)) return 'acceleration';
    if (/^scoreA \+ scoreB/.test(init)) return 'totalScore';
    if (/^Math \. abs \( scoreA - scoreB \)$/.test(init)) return 'scoreDiff';
    if (/^Math \. max \( scoreA , scoreB \)$/.test(init)) return 'topScore';
    if (/^topScore \/ totalScore$/.test(init)) return /0\.4 \*/.test(refs) ? 'confidence' : 'rawConfidence';
    if (/^scoreDiff \/ totalScore$/.test(init)) return 'scoreGapRatio';
    if (/^matchCount \/ voteCount$/.test(init)) return 'agreementRatio';
    if (init === '0' && /log2/.test(refs)) return 'divergence';
    if (init === '0' && /\+\+/.test(refs) && /sides \[[^\]]+\] !== sides/.test(refs)) return /alt-strong|alt-mid/.test(refs) ? 'altChangeCount' : 'changeCount';
    if (/(changeCount|scoreBText) \/ lastIndex/.test(init) || (/lastIndex/.test(init) && /changeCount/.test(init))) return 'changeRatio';
    if (/^state \. pending$/.test(init)) return 'pendingPrediction';
    if (/^isPredictionCorrect \(/.test(init)) return 'didWin';
    if (init === 'null' && /getDrawNumber|isPredictionCorrect/.test(refs)) return 'actualDraw';
    if (/Math \. min \( 1 , \( frameTime - startTime \)/.test(init)) return 'scanProgress';
    if (init === 'false' && (/showScanningAnimation/.test(encNameEarly) || (/= true/.test(refs) && /isLoggedIn/.test(refs) && /requestAnimationFrame|SIGNAL LOCKED/.test(refs)))) return 'isScanRunning';
    if (init === 'false' && /scanFrame|showScanningAnimation/.test(encNameEarly) &&
        /= true/.test(refs)) return 'isScanDone';
    if (/^countA \/ countB$/.test(init)) return 'matchRatio';
    if (/^sides \. slice \( 0 , Math \. min/.test(init)) return 'recentSides';
    if (/^String \(/.test(init) && /getNextPeriodText/.test(encNameEarly)) return 'periodText';
    if (/^Math \. min \( 1\.5 , totalMatches \/ 2 \)$/.test(init)) return 'sampleFactor';
    if (/^String \( firstPeriod \)$/.test(init)) return 'firstPeriodText';
    if (/^String \( secondPeriod \)$/.test(init)) return 'secondPeriodText';
    if (/^Number \( firstPeriodText \)$/.test(init)) return 'firstPeriodNumber';
    if (/^Number \( secondPeriodText \)$/.test(init)) return 'secondPeriodNumber';
    if (/^confettiParticles \[ index \]$/.test(init)) return 'particle';
    if (/^proxyUrlBuilders \[/.test(init)) return 'proxyUrl';
    if (/response \. data/.test(init) && /Array \. isArray/.test(refs)) return 'historyList';
    if (!init && /predictBigSmall|getOppositeColor/.test(refs) && /pred :/.test(refs)) return 'predictedSide';
    if (/^state \. level \|\| 1$/.test(init)) return 'currentLevel';
    if (init === 'null' && /timeSlotText|fallbackDigitMap|showFallbackPrediction/.test(refs)) return 'lastFallbackSlot';
  }
  // variable initializer patterns
  const initRules = [
    [/firebaseio\.com/, 'databaseUrl'],
    [/^"https?:\/\//, 'serverUrl'],
    [/Object \. fromEntries/, 'imageByDigit'],
    [/getBoundingClientRect/, 'panelRect'],
    [/\. value \. trim/, 'enteredPassword'],
    [/await \(? ?fetch/, 'response'],
    [/\. currentTime/, 'startTime'],
    [/window \. AudioContext/, 'AudioContextClass'],
    [/await .*\. json \(\)/, 'passwordData'],
    [/JSON \. parse \( localStorage/, 'savedData'],
    [/Object \. assign/, 'state'],
    [/new AbortController/, 'abortController'],
    [/new [A-Za-z_$][\w$]* \( \)/, 'audioContext'],
    [/AudioContext/, 'audioContext'],
    [/createOscillator/, 'oscillator'],
    [/createGain/, 'gainNode'],
    [/setInterval/, 'intervalTimer'],
    [/setTimeout/, 'timerId'],
    [/requestAnimationFrame/, 'animationId'],
    [/Math \. floor \( Date \. now \(\) \/ 30000 \)/, 'currentTimeSlot'],
    [/performance \. now/, 'startTime'],
    [/parseInt \(.*slice \( - ?1 \)/, 'lastDigit'],
    [/String \(.*slice \( - ?12 \)/, 'timeSlotText'],
    [/\. slice \( - ?5 \)/, 'shortPeriod'],
    [/BigInt/, 'nextPeriod'],
    [/\. slice \(.*\. map \(/, 'recentSides'],
    [/\. filter \(.*=== "A" \) \. length \//, 'ratioA'],
    [/\. filter \(.*=== "A" \) \. length/, 'countA'],
    [/\. filter \(.*\) \. length/, 'matchCount'],
    [/\. slice \(/, 'recentItems'],
    [/Math \. random \(\) \* .*length.*\| 0|Math \. random.*\| 0/, 'randomIndex'],
  ];
  {
    const callMatch = initText.trim().match(/^(?:await \(? ?)?([A-Za-z_$][\w$]*) \(/);
    if (callMatch) {
      const callee = ctx.byName.get(callMatch[1]) || ctx.allBindings.find(x => x.newName === callMatch[1]);
      const calleeName = callee && (callee.newName || callee.name);
      if (calleeName) {
        if (/^verify/.test(calleeName)) return 'verificationResult';
        if (/^calculateEntropy/.test(calleeName)) return 'entropy';
        if (/^combineStrategyVotes/.test(calleeName)) return 'voteResult';
        if (/^makePrediction/.test(calleeName)) return 'prediction';
        if (/^loadSavedState/.test(calleeName)) return 'state';
        if (/^load/.test(calleeName)) return 'loadedData';
        if (/^get[A-Z]/.test(calleeName)) {
          const rest = calleeName.slice(3);
          return rest.charAt(0).toLowerCase() + rest.slice(1);
        }
      }
    }
  }
  for (const [re, name] of initRules) if (has(re)) return name;
  if (/^\[.*https?:.*\.png/.test(initText.replace(/\s+/g, ' ')) || strHas(/num\d\.png/)) return 'numberImages';
  if (/allorigins|corsproxy|codetabs/.test(allText)) return 'proxyUrlBuilders';
  if (strHas(/_state_|state.*v1/)) return 'stateStorageKey';
  if (strHas(/SCANNING NUMBERS/) && initText.includes('label')) return 'scanPhases';
  if (/^\{ 0 :/.test(initText.trim()) && strHas(/BIG|SMALL/)) return 'fallbackDigitMap';
  // enclosing function context (function names are renamed first)
  {
    let encFunc = b.paramOf ? b.paramOf.func : null;
    if (!encFunc) {
      let sc = b.scope;
      if (b.func && sc === b.func.scope) sc = sc.parent;
      while (sc && !ctx.funcByScope.has(sc)) sc = sc.parent;
      if (sc) encFunc = ctx.funcByScope.get(sc);
    }
    const encBinding = encFunc
      ? ctx.allBindings.find(x => x.func === encFunc && x !== b) : null;
    const encName = (encBinding && (encBinding.newName || encBinding.name)) || '';
    const paramIdx = b.paramOf ? b.paramOf.index : -1;
    const sameScopeOrder = () => ctx.allBindings
      .filter(x => x.scope === b.scope && x.inits.some(([a, e]) =>
        toks.slice(a, e).map(t => t.v).join(' ') === initText.trim()))
      .sort((x, y) => (x.declTokens[0] || 0) - (y.declTokens[0] || 0))
      .indexOf(b);
    if (paramIdx >= 0) {
      const paramRules = [
        [/getElementById/, ['elementId']],
        [/comparePeriods/, ['firstPeriod', 'secondPeriod']],
        [/getNextPeriodText/, ['periodId']],
        [/showNextPeriod/, ['periodId']],
        [/setStatusMessage/, ['message', 'isError']],
        [/showErrorMessage|logout/, ['message']],
        [/verifyPassword/, ['password']],
        [/launchConfetti/, ['particleCount']],
        [/predictBigSmall|makePrediction|resolvePendingPrediction|updatePrediction/, ['drawHistory', 'lossLevel', 'lastPrediction']],
        [/isPredictionCorrect/, ['drawResult', 'prediction']],
        [/getDrawNumber|getPeriodId|getBigSmallSide/, ['drawResult']],
        [/getOppositeColor/, ['color']],
        [/getStrategyWeight/, ['strategyName', 'baseWeight']],
        [/calculateEntropy/, ['sideHistory']],
        [/updateStrategyScores/, ['votes', 'actualSide']],
        [/fetchDrawHistory/, ['onHistoryLoaded']],
        [/showScanningAnimation|showPredictionResult/, ['prediction']],
        [/pickPredictionDigit/, ['prediction', 'nextPeriod']],
        [/combineStrategyVotes/, ['drawHistory', 'toSideLetter']],
        [/addVote/, ['strategyName', 'votedSide', 'weight']],
        [/^analyze/, ['historyNumbers']],
        [/getValidNumbers/, ['historyList', 'limit']],
        [/calculateBigSmallRatio/, ['historyList']],
        [/getType/, ['number']],
        [/markovVote/, ['patternSize', 'weight']],
      ];
      for (const [re, names] of paramRules) {
        if (re.test(encName) && names[paramIdx]) return names[paramIdx];
      }
      if (/combineStrategyVotes/.test(encName) && paramIdx === 1) return 'toSideLetter';
    }
    // call-result naming: const x = getDrawNumber(...) -> drawNumber
    {
      const callMatch = initText.trim().match(/^(?:await \(? ?)?([A-Za-z_$][\w$]*) \(/);
      if (callMatch) {
        const callee = ctx.byName.get(callMatch[1]) || ctx.allBindings.find(x => x.newName === callMatch[1]);
        const calleeName = callee && (callee.newName || callee.name);
        if (calleeName) {
          if (/^verify/.test(calleeName)) return 'verificationResult';
          if (/^calculateEntropy/.test(calleeName)) return 'entropy';
          if (/^combineStrategyVotes/.test(calleeName)) return 'voteResult';
          if (/^makePrediction/.test(calleeName)) return 'prediction';
          if (/^load/.test(calleeName)) return 'loadedData';
          if (/^get[A-Z]/.test(calleeName)) {
            const rest = calleeName.slice(3);
            return rest.charAt(0).toLowerCase() + rest.slice(1);
          }
        }
      }
      if (/JSON \. parse/.test(initText) && /restoreSavedLogin|Login/.test(encName)) return 'savedLogin';
      if (/sessionStorage \. getItem/.test(initText)) return 'savedLoginText';
      if (/await .*\. json \(\)/.test(initText)) return 'passwordData';
    }
    if (/^\[ "#[0-9A-Fa-f]{6}"/.test(initText.trim())) return 'confettiColors';
    if (strHas(/rec-fast|rec-mid|rec-slow/)) return 'recStrategies';
    if (strHas(/streak-8/) && initText.trim().startsWith('[')) return 'strongStrategies';
    if (/\. slice \(.*\. map \(/.test(initText) && strHas(/BIG|SMALL/)) return 'recentSides';
    if (/\. map \(/.test(initText) && /combineStrategyVotes/.test(encName)) return 'sides';
    if (/\. filter \(.*=== "A"\) \. length \//.test(initText)) return 'ratioA';
    if (/^1 - [A-Za-z_$]/.test(initText.trim()) && /Entropy|combine/.test(encName)) return 'ratioB';
    if (/win \+ 2/.test(initText)) return 'winRate';
    if (/Math \. max \( 0\.35/.test(initText)) return 'weightMultiplier';
    if (/performance \. now/.test(initText)) return 'scanStartTime';
    if (initText.trim() === '5000' && /Scan/.test(encName)) return 'scanDuration';
    if (/setInterval/.test(initText) && /1000/.test(initText)) return 'periodCheckTimer';
    if (/setInterval/.test(initText) && /4500/.test(initText)) return 'historyRefreshTimer';
    if (/setInterval/.test(initText) && /Scan/.test(encName)) return 'scanTimer';
    // score / count pairs by declaration order in the same scope
    if (initText.trim() === '0' && /\+=|\+\+/.test(b.refs.map(r =>
        toks.slice(r, r + 3).map(t => t.v).join(' ')).join(' '))) {
      if (/predictBigSmall/.test(encName)) return sameScopeOrder() === 0 ? 'bigScore' : 'smallScore';
      if (/combineStrategyVotes/.test(encName) && b.scope.kind === 'function') {
        return sameScopeOrder() === 0 ? 'scoreA' : 'scoreB';
      }
      if (sameScopeOrder() >= 2) return 'totalWeight';
      return sameScopeOrder() === 0 ? 'countA' : 'countB';
    }
    if (initText.trim() === '[ ]' && /combineStrategyVotes/.test(encName)) return 'reasons';
    if (initText.trim() === '{ }' && /combineStrategyVotes/.test(encName)) return 'votes';
    if (/initPanelDrag/.test(encName)) {
      if (initText.trim() === 'false') return 'isDragging';
      if (initText.trim() === 'null') return 'activePointerId';
      if (initText.trim() === '0') return ['startX','startY','startLeft','startTop'][sameScopeOrder()] || 'dragValue';
    }
    if (b.func && /initPanelDrag/.test(encName)) return 'endDrag';
    if (b.func && /combineStrategyVotes/.test(encName)) {
      return /push/.test(bodyText) && /votes|voteByStrategy|\[.*\] =/.test(bodyText) ? 'addVote' : 'markovVote';
    }
    if (b.func && /fetchDrawHistory/.test(encName)) return 'tryNextProxy';
    if (b.func && /showScanningAnimation/.test(encName)) return 'scanFrame';
    if (/showNextPeriod/.test(encName) && /^String \(/.test(initText.trim())) return 'periodText';
    if (/predictBigSmall/.test(encName) && /^10 -/.test(initText.trim())) return 'weight';
    if (/isPredictionCorrect/.test(encName) && strHas(/BIG|SMALL/)) return 'actualSide';
    if (/getStrategyWeight/.test(encName) && /strategyScores \[/.test(initText)) return 'scoreRecord';
    if (/getStrategyWeight/.test(encName) && initText.trim() === '1') return 'zScore';
    if (/getStrategyWeight/.test(encName) && /\. total$/.test(initText.trim())) return 'totalCount';
    if (/calculateEntropy/.test(encName) && initText.trim() === '0') return 'entropy';
    if (/combineStrategyVotes/.test(encName)) {
      if (/\[ 0 \]$/.test(initText.trim()) && b.scope.kind === 'function') return 'latestSide';
      if (/=== "A" \? "B" : "A"/.test(initText) && b.scope.kind === 'function') return 'oppositeSide';
      if (initText.trim() === '1' && b.scope.kind === 'function') return 'streakLength';
      if (initText.trim() === '1.28') return 'zScore';
      if (/Math \. sqrt/.test(initText)) return 'marginOfError';
      if (/\. slice \( 0 , Math \. min \( 25/.test(initText)) return 'recentSides';
    }
    if (/\. slice \(.*\. join \(/.test(initText)) return 'patternText';
    if (/^countA \/ countB$/.test(initText.trim())) return 'matchRatio';
    if (/\. reduce \(.*\) \/ .*\. length/.test(initText)) return 'averageRunLength';
    if (/Math \. max \( \.\.\./.test(initText)) return 'maxRunLength';
    if (/Math \. abs \(/.test(initText) && /score/i.test(initText)) return 'scoreDiff';
    if (/\? "A" : "B"/.test(initText)) return 'pickedSide';
    if (/Math \. max \( score/.test(initText)) return 'topScore';
    if (/Object \. keys \(.*\) \. length/.test(initText)) return 'voteCount';
    if (/Object \. values \(.*\) \. filter/.test(initText)) return 'agreeingVotes';
    if (/Math \. exp/.test(initText)) return 'sigmoidScore';
    if (/log2/.test(initText) && /combine/.test(encName)) return 'divergence';
    if (/^\[ \]$/.test(initText.trim()) && /push/.test(refTextEarly)) return 'runLengths';
    if (/new Array \( \d+ \) (?:\[ "fill" \]|\. fill) \( 0 \)/.test(initText)) return 'counts';
    if (/new Array \( \d+ \) (?:\[ "fill" \]|\. fill) \( 0\./.test(initText)) return 'scores';
    if (initText.trim() === '{ }' && /bigScore|smallScore/.test(refTextEarly)) return 'result';
    if (/countA \+ countB|\+ .* \|\| 1/.test(initText) && /total|bigScore/.test(refTextEarly)) return 'totalCount';
  }
  // usage-based
  const refText = b.refs.map(r => textOf(Math.max(0, r - 6), Math.min(toks.length, r + 40))).join(' ; ');
  if (/\. push \( \{/.test(refText) && /vy|color/.test(refText)) return 'confettiParticles';
  if (/clearTimeout/.test(refText)) return 'errorMessageTimer';
  if (/clearInterval/.test(refText)) return 'scanTimer';
  if (/cancelAnimationFrame|requestAnimationFrame/.test(refText)) return 'animationId';
  if (/\. push \(/.test(refText) && initText.trim() === '[ ]') return 'items';
  if (initText.trim() === '{ }' && /votes/.test(refText)) return 'voteByStrategy';
  if (initText.trim() === '[ ]') return 'items';
  if (initText.trim() === '{ }') return 'data';
  if (initText.trim() === 'false' && /is-scanning|SIGNAL LOCKED/.test(refText)) return 'isScanning';
  if (initText.trim() === 'false' && /fetchDrawHistory|proxyUrlBuilders/.test(refText)) return 'isFetchingHistory';
  if (initText.trim() === 'false' && /startAutoRefresh|setInterval/.test(refText)) return 'isAutoRefreshStarted';
  if (initText.trim() === 'null' && /setInterval/.test(refText)) {
    return /1000/.test(refText) ? 'periodCheckTimer' : 'historyRefreshTimer';
  }
  if (initText.trim() === 'null' && /lastSeen|pending/.test(refText)) return 'lastSeenPeriod';
  if (initText.trim() === 'false' && /SIGNAL LOCKED|is-scanning/.test(refText)) return 'isScanRunning';
  if (/is-scanning/.test(refText) || /isScanning/.test(refText)) return 'isScanning';
  if (/pointerdown|pointerup|isDragging/.test(refText) && /true|false/.test(initText + refText)) return 'isDragging';
  if (/LOGIN|LOGOUT|auth-locked/.test(refText) && /false|true/.test(initText)) return 'isLoggedIn';
  if (/skip/.test(refText) && /false/.test(initText)) return 'shouldSkip';
  if (/clientX/.test(refText) && b.kinds.includes('param') === false && /-/.test(initText)) return 'dragDeltaX';
  if (/clientY/.test(refText) && /-/.test(initText)) return 'dragDeltaY';
  if (/offsetWidth/.test(initText)) return 'maxLeft';
  if (/offsetHeight/.test(initText)) return 'maxTop';
  if (/\. clientX/.test(initText)) return 'startX';
  if (/\. clientY/.test(initText)) return 'startY';
  if (/\. left/.test(initText)) return 'startLeft';
  if (/\. top/.test(initText)) return 'startTop';
  if (/\. length/.test(initText) && /- 1/.test(initText)) return 'lastIndex';
  if (/^\d+$/.test(initText.trim()) && /\+\+|--/.test(refText)) return 'count';
  if (/^0$/.test(initText.trim())) return 'count';
  if (/^- ?1$/.test(initText.trim())) return 'lastSlot';
  if (initText.trim() === 'null') return 'savedValue';
  if (initText.trim() === 'false' || initText.trim() === 'true') return 'isActive';
  if (/^"/.test(initText.trim())) return 'text';
  if (/^\[/.test(initText.trim())) return 'items';
  if (/^\{/.test(initText.trim())) return 'data';
  if (b.kinds.includes('param')) return 'value';
  return null;
}
function renameBindings(toks) {
  if (toks.some(t => t.t === 'name' && (t.v === 'eval' || t.v === 'with') &&
      !(toks[toks.indexOf(t) - 1] && toks[toks.indexOf(t) - 1].v === '.'))) {
    // eval/with make renaming unsafe; leave names alone
    // (checked properly below per token)
  }
  const hasEvalWith = toks.some((t, i) => t.t === 'name' && ['eval','with'].includes(t.v) &&
    !(toks[i - 1] && toks[i - 1].v === '.'));
  if (hasEvalWith) return { toks, renamed: 0, examples: [] };
  const { allBindings, funcs, funcByScope } = analyzeScopes(toks);
  const byName = new Map();
  for (const b of allBindings) if (!byName.has(b.name)) byName.set(b.name, b);
  // DOM helper functions: return document.getElementById(param)
  const domHelpers = new Set();
  for (const b of allBindings) {
    if (b.func) {
      const body = toks.slice(b.func.bodyOpen, b.func.bodyClose + 1).map(t => t.v).join(' ');
      if (/return document \. getElementById \(/.test(body)) domHelpers.add(b.name);
    }
    for (const [a, e] of b.inits) {
      const init = toks.slice(a, e).map(t => t.v).join(' ');
      if (/function.*return document \. getElementById \(/.test(init)) domHelpers.add(b.name);
    }
  }
  const ctx = { domHelpers, byName, allBindings, funcByScope,
    renamedByIdx: new Map(), assigned: [] };
  const candidates = allBindings.filter(b => isUglyName(b.name) && !GLOBALS.has(b.name));
  // outer scopes first, then declaration order
  candidates.sort((a, b) =>
    ((a.scope.end - a.scope.start) - (b.scope.end - b.scope.start)) * -1 ||
    (a.declTokens[0] || 0) - (b.declTokens[0] || 0));
  const namePositions = new Map();
  toks.forEach((t, i) => {
    if (t.t !== 'name') return;
    const prev = toks[i - 1], next = toks[i + 1];
    if (prev && (prev.v === '.' || prev.v === '?.')) return;
    if (next && next.v === ':' && prev && (prev.v === '{' || prev.v === ',')) return;
    if (!namePositions.has(t.v)) namePositions.set(t.v, []);
    namePositions.get(t.v).push(i);
  });
  const usedInRange = (name, start, end, self) => {
    const positions = namePositions.get(name);
    if (!positions) return false;
    const own = self ? new Set([...self.declTokens, ...self.refs]) : null;
    return positions.some(i => i >= start && i <= end && !(own && own.has(i)));
  };
  const assigned = ctx.assigned; // {name,start,end}
  let helperSeq = 0;
  const examples = [];
  for (const b of candidates) {
    let base = inferName(b, toks, ctx);
    if (['i','j','k','x','y'].includes(b.name) &&
        (!base || ['value','count','items','data','text'].includes(base))) continue;
    if (!base) {
      base = b.kinds.includes('function') || b.func ? 'helper' + (++helperSeq) : 'value';
    }
    base = camelWords(base) || base;
    if (!/^[A-Za-z_$][\w$]*$/.test(base) || RESERVED.has(base) || GLOBALS.has(base)) continue;
    if (base === b.name) continue;
    let name = base, suffix = 1;
    const suffixWords = ['value','helper','temp'].includes(base) ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('') : ['2','3','4','5','6','7'];
    while (true) {
      const clashAssigned = assigned.some(a => a.name === name &&
        a.start <= b.scope.end && b.scope.start <= a.end);
      const clashExisting = usedInRange(name, b.scope.start, b.scope.end, b);
      if (!clashAssigned && !clashExisting) break;
      suffix++;
      name = base + (suffix <= suffixWords.length + 1 ? suffixWords[suffix - 2] : String(suffix));
      if (suffix > 30) { name = null; break; }
    }
    if (!name) continue;
    b.newName = name;
    assigned.push({ name, start: b.scope.start, end: b.scope.end });
    for (const idx of [...b.declTokens, ...b.refs]) ctx.renamedByIdx.set(idx, name);
    if (examples.length < 24) examples.push(b.name + ' -> ' + name);
  }
  const renamed = candidates.filter(b => b.newName);
  if (!renamed.length) return { toks, renamed: 0, examples };
  const replace = new Map(); // idx -> [toks]
  for (const b of renamed) {
    for (const idx of b.declTokens) {
      if (b.shorthandDecl && toks[idx].v === b.name) {
        replace.set(idx, [{ t: 'name', v: b.name }, { t: 'op', v: ':' }, { t: 'name', v: b.newName }]);
      } else replace.set(idx, [{ t: 'name', v: b.newName }]);
    }
    for (const idx of b.refs) replace.set(idx, [{ t: 'name', v: b.newName }]);
    for (const idx of b.shorthandRefs) {
      replace.set(idx, [{ t: 'name', v: b.name }, { t: 'op', v: ':' }, { t: 'name', v: b.newName }]);
    }
  }
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (replace.has(i)) out.push(...replace.get(i));
    else out.push(toks[i]);
  }
  return { toks: out, renamed: renamed.length, examples, funcs };
}
function addSectionComments(toks) {
  const { allBindings } = analyzeScopes(toks);
  const categories = [
    [/getElementById|showPanel|hidePanel/, 'Panel / element'],
    [/Drag|keepPanel|resizeCanvas/, 'Panel drag / size'],
    [/Sound|Beep/, 'Sound'],
    [/Password|Login|logout|Locked|StatusMessage|ErrorMessage/, 'Login / password'],
    [/Confetti/, 'Confetti animation'],
    [/Period|Accuracy/, 'Period / accuracy display'],
    [/predict|Prediction|Strategy|Entropy|Vote|OppositeColor|DrawNumber|BigSmall/i, 'Prediction hisab (calculation)'],
    [/History|fetch/i, 'Server theke history ana'],
    [/State|save|load/i, 'State save / load'],
    [/Scan|Result|reset/i, 'Scanning / result dekhano'],
  ];
  const fnDecls = allBindings
    .filter(b => b.func && b.func.isDecl && b.declTokens.length)
    .map(b => ({ name: b.name, funcStart: b.func.start }))
    .sort((a, b) => a.funcStart - b.funcStart);
  const inserts = new Map(); // token idx -> comment text
  const seenCats = new Set();
  for (const f of fnDecls) {
    const cat = categories.find(([re]) => re.test(f.name));
    if (!cat || seenCats.has(cat[1])) continue;
    seenCats.add(cat[1]);
    // async function: comment before async
    let at = f.funcStart;
    if (toks[at - 1] && toks[at - 1].v === 'async') at--;
    inserts.set(at, '// --- ' + cat[1] + ' ---');
  }
  if (!inserts.size) return toks;
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (inserts.has(i)) out.push({ t: 'comment', v: inserts.get(i) });
    out.push(toks[i]);
  }
  return out;
}
function humanizeJs(toks) {
  toks = humanizeStatements(toks);
  toks = simplifyToks(foldStrings(toks));
  toks = removeDeadBranches(toks);
  toks = humanizeStatements(toks);
  const renamed = renameBindings(toks);
  toks = renamed.toks;
  toks = humanizeStatements(toks);
  toks = addSectionComments(toks);
  return { toks, renamed: renamed.renamed, examples: renamed.examples };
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
  const lines = []; let cur = ''; let indent = 0; let contIndent = 0;
  const parenStack = []; // true if for-header
  const flush = () => {
    if (cur.trim()) lines.push('  '.repeat(Math.max(0, indent + contIndent)) + cur.trim());
    cur = ''; contIndent = 0;
  };
  const blankLine = () => {
    if (lines.length && lines[lines.length - 1] !== '' &&
        !lines[lines.length - 1].trim().endsWith('{')) lines.push('');
  };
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
      if (prev.t === 'name' && ['if','for','while','switch','catch','with','function','return','typeof','case','new','await','yield'].includes(p)) {
        return !(toks[idx - 2] && toks[idx - 2].v === '.');
      }
      return BINOPS.has(p) || p === '?' || p === ':';
    }
    if (t === '[') return BINOPS.has(p) || p === '?' || p === ':' ||
      (prev.t === 'name' && ['return','of','in','case','typeof','new'].includes(p));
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
    if (t.t === 'comment') { flush(); blankLine(); lines.push('  '.repeat(indent) + t.v); continue; }
    if (t.v === '(') {
      parenStack.push(!!(prev && prev.v === 'for'));
    }
    if (t.v === '{') {
      const kind = braceKind.get(i);
      const empty = next && next.v === '}';
      if (cur && needSpace(prev, t, i)) cur += ' ';
      cur += '{';
      let shortObj = false;
      if (kind === 'object' && !empty) {
        const closeIdx = match.get(i);
        if (closeIdx !== undefined) {
          const inner = toks.slice(i, closeIdx + 1);
          const textLen = inner.reduce((n, x) => n + x.v.length + 1, 0);
          shortObj = textLen <= 64 && !inner.some(x => ['function','=>','{'].includes(x.v) && x !== toks[i]);
        }
      }
      if (!empty && !shortObj) { flush(); indent++; }
      else if (shortObj) cur += ' ';
      continue;
    }
    if (t.v === '}') {
      const empty = prev && prev.v === '{';
      const openIdx = match.get(i);
      let shortObj = false;
      if (braceKind.get(i) === 'object' && openIdx !== undefined && !empty) {
        const inner = toks.slice(openIdx, i + 1);
        const textLen = inner.reduce((n, x) => n + x.v.length + 1, 0);
        shortObj = textLen <= 64 && !inner.some(x => ['function','=>'].includes(x.v)) &&
          inner.filter(x => x.v === '{').length <= 1;
      }
      if (!empty && !shortObj) { flush(); indent = Math.max(0, indent - 1); }
      if (shortObj && cur && !cur.endsWith(' ')) cur += ' ';
      cur += '}';
      if (next && (['else','catch','finally','while'].includes(next.v) ||
          [';', ',', ')', ']', '.', '?.', '(', '['].includes(next.v) || BINOPS.has(next.v))) {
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
      let shortLiteral = false;
      if (depthObj) {
        let d = 0, openIdx = -1;
        for (let s3 = i - 1; s3 >= 0; s3--) {
          const v = toks[s3].v;
          if ([')',']','}'].includes(v)) d++;
          else if (['(','[','{'].includes(v)) { if (d === 0) { openIdx = s3; break; } d--; }
        }
        if (openIdx >= 0) {
          const closeIdx = match.get(openIdx);
          if (closeIdx !== undefined) {
            const inner = toks.slice(openIdx, closeIdx + 1);
            const textLen = inner.reduce((n, x) => n + x.v.length + 1, 0);
            shortLiteral = textLen <= 64 &&
              !inner.some(x => ['function','=>'].includes(x.v)) &&
              inner.filter(x => x.v === '{' || x.v === '[').length <= 1;
          }
        }
      }
      if (declComma || (depthObj && !shortLiteral && !parenStack[parenStack.length - 1])) flush(); else cur += ' ';
      continue;
    }
    if ((t.v === 'case' || t.v === 'default') && prev && (prev.v === '{' || prev.v === ';' || prev.v === ':')) {
      flush(); indent = Math.max(0, indent - 1);
      cur = t.v; indent++;
      continue;
    }
    if ((t.v === 'function' || (t.v === 'async' && next && next.v === 'function')) &&
        prev && [';','}'].includes(prev.v) && !cur) blankLine();
    if (t.v === '.' && next && ['then','catch','finally'].includes(next.v) &&
        prev && prev.v === '}' && cur.length > 2) {
      flush(); contIndent = 1;
    }
    if ((['&&','||','?','??'].includes(t.v) && cur.length > 84) ||
        (t.v === '+' && cur.length > 96 && next && next.t === 'str')) {
      flush(); contIndent = 1;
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
  for (let iter = 0; iter < 14; iter++) {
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
  let renamed = 0, examples = [];
  try {
    const human = humanizeJs(toks);
    const prettyHuman = beautifyJsToks(human.toks);
    new vm.Script(prettyHuman); // syntax guard
    toks = human.toks; renamed = human.renamed; examples = human.examples;
  } catch (e) {
    if (process.env.ENG_DEBUG) console.error('humanize fail', e.message);
  }
  const pretty = beautifyJsToks(toks);
  new vm.Script(pretty); // syntax guard, throws -> caller keeps original
  return { code: pretty, replaced: totalReplaced, renamed, examples };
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
  let totalReplaced = 0, totalRenamed = 0; const renameExamples = [];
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
      totalReplaced += res.replaced; totalRenamed += res.renamed || 0;
      for (const ex of res.examples || []) if (renameExamples.length < 24) renameExamples.push(ex);
      const pretty = res.code.trimEnd().split('\n').map(l => l ? '    ' + l : l).join('\n');
      return '<script' + attrs + '>\n' + pretty + '\n  </script>';
    } catch (e) { if (process.env.ENG_DEBUG) console.error('clean fail', e.message); return m; }
  });
  // reindent HTML lines outside script/style blocks
  const voidTags = new Set(['meta','link','img','br','hr','input','source','area','base','col','embed','track','wbr']);
  const lines = out.split('\n'); const result = [];
  let depth = 0, inRaw = null;
  const lastUnclosedRaw = (text) => {
    let found = null;
    for (const m of text.matchAll(/<(script|style)\b[^>]*>/gi)) {
      const after = text.slice(m.index + m[0].length);
      if (!new RegExp('</' + m[1] + '\\s*>', 'i').test(after)) {
        found = m[1].toLowerCase();
      }
    }
    return found;
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { if (inRaw) result.push(''); continue; }
    if (inRaw) {
      result.push(rawLine);
      const closeRe = new RegExp('</' + inRaw + '\\s*>', 'i');
      const closeMatch = line.match(closeRe);
      if (closeMatch) {
        const rest = line.slice(closeMatch.index + closeMatch[0].length);
        inRaw = lastUnclosedRaw(rest);
        if (!inRaw) depth = Math.max(0, depth - 1);
      }
      continue;
    }
    const closeFirst = /^<\//.test(line);
    if (closeFirst) depth = Math.max(0, depth - 1);
    result.push('  '.repeat(depth) + line);
    const rawOpen = lastUnclosedRaw(line);
    if (rawOpen) { inRaw = rawOpen; depth++; continue; }
    const opens = [...line.matchAll(/<([a-zA-Z][\w-]*)\b[^>]*?(\/?)>/g)]
      .filter(m => !voidTags.has(m[1].toLowerCase()) && m[2] !== '/').length;
    const closes = [...line.matchAll(/<\/([a-zA-Z][\w-]*)\s*>/g)].length;
    depth = Math.max(0, depth + opens - closes + (closeFirst ? 1 : 0));
  }
  return { page: result.join('\n') + '\n', replaced: totalReplaced, renamed: totalRenamed, examples: renameExamples };
}

try {
  const page = fs.readFileSync(inPath, 'utf8');
  const { page: cleaned, replaced, renamed, examples } = cleanPage(page);
  if (cleaned && cleaned.length > 1000) {
    fs.writeFileSync(outPath, cleaned, 'utf8');
    console.log(JSON.stringify({ ok: true, replaced, renamed, examples, bytes: Buffer.byteLength(cleaned), lines: cleaned.split('\n').length }));
  } else {
    console.log(JSON.stringify({ ok: false, reason: 'too small' }));
  }
} catch (e) {
  console.log(JSON.stringify({ ok: false, reason: String(e && e.message || e).slice(0, 200) }));
}
