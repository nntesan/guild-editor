// 年表に出す中身：列、人（年ごとの年齢と立場）、貴族の表から作る読むだけの出来事。
import { parseTsv, rows, cellsByName } from '../tsv.js';
import { lensesOf, num, people, VIEW } from './event.js';
import { DIR } from './work.js';
import { parseRoles } from './people.js';

export const NOBLE = '王家と貴族';
const SEASON = { 春: 3, 夏: 6, 秋: 9, 冬: 12 };

const table = text => { if (!text) return []; const t = parseTsv(text); return rows(t).map(l => { const o = cellsByName(t, l); for (const k in o) o[k] = o[k].trim(); return o; }); };

export class SagaModel {
  constructor(files) {
    const f = files ?? {};
    this.lenses = table(f[DIR + 'lenses.tsv']).map(r => ({ name: r['名'], desc: r['入るもの'] }));
    const names = new Map(table(f['GuildSim/data/text/ja/name.tsv']).map(r => Object.values(r)).map(c => [c[0], c[1]]));
    const texts = new Map(table(f['GuildSim/data/text/ja/event.tsv']).map(r => Object.values(r)).map(c => [c[0], c[1]]));
    this.people = new Map();
    for (const r of table(f[DIR + 'people.tsv'])) {
      this.people.set(r['名'], { name: r['名'], born: num(r['生']), died: num(r['没']), lens: r['列'], who: r['どんな人'], note: r['添え書き'],
        roles: parseRoles(r['立場']) });
    }
    const nm = k => names.get(`named.${k}.name`) || k;
    const house = k => names.get(`houses.${k}.name`) || k;
    const nobles = table(f['GuildSim/data/named.tsv']);
    for (const r of nobles) {
      const name = nm(r['キー']);
      if (!this.people.has(name)) this.people.set(name, { name, noble: true, born: num(r['生']), died: num(r['没']), lens: NOBLE, who: names.get(`named.${r['キー']}.desc`) ?? '', note: '', roles: [{ from: -999, role: house(r['家']) + 'の人' }] });
    }
    this.fixed = this.nobleEvents(table(f['GuildSim/data/named_events.tsv']), nobles, nm, house, texts);
  }

  /** 貴族の表から：年表の「話・縁組・継承」と、年ごとにまとめた生まれと死。 */
  nobleEvents(evs, nobles, nm, house, texts) {
    const out = [];
    evs.forEach((r, i) => {
      const y = num(r['年']);
      if (y === null || y < 0) return;
      const a = nm(r['甲']), b = r['乙'] ? nm(r['乙']) : '';
      const title = r['種'] === '縁組' ? `${a}と${b}が結ばれる（${house(r['家'])}）`
        : r['種'] === '継承' ? `${a}が${house(r['家'])}を継ぐ`
        : (texts.get(`event.saga.${r['文']}`) ?? r['文']).replace(/\{a[^}]*\}/g, a).replace(/\{b[^}]*\}/g, b);
      out.push({ path: `noble:${i}`, fixed: true, f: { 表題: title, 年: String(y), 月: r['月'], 列: NOBLE, 人: [a, b].filter(Boolean).join(', '), 柱: r['重さ'] === '3' ? 'はい' : '', 本文: '' } });
    });
    for (const [col, label] of [['生', '生まれる'], ['没', '亡くなる']]) {
      const by = new Map();
      for (const r of nobles) { const y = num(r[col]); if (y !== null && y >= 0) by.set(y, [...(by.get(y) ?? []), nm(r['キー'])]); }
      for (const [y, ns] of by) out.push({ path: `noble:${col}${y}`, fixed: true, life: true, f: { 表題: `${ns.join('・')}が${label}`, 年: String(y), 列: NOBLE, 人: ns.join(', '), 本文: '' } });
    }
    return out;
  }

  /** その年の、その人の姿：{ age, role, known }。 */
  at(name, year) {
    const p = this.people.get(name);
    if (!p) return { age: '', role: '人の表にまだない', known: false };
    let role = '';
    for (const r of p.roles) if (r.from <= year) role = r.role;
    const age = p.born === null ? '年齢は未定'
      : year < p.born ? `まだ生まれていない（${p.born}年に生まれる）`
      : p.died !== null && year > p.died ? `故人（${p.died}年に${p.died - p.born}歳で死ぬ）`
      : `${year - p.born}歳`;
    return { age, role, known: true };
  }
}

const month = f => num(f['月']) ?? SEASON[f['季節']] ?? 0;
/** 同じ年の中：順の決まったもの → まだ順のない自分たちの出来事 → 貴族の表から。混ざると前後が決まらないので、組で分ける。 */
const group = e => (e.fixed ? 2 : num(e.f['順']) !== null ? 0 : 1);
export const byTime = (a, b) => num(a.f['年']) - num(b.f['年']) || group(a) - group(b) || (num(a.f['順']) ?? 0) - (num(b.f['順']) ?? 0) || month(a.f) - month(b.f) || (a.life ? 1 : 0) - (b.life ? 1 : 0) || (a.path < b.path ? -1 : 1);

/** 年 → その年に始まる出来事（年のないものは入れない）。 */
export function byYear(events) {
  const m = new Map();
  for (const e of [...events].sort(byTime)) { const y = num(e.f['年']); if (y === null) continue; if (!m.has(y)) m.set(y, []); m.get(y).push(e); }
  return m;
}

/** その出来事が、その年にかかっているか（終わりのある出来事は、あいだの年も）。 */
export const covers = (e, y) => { const s = num(e.f['年']); return s !== null && s <= y && (num(e.f['終わり']) ?? s) >= y; };

/** 終わりの年（始まりより後のときだけ。ひと年の出来事なら null）。 */
export const until = e => { const s = num(e.f['年']), t = num(e.f['終わり']); return s !== null && t !== null && t > s ? t : null; };

/** 期間のある出来事を、同じ列で重ならないように筋へ分ける。返り値：[{ e, from, to, lane }]。 */
export function spans(events) {
  const last = [];   // 筋ごとの、いまの終わり
  return events.filter(e => until(e) !== null).sort(byTime).map(e => {
    const from = num(e.f['年']), to = until(e);
    let lane = last.findIndex(t => t < from);
    if (lane < 0) lane = last.length;
    last[lane] = to;
    return { e, from, to, lane };
  });
}
/** その年に空けておく筋の数。 */
export const lanesAt = (ss, y) => Math.max(0, ...ss.filter(s => s.from <= y && y <= s.to).map(s => s.lane + 1));

/** 一つの欄に出すもの：主な列なら札（主な列がいくつかあれば、その列の目から見えたことも添える）、ほかの列なら、その目から見えたことだけ。 */
export const cell = (es, lens) => es.flatMap(e => {
  const ls = lensesOf(e.f), main = ls.includes(lens), text = e.f[VIEW + lens];
  return main ? [{ e, main, text: ls.length > 1 ? text : undefined }] : text ? [{ e, main, text }] : [];
});

/** 「この年の順」に並ぶもの：その年に始まる出来事と、その年に終わる期間の終わり。[{ e, end }] を、いまの順で。 */
export function sameYear(events, y) {
  const own = events.filter(e => !e.fixed);
  const at = x => num(x.e.f[orderKey(x)]), season = x => (x.end ? SEASON[x.e.f['終わりの季節']] ?? 13 : month(x.e.f));
  return [...own.filter(e => num(e.f['年']) === y).map(e => ({ e, end: false })), ...own.filter(e => until(e) === y).map(e => ({ e, end: true }))]
    .sort((a, b) => (at(a) === null) - (at(b) === null) || (at(a) ?? 0) - (at(b) ?? 0) || season(a) - season(b) || a.end - b.end || (a.e.path < b.e.path ? -1 : 1));
}
export const orderKey = x => (x.end ? '終わりの順' : '順');
/** path のものを d だけ動かした後の、順を書き直すもの：[{ e, key, 順 }]（変わるものだけ）。 */
export function reorder(list, path, d) {
  const i = list.findIndex(x => x.e.path === path), j = i + d;
  if (i < 0 || j < 0 || j >= list.length) return [];
  const l = [...list];
  l.splice(j, 0, ...l.splice(i, 1));
  return l.map((x, k) => ({ e: x.e, key: orderKey(x), 順: String(k + 1) })).filter(x => (x.e.f[x.key] ?? '') !== x.順);
}
/** いつのことか：「17年冬〜29年秋」。 */
export const when = e => { const f = e.f, t = until(e); return `${f['年']}年${f['季節'] ?? ''}${f['月'] ? `${f['月']}月` : ''}${t !== null ? `〜${t}年${f['終わりの季節'] ?? ''}` : ''}`; };
export const involves = (e, name) => people(e.f).includes(name);
