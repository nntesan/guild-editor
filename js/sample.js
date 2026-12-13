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
  const people = names.some(n => kinds[n] === 'person') ? PEOPLE : PEOPLE.slice(0, 2);
  const n = names.length === 0 ? 1 : Math.max(...names.map(k => kinds[k] === 'person' ? people.length : kinds[k] === 'num' ? NUMS.length : kinds[k] === 'town' ? TOWNS.length : STRS.length));
  const seen = new Set();
  const out = [];
  for (let i = 0; i < n; i++) {
    const vals = {};
    for (const k of names) vals[k] = kinds[k] === 'person' ? people[i % people.length] : kinds[k] === 'num' ? NUMS[i % NUMS.length] : kinds[k] === 'town' ? TOWNS[i % TOWNS.length] : STRS[i % STRS.length];
    const me = Object.values(vals).some(v => v && v.me);
    const s = fill(me && ctx.pcText != null ? ctx.pcText : text, vals, ctx);
    if (!seen.has(s)) { seen.add(s); out.push({ text: s, me }); }
  }
  return out;
}
