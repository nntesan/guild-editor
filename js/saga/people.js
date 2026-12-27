// 人の表（people.tsv）の一行を、出来事のファイルと同じ「項目: 値」の形で読み書きする。
// 下書き・混ぜ・食い違いの仕組みを、出来事とそのまま共用するため。
import { parseTsv, serializeTsv, rekey, rows, cellsByName, cellsFromNames } from '../tsv.js';
import { serializeEvent, BODY } from './event.js';

export const WHO = 'people:';   // 下書きの鍵：WHO + 名
const KEYS = ['名', '生', '没', '列', '立場', 'どんな人', '添え書き'];

/** 項目の並びを決めた形にする（同じ中身なら、いつも同じ文字列になる）。 */
export function serializePerson(f) {
  const o = {};
  for (const k of [...KEYS, ...Object.keys(f).filter(k => !KEYS.includes(k) && k !== BODY)]) o[k] = String(f[k] ?? '').replace(/\t/g, ' ').trim();
  return serializeEvent(o);
}

const lineOf = (t, name) => rows(t).find(l => (l.cells[0] ?? '').trim() === name);

/** 表の中の、その人の行。なければ null。 */
export function personText(tsv, name) {
  if (!tsv) return null;
  const t = parseTsv(tsv), l = lineOf(t, name);
  return l ? serializePerson(cellsByName(t, l)) : null;
}

/** 表に直しを入れる。edits：[名, 項目（null なら行を消す）]。直していない行は一字も変えない。 */
export function applyPeople(tsv, edits) {
  const t = parseTsv(tsv || KEYS.join('\t') + '\n');
  for (const [name, f] of edits) {
    const l = lineOf(t, name);
    if (f === null) { if (l) t.lines.splice(t.lines.indexOf(l), 1); continue; }
    if (l) { l.cells = cellsFromNames(t, f, l.cells); l.dirty = true; continue; }
    // 新しい人は、同じ列の人の後ろへ
    const near = rows(t).filter(x => cellsByName(t, x)['列'] === f['列']).at(-1);
    t.lines.splice(near ? t.lines.indexOf(near) + 1 : t.lines.length, 0, { kind: 'row', raw: '', cells: cellsFromNames(t, f), dirty: true });
  }
  rekey(t);
  return serializeTsv(t);
}

/** 「年:立場/年:立場」⇔ [{ from, role }]。 */
export const parseRoles = s => (s ?? '').split('/').map(x => /^\s*(-?\d+):(.*)$/.exec(x)).filter(Boolean).map(m => ({ from: Number(m[1]), role: m[2].trim() }));
export const formatRoles = rs => rs.filter(r => r.role && Number.isInteger(r.from)).sort((a, b) => a.from - b.from).map(r => `${r.from}:${r.role.replace(/\//g, '・')}`).join('/');
