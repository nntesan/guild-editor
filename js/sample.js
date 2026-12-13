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

/** samples.tsv から、名前 → 見本の値（'person' なら人）を引く関数を作る。 */
export function sampleSource(model) {
  const tb = [...model.tables.values()].find(x => x.path.endsWith('data/editor/samples.tsv'));
  const spec = new Map();
  if (tb) for (const l of tb.t.lines) if (l.kind === 'row') spec.set((l.cells[0] ?? '').trim(), (l.cells[1] ?? '').trim());
  const cache = new Map();
  return name => {
    if (cache.has(name)) return cache.get(name);
    const src = spec.get(name);
    let v = null;
    if (src === '人') v = 'person';
    else if (src?.startsWith('一覧:')) v = src.slice(3).split('|').filter(Boolean);
    else if (src?.startsWith('表:')) {
      const [t, c] = src.slice(2).split('.');
      const target = model.tableByName(t);
      const ci = target ? target.t.header.indexOf(c) : -1;
      // 文面4 で名前・説明を文の表へ移した表は、そちらから（「名前」→ name、「説明」→ desc）
      const moved = target && ci < 0 && model.textcols?.get(t)?.find(d => d.col === c);
      if (ci >= 0 || moved) {
        const rs = target.t.lines.filter(l => l.kind === 'row');
        const all = [...new Set(rs.map(l => ci >= 0 ? (l.cells[ci] ?? '').trim() : model.rowText(target, l, moved.field)).filter(Boolean))];
        if (all.length) {
          const longest = all.reduce((a, b) => (b.length > a.length ? b : a));
          const shortest = all.reduce((a, b) => (b.length < a.length ? b : a));
          v = [...new Set([all[0], longest, shortest, ...all])];
        }
      }
    }
    cache.set(name, v);
    return v;
  };
}
