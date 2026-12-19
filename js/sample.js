// 見本の文（Unity の TextSample と Text.cs の Fill に合わせる）。
import { argKinds } from './model.js';

const PEOPLE = [
  { given: 'ネリス', full: 'ネリス・オーデン', name: 'ネリス', age: 34, seen: 'W' },
  { given: 'アルド', full: 'アルド・ベルン', name: 'アルド', age: 19, seen: 'M' },
  { me: true, given: 'エマリ', full: 'エマリ・ハロウ', name: 'エマリ', age: 27, seen: 'W' },
];
const NUMS = [0, 1, 12345];
const STRS = ['剣', '古びた長剣と傷だらけの丸盾と、それから'];
const TOWNS = ['エスタ', '北の果ての港町ヴァルデンブルク'];

const isParticle = m => m.length >= 1 && m.length <= 2 && [...m].every(c => c >= 'ぁ' && c <= 'ゖ');
const isSubject = m => m.length === 1 && 'はがも'.includes(m);

/** 差し込みを埋める。値の人は { given, full, name, age, seen, me }。 */
export function fill(text, values, ctx) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{' && text[i + 1] === '{') { out += '{'; i++; continue; }
    if (c === '}' && text[i + 1] === '}') { out += '}'; i++; continue; }
    if (c !== '{') { out += c; continue; }
    const end = text.indexOf('}', i + 1);
    if (end < 0) { out += text.slice(i); break; }
    out += hole(text.slice(i + 1, end), values, ctx);
    i = end;
  }
  return out;
}

function hole(h, values, ctx) {
  if (h.startsWith('>')) {
    const t = ctx.lookup(h.slice(1));
    if (t == null || (ctx.depth ?? 0) > 8) return `{?${h}}`;
    return fill(t, values, { ...ctx, depth: (ctx.depth ?? 0) + 1 });
  }
  const colon = h.indexOf(':');
  const name = colon < 0 ? h : h.slice(0, colon);
  const mod = colon < 0 ? null : h.slice(colon + 1);
  if (!(name in values)) return `{?${h}}`;
  const v = values[name];
  const person = v && typeof v === 'object' ? v : null;
  if (mod === null) return person ? (person.me ? ctx.me : person.given) : String(v);
  if (isParticle(mod)) {
    if (person?.me) return isSubject(mod) ? '' : ctx.me + mod;
    return (person ? person.given : String(v)) + mod;
  }
  if (mod.includes('|')) {
    const alt = mod.split('|');
    const g = person?.seen ?? 'X';
    return g === 'M' ? alt[0] : g === 'W' ? (alt[1] ?? alt[0]) : (alt[2] ?? alt[alt.length - 1]);
  }
  if (!person) return `{?${h}}`;
  switch (mod) {
    case 'given': return person.given;
    case 'full': return person.full;
    case 'name': return person.name;
    case 'age': return String(person.age);
    case 'name_age': return `${person.given}（${person.age}歳）`;
  }
  return `{?${h}}`;
}

/**
 * 行の見本の文を並べる（重なりは一つに）。主人公が入りうる行は、主人公の形も出す。
 * ctx：{ lookup(id) → text|null, me: 「自分」の語, pcText: id.pc の行の文（あれば） }
 */
export function samples(text, args, ctx) {
  const kinds = argKinds(args);
  const names = Object.keys(kinds);
  const missing = [];
  // 名前ごとの見本の値（samples.tsv。なければ種類だけの見本）
  const pools = {};
  for (const k of names) {
    const src = ctx.sampleFor ? ctx.sampleFor(k) : null;
    if (src === 'person' || kinds[k] === 'person') pools[k] = null;
    else if (src && src.length) pools[k] = src;
    else { missing.push(k); pools[k] = kinds[k] === 'num' || kinds[k] === 'int' ? NUMS : kinds[k] === 'town' ? TOWNS : STRS; }
  }
  const personNames = names.filter(k => pools[k] === null);
  const people = personNames.length ? PEOPLE : PEOPLE.slice(0, 2);
  const n = names.length === 0 ? 1 : Math.max(3, ...names.map(k => pools[k] === null ? people.length : Math.min(pools[k].length, 3)));
  const seen = new Set();
  const out = [];
  for (let i = 0; i < n; i++) {
    const vals = {};
    for (const k of names) vals[k] = pools[k] === null ? people[(i + personNames.indexOf(k)) % people.length] : pools[k][i % Math.min(pools[k].length, 3)];
    const me = Object.values(vals).some(v => v && v.me);
    const s = fill(me && ctx.pcText != null ? ctx.pcText : text, vals, ctx);
    if (!seen.has(s)) { seen.add(s); out.push({ text: s, me }); }
  }
  out.missing = missing;
  return out;
}

/** samples.tsv の出どころ：(名前, 文の id) → 「表:T.列」などの文字列。「id|名前」（id の最後が * なら頭）が、名前だけの行より先。 */
export function sourceOf(model) {
  const tb = [...model.tables.values()].find(x => x.path.endsWith('data/editor/samples.tsv'));
  const byName = new Map(), exact = new Map(), heads = [];
  if (tb) for (const l of tb.t.lines) {
    if (l.kind !== 'row') continue;
    const k = (l.cells[0] ?? '').trim(), src = (l.cells[1] ?? '').trim();
    const bar = k.indexOf('|');
    if (bar < 0) { byName.set(k, src); continue; }
    const id = k.slice(0, bar), name = k.slice(bar + 1);
    if (id.endsWith('*')) heads.push({ head: id.slice(0, -1), name, src }); else exact.set(id + '|' + name, src);
  }
  heads.sort((a, b) => b.head.length - a.head.length);
  return (name, id = '') => exact.get(id + '|' + name) ?? heads.find(h => h.name === name && id.startsWith(h.head))?.src ?? byName.get(name) ?? null;
}

/** 出どころ「表:T.列」の中身の行：[{ path, key, text, label }]（文の表へ移した列は、その文の行）。 */
export function sourceRows(model, src) {
  if (!src?.startsWith('表:')) return [];
  const [t, c] = src.slice(2).split('.');
  const target = model.tableByName(t);
  if (!target) return [];
  const ci = target.t.header.indexOf(c);
  const moved = ci < 0 && model.textcols?.get(t)?.find(d => d.col === c);
  const out = [];
  for (const l of target.t.lines) {
    if (l.kind !== 'row') continue;
    if (ci >= 0) { out.push({ path: target.path, key: l.key, text: (l.cells[ci] ?? '').trim(), label: l.key }); continue; }
    if (!moved) continue;
    const id = model.textId(target, l, moved.field);
    const hit = id && model.tx.get(id)?.[0];
    if (hit) out.push({ path: hit.path, key: hit.key, text: model.txText(id) ?? '', label: id });
    else out.push({ path: target.path, key: l.key, text: '', label: id ?? l.key });
  }
  return out;
}

/** samples.tsv から、(名前, 文の id) → 見本の値（'person' なら人）を引く関数を作る。 */
export function sampleSource(model) {
  const srcOf = sourceOf(model);
  const cache = new Map();
  return (name, id = '') => {
    const src = srcOf(name, id);
    if (cache.has(src)) return cache.get(src);
    let v = null;
    if (src === '人') v = 'person';
    else if (src?.startsWith('一覧:')) v = src.slice(3).split('|').filter(Boolean);
    else if (src?.startsWith('表:')) {
      const all = [...new Set(sourceRows(model, src).map(r => r.text).filter(Boolean))];
      if (all.length) {
        const longest = all.reduce((a, b) => (b.length > a.length ? b : a));
        const shortest = all.reduce((a, b) => (b.length < a.length ? b : a));
        v = [...new Set([all[0], longest, shortest, ...all])];
      }
    }
    cache.set(src, v);
    return v;
  };
}

/** 差し込みの名前 → それを使う文の行 [{ path, key, id }]（文の表ときっかけの表の text・desc。2026-12-19 esan：差し込みから同じ差し込みの文へ飛ぶ）。 */
export function holeUsers(model) {
  const map = new Map();
  for (const tb of model.tables.values()) {
    if (tb.kind !== 'tx' && tb.kind !== 'triggers') continue;
    const cols = ['text', 'desc'].map(c => tb.t.header.indexOf(c)).filter(i => i >= 0);
    for (const l of tb.t.lines) {
      if (l.kind !== 'row') continue;
      const names = new Set();
      for (const ci of cols) for (const m of (l.cells[ci] ?? '').matchAll(/\{([A-Za-z_0-9]+)(?::[^{}]*)?\}/g)) names.add(m[1]);
      for (const n of names) {
        if (!map.has(n)) map.set(n, []);
        map.get(n).push({ path: tb.path, key: l.key, id: (l.cells[0] ?? '').trim() });
      }
    }
  }
  return map;
}

/** samples.tsv の出どころ「表:T.列」から：表の名前 → [{ col, name, only }]（only は「文の id|名前」の id。* で終われば頭）。表の行から、その値を差し込む文へ飛ぶため。 */
export function holeSources(model) {
  const tb = [...model.tables.values()].find(x => x.path.endsWith('data/editor/samples.tsv'));
  const map = new Map();
  if (tb) for (const l of tb.t.lines) {
    if (l.kind !== 'row') continue;
    const k = (l.cells[0] ?? '').trim(), src = (l.cells[1] ?? '').trim();
    if (!src.startsWith('表:')) continue;
    const [t, col] = src.slice(2).split('.');
    const bar = k.indexOf('|');
    const name = bar < 0 ? k : k.slice(bar + 1), only = bar < 0 ? '' : k.slice(0, bar);
    if (!map.has(t)) map.set(t, []);
    map.get(t).push({ col, name, only });
  }
  return map;
}

/** その差し込みを使う文のうち、only（「文の id」・「頭*」）に合うもの。 */
export function usersFor(users, name, only = '') {
  const list = users.get(name) ?? [];
  if (!only) return list;
  return only.endsWith('*') ? list.filter(u => u.id.startsWith(only.slice(0, -1))) : list.filter(u => u.id === only);
}
