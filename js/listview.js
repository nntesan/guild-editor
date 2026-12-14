// 行の一覧の並べ方と絞り込み（見るときだけ。ファイルの行の順は変えない）。
import { rows, unescapeCell } from './tsv.js';
import { tokens } from './columns.js';

const SKIP_TYPES = new Set(['文', '文id']);
const SKIP_NAMES = new Set(['text', 'memo', 'args', '説明', 'メモ', '文', '名前']);
const MAX_VALUES = 30;
export const EMPTY = '（空）';
export const PREFIX = 'id の頭';
/** 「ui.travel.break_camp」→「ui.travel」（点が一つなら最初の語）。 */
export const prefixOf = k => { const p = k.split('.'); return p.length > 2 ? p.slice(0, 2).join('.') : p[0]; };

const isNum = s => /^[-+]?(\d+\.?\d*|\.\d+)$/.test(s);

/** 欄の値を語に分ける（「A|B」は A と B、「Wolf:3」は Wolf）。 */
export function cellWords(spec, cell) {
  const v = unescapeCell(cell ?? '').trim();
  if (!v) return [EMPTY];
  if (spec && (spec.sep || spec.withValue || spec.head || spec.marks)) {
    const ws = tokens(spec, v).map(t => t.word.trim()).filter(Boolean);
    return ws.length ? [...new Set(ws)] : [EMPTY];
  }
  if (!spec && v.includes('|')) return [...new Set(v.split('|').map(x => x.trim()).filter(Boolean))];
  return [v];
}

/**
 * 並べ・絞りに使える欄：[{ name, index, numeric, group }]。
 * group＝同じ値が繰り返す欄（絞りと見出しに使う）。numeric＝数だけの欄（並べるだけ）。
 */
export function viewFields(model, tb) {
  const t = tb.t, rs = rows(t), out = [];
  if (rs.length < 2) return out;
  t.header.forEach((name, index) => {
    if (!name || SKIP_NAMES.has(name)) return;
    const spec = model?.spec?.(tb, name) ?? null;
    if (spec && SKIP_TYPES.has(spec.type)) return;
    const cells = rs.map(l => unescapeCell(l.cells[index] ?? '').trim());
    const filled = cells.filter(Boolean);
    if (!filled.length) return;
    const numeric = filled.every(isNum);
    const words = new Set();
    for (const c of cells) for (const w of cellWords(spec, c)) words.add(w);
    const group = words.size >= 2 && words.size <= MAX_VALUES && words.size < rs.length * 0.7;
    if (group || numeric) out.push({ name, index, numeric, group });
  });
  // 文の表など、キーが「ui.travel.xxx」の形なら、頭（ui.travel）でもまとめられる
  const ki = 0, keys = rs.map(l => (l.cells[ki] ?? '').trim());
  if (keys.filter(k => k.includes('.')).length > rs.length / 2) {
    const heads = new Set(keys.map(prefixOf));
    if (heads.size >= 2 && heads.size < rs.length * 0.7) out.unshift({ name: PREFIX, index: ki, numeric: false, group: true, prefix: true });
  }
  return out;
}

/** 絞りの札：その欄に出てくる値と行の数（多い順ではなく、出てくる順）。 */
export function fieldWords(model, tb, field, line) {
  if (field.prefix) return [prefixOf((line.cells[field.index] ?? '').trim())];
  return cellWords(model?.spec?.(tb, field.name) ?? null, line.cells[field.index]);
}

export function valueCounts(model, tb, field, lines = rows(tb.t)) {
  const m = new Map();
  for (const l of lines) for (const w of fieldWords(model, tb, field, l)) m.set(w, (m.get(w) ?? 0) + 1);
  return [...m].map(([value, n]) => ({ value, n }));
}

function cmp(a, b, numeric) {
  if (a === b) return 0;
  if (a === EMPTY) return 1;
  if (b === EMPTY) return -1;
  if (numeric) return Number(a) - Number(b);
  return a.localeCompare(b, 'ja');
}

/**
 * 行に並べ方と絞りを当てる。view = { sort, desc, filter, values }（欄の名前と値）。
 * 返す：[{ line, head }]（head＝並べた欄の値が変わる所の見出し、{ value, n }）。
 */
export function applyView(model, tb, lines, view = {}) {
  const fields = viewFields(model, tb);
  const fOf = n => fields.find(f => f.name === n);
  let ls = lines;
  const ff = view.filter && fOf(view.filter);
  if (ff && view.values?.length) {
    const want = new Set(view.values);
    ls = ls.filter(l => fieldWords(model, tb, ff, l).some(w => want.has(w)));
  }
  const sf = view.sort && fOf(view.sort);
  if (!sf) return ls.map(line => ({ line, head: null }));
  const keyOf = l => sf.numeric ? (unescapeCell(l.cells[sf.index] ?? '').trim() || EMPTY) : fieldWords(model, tb, sf, l)[0];
  const sign = view.desc ? -1 : 1;
  const ix = ls.map((line, i) => ({ line, i, k: keyOf(line) }));
  ix.sort((a, b) => {
    const c = (a.k === EMPTY || b.k === EMPTY) ? cmp(a.k, b.k, sf.numeric) : sign * cmp(a.k, b.k, sf.numeric);
    return c || a.i - b.i;
  });
  const out = ix.map(x => ({ line: x.line, k: x.k, head: null }));
  if (sf.group) {
    for (let i = 0; i < out.length; i++) {
      if (i && out[i].k === out[i - 1].k) continue;
      let n = 0; while (i + n < out.length && out[i + n].k === out[i].k) n++;
      out[i].head = { value: out[i].k, n };
    }
  }
  return out.map(({ line, head }) => ({ line, head }));
}
