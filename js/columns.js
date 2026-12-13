// 欄ごとの入れられる語（data/editor/columns.tsv）。候補の一覧と、知らない語の誤り。
import { parseTsv, rows, col } from './tsv.js';

const NAME_COLS = ['名前', '呼び名', '中身', '行動', '行い', '見る人', 'text'];
const DESC_COLS = ['説明', 'memo', '備考'];

/** columns.tsv を読む：Map(表の名前 → Map(列 → 決まり))。 */
export function parseColumns(text) {
  const m = new Map();
  if (!text) return m;
  const t = parseTsv(text);
  for (const l of rows(t)) {
    const [table, column, kind = '', sep = '', desc = ''] = l.cells.map(s => s ?? '');
    if (!table || !column) continue;
    if (!m.has(table)) m.set(table, new Map());
    m.get(table).set(column, parseKind(kind.trim(), sep.trim() === '' ? '' : sep === ' ' ? ' ' : sep.trim(), desc.trim()));
  }
  return m;
}

/** 「表:skills+値」→ { type: '表', table: 'skills', column: null, withValue: true, ... }。 */
export function parseKind(kind, sep, desc) {
  // 「…&住人:=表:jobs.名前」：前に語を付けた候補を足す
  const [k0, ...moreParts] = kind.split('&');
  // 後ろの「+値」「+値*」「+頭」「+幅」「+印:◎|○|△」
  const [k1, ...opts] = k0.split('+');
  let k = k1;
  let valueSep = ':';
  let withValue = false, head = false, range = false, marks = null, spec_freeValue = false, spec_ratio = false;
  for (const o of opts) {
    // 値：「:数」。値*：「*数」。値×：「×数」（persona の型の上書き）。値文：「:語」（数でなくてよい。scenes の 満たす）
    if (o === '値') withValue = true;
    else if (o === '値*') { withValue = true; valueSep = '*'; }
    else if (o === '値×') { withValue = true; valueSep = '×'; }
    else if (o === '値文') { withValue = true; spec_freeValue = true; }
    // 比：「キー:数」の数が比率（大ざっぱでよい。シムが読むときに比率に直す）。エディタは札に割合を出す
    else if (o === '比') { withValue = true; spec_ratio = true; }
    else if (o === '頭') head = true;
    else if (o === '幅') range = true;
    else if (o.startsWith('印:')) marks = o.slice(2).split('|').filter(Boolean);
  }
  const i = k.indexOf(':');
  const type = i < 0 ? k : k.slice(0, i);
  const arg = i < 0 ? '' : k.slice(i + 1);
  const spec = { type, sep, desc, withValue, valueSep, head, range, marks, freeValue: spec_freeValue, ratio: spec_ratio, raw: kind };
  spec.more = moreParts.map(m => { const j = m.indexOf('='); return { prefix: m.slice(0, j), spec: parseKind(m.slice(j + 1), '', '') }; });
  // 「表:skills|Infamy|*」：表のキーに加えて、コードが知っている語（Infamy など）も入れられる
  // 「表:names@種類=Special」：その列がその値の行だけ
  if (type === '表') {
    const [t0, ...extra] = arg.split('|');
    const [t1, filter] = t0.split('@');
    const [tb, c] = t1.split('.');
    spec.table = tb; spec.column = c ?? null; spec.extra = extra.filter(Boolean);
    if (filter) { const [fc, fv] = filter.split('='); spec.filter = { column: fc, value: fv }; }
  }
  if (type === '一覧') spec.list = arg.split('|').filter(Boolean);
  // 「式:roles|skills|戦い」（判定1）：式の語の候補を表のキーから（表の名前でない語はコードが知っている語）。語は全部この中から
  if (type === '式' && arg) spec.exprTables = arg.split('|').filter(Boolean);
  spec.strict = type === '表' || type === '一覧' || type === '旗' || type === '数' || type === '範囲' || type === '文id' || !!spec.exprTables;
  spec.pick = !['文', 'キー', '数'].includes(type);
  return spec;
}

/** 欄の値を語に分ける：[{ text, start, end, word, value }]（word は :値 を除いた部分）。 */
export function tokens(spec, cell) {
  const out = [];
  if (cell === '') return out;
  const parts = spec.sep ? cell.split(spec.sep) : [cell];
  let pos = 0;
  for (const p of parts) {
    const start = pos + (p.length - p.trimStart().length);
    const text = p.trim();
    pos += p.length + spec.sep.length;
    if (!text) continue;
    let word = text, value = null;
    const vm = spec.withValue ? text.match(spec.valueSep === '×' ? /×/ : /[:*]/) : null;
    if (vm) { word = text.slice(0, vm.index); value = text.slice(vm.index + 1); }
    else if (spec.withValue && !spec.marks) { /* 値なし */ }
    // 頭：先頭の語だけを見る（「雨:足0.7」→雨、「傷:2@相手の側」→傷、「住人.喪中」→住人）。後ろは手で書く
    else if (spec.head) { const m = text.match(/[:.+\-\/x@]/); if (m && m.index > 0) { word = text.slice(0, m.index); value = text.slice(m.index); } }
    // 印：後ろの ◎○△ を外した語
    else if (spec.marks) { const mk = spec.marks.find(x => text.endsWith(x)); if (mk) { word = text.slice(0, -mk.length); value = mk; } }
    out.push({ text, start, end: start + text.length, word, value });
  }
  return out;
}

export function joinTokens(spec, list) {
  const sep = spec.sep || '';
  return list.join(sep);
}

/** 表の行の名前（キー）の列：「キー」があればそれ、なければ最初の列。 */
export function keyColumn(t) {
  const i = col(t, 'キー');
  return i >= 0 ? i : 0;
}

/** 候補の一覧：[{ value, label, desc }]。 */
export function candidates(model, tb, column, spec) {
  if (!spec) return [];
  let base = baseCandidates(model, tb, column, spec);
  if (spec.marks) base = base.flatMap(c => spec.marks.map(mk => ({ value: c.value + mk, label: c.label ? c.label + mk : '', desc: c.desc })));
  for (const m of spec.more ?? []) base = base.concat(baseCandidates(model, tb, column, m.spec).map(c => ({ value: m.prefix + c.value, label: c.label, desc: c.desc })));
  return base;
}

function baseCandidates(model, tb, column, spec) {
  if (spec.type === '一覧') return spec.list.map(v => ({ value: v, label: '', desc: '' }));
  if (spec.type === '旗') return [{ value: '1', label: 'はい', desc: '' }];
  if (spec.type === '表') {
    const extra = (spec.extra ?? []).map(v => ({ value: v, label: '', desc: 'コードが知っている語' }));
    return tableCandidates(model, spec).concat(extra);
  }
  if (spec.exprTables) return spec.exprTables.flatMap(t => model.tableByName(t)
    ? tableCandidates(model, { table: t, column: null }).map(c => ({ ...c, desc: c.desc || t }))
    : [{ value: t, label: '', desc: 'コードが知っている語' }]);
  return otherCandidates(model, tb, column, spec);
}

function tableCandidates(model, spec) {
  {
    const target = model.tableByName(spec.table);
    if (!target) return [];
    const t = target.t;
    if (spec.column) {
      const ci = col(t, spec.column);
      const seen = new Set();
      const out = [];
      for (const l of rows(t)) { const v = (l.cells[ci] ?? '').trim(); if (v && !seen.has(v)) { seen.add(v); out.push({ value: v, label: '', desc: '' }); } }
      return out;
    }
    const kc = keyColumn(t);
    const fi = spec.filter ? col(t, spec.filter.column) : -1;
    const nc = NAME_COLS.map(n => col(t, n)).find(i => i >= 0 && i !== kc);
    const dc = DESC_COLS.map(n => col(t, n)).find(i => i >= 0);
    const seen = new Set();
    const out = [];
    for (const l of rows(t)) {
      const v = (l.cells[kc] ?? '').trim();
      if (!v || seen.has(v)) continue;
      if (fi >= 0 && (l.cells[fi] ?? '').trim() !== spec.filter.value) continue;
      seen.add(v);
      // 名前・説明は表の列か、文面4 で移した先の文の表（name.tsv）から
      const label = (nc !== undefined ? (l.cells[nc] ?? '').trim() : '') || (model.rowText ? model.rowText(target, l, 'name') : '');
      const desc = (dc !== undefined ? (l.cells[dc] ?? '').trim() : '') || (model.rowText ? model.rowText(target, l, 'desc') : '');
      out.push({ value: v, label, desc });
    }
    return out;
  }
}

function otherCandidates(model, tb, column, spec) {
  if (spec.type === '文id') return [...model.tx.keys()].map(id => ({ value: id, label: model.txText(id) ?? '', desc: '' }));
  // 語・式・範囲：今の表のこの列に出てくる語
  const ci = col(tb.t, column);
  const count = new Map();
  for (const l of rows(tb.t)) {
    const cell = l.cells[ci] ?? '';
    const words = spec.type === '式' ? cell.split(/[+|!()]/) : tokens(spec, cell).map(x => x.word);
    for (const w of words.map(x => x.trim()).filter(Boolean)) count.set(w, (count.get(w) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([v, n]) => ({ value: v, label: '', desc: `${n} 行で使っている` }));
}

/** 欄の値の誤り：[文]。 */
export function checkCell(model, tb, column, spec, cell) {
  const out = [];
  if (!spec || cell.trim() === '') return out;
  const v = cell.trim();
  if (spec.type === '数') { if (!/^[-+]?\d+(\.\d+)?$/.test(v)) out.push(`「${v}」は数でない`); return out; }
  if (spec.type === '範囲') { if (!/^[-+]?\d+(\.\d+)?(-[-+]?\d+(\.\d+)?)?$/.test(v)) out.push(`「${v}」は 2-5 のような幅でない`); return out; }
  if (spec.type === '旗') { if (!['1', '0', '○', 'はい'].includes(v)) out.push(`「${v}」は 1・0 か空`); return out; }
  if (!spec.strict) return out;
  const known = new Set(candidates(model, tb, column, spec).map(c => c.value));
  if (!known.size) return out;
  if (spec.exprTables) {
    for (const w of v.split(/[+|!()＋｜！（）]/).map(x => x.trim()).filter(Boolean))
      if (!known.has(w)) out.push(`「${w}」は ${spec.exprTables.join('・')} にない`);
    return out;
  }
  for (const tk of tokens(spec, cell)) {
    if (known.has(tk.text) || known.has(tk.word)) { /* 候補にある */ }
    else if (spec.range && /^\d+(-\d+)?$/.test(tk.text)) { /* 3-5 のような幅 */ }
    else if (spec.marks && tk.value !== null && /^\d+(\.\d+)?$/.test(tk.value) && known.has(tk.word + spec.marks[0])) { /* 印の代わりに数（Melee:0.85） */ }
    else if (spec.marks && !spec.marks.some(mk => tk.text.endsWith(mk)) && known.has(tk.text + spec.marks[0])) out.push(`「${tk.text}」に ${spec.marks.join('')} の印がない`);
    else out.push(`「${tk.word}」は ${where(spec)} にない`);
    if (spec.withValue && !spec.head && !spec.freeValue && tk.value !== null && !(spec.marks && spec.marks.includes(tk.value)) && tk.value !== '' && !/^[-+]?\d+(\.\d+)?$/.test(tk.value.replace(/^[+-]/, '')) && !/^[弱並強]$/.test(tk.value) && !/^[-+]?\d+:[-+]?\d+$/.test(tk.value) && !tk.value.includes('@'))
      out.push(`「${tk.text}」の :の後ろが数でない`);
  }
  return out;
}

function where(spec) {
  if (spec.type === '表') return (spec.column ? `${spec.table} の ${spec.column}` : `${spec.table} のキー`) + (spec.filter ? `（${spec.filter.column}＝${spec.filter.value}）` : '');
  if (spec.type === '一覧') return `決まった語（${spec.list.join('・')}）`;
  if (spec.type === '文id') return '文の表';
  return '候補';
}
