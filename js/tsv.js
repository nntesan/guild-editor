// 表（TSV）の読み書き。直していない行は一字も変えずに書き戻す。
// 読み方は Guild.Sim の Tsv.cs に合わせる：# で始まる行と空の行は注釈、最初の残りの行が列の名前。

/** 表の文字列を、行の並びに分ける。 */
export function parseTsv(text) {
  let bom = '';
  if (text.charCodeAt(0) === 0xfeff) { bom = '﻿'; text = text.slice(1); }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const finalNewline = text.endsWith('\n');
  const body = finalNewline ? text.slice(0, text.length - eol.length) : text;
  const rawLines = body.length === 0 && !finalNewline ? [] : body.split(eol);
  const lines = [];
  let header = null;
  for (const raw of rawLines) {
    if (raw.trim().length === 0 || raw.trimStart().startsWith('#')) { lines.push({ kind: 'note', raw }); continue; }
    if (header === null) { header = raw.split('\t').map(c => c.trim()); lines.push({ kind: 'header', raw }); continue; }
    lines.push({ kind: 'row', raw, cells: raw.split('\t') });
  }
  const t = { bom, eol, finalNewline, lines, header: header ?? [] };
  rekey(t);
  return t;
}

/** 行ごとの鍵：最初の列の値（同じ値の行は 揺れ なので「値#2」のように数える）。空なら「@何行目」。 */
export function rekey(t) {
  const seen = new Map();
  let n = 0;
  for (const l of t.lines) {
    n++;
    if (l.kind !== 'row') continue;
    const id = (l.cells[0] ?? '').trim();
    if (id.length === 0) { l.key = '@' + n; continue; }
    const k = (seen.get(id) ?? 0) + 1;
    seen.set(id, k);
    l.key = k === 1 ? id : `${id}#${k}`;
  }
}

/** 表を文字列に戻す。cells を変えた行だけ組み直す。 */
export function serializeTsv(t) {
  const out = t.lines.map(l => (l.kind === 'row' && l.dirty) ? l.cells.join('\t') : l.raw);
  return t.bom + out.join(t.eol) + (t.finalNewline ? t.eol : '');
}

export const rows = t => t.lines.filter(l => l.kind === 'row');
export const col = (t, name) => t.header.indexOf(name);

/** 行の値を列の名前で。 */
export function cellsByName(t, line) {
  const o = {};
  t.header.forEach((h, i) => { o[h] = line.cells[i] ?? ''; });
  return o;
}

/** 列の名前の値から、行の cells を作る。元の行に列より多い欄があれば残す。行末の空の欄の数は元の行に合わせる。 */
export function cellsFromNames(t, values, prev) {
  const cells = t.header.map(h => values[h] ?? '');
  if (prev && prev.length > cells.length) for (let i = cells.length; i < prev.length; i++) cells.push(prev[i]);
  if (!prev) { while (cells.length > 1 && cells[cells.length - 1] === '') cells.pop(); return cells; }
  // 元の行より欄が少なかったなら、空の欄を落として元の長さに近づける
  while (cells.length > prev.length && cells[cells.length - 1] === '') cells.pop();
  return cells;
}

// 表のセルの \n・\t・\\ （Text.cs の Unescape と同じ）
export function unescapeCell(s) {
  if (!s.includes('\\')) return s;
  let o = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      const c = s[i + 1];
      o += c === 'n' ? '\n' : c === 't' ? '\t' : c;
      i++;
      continue;
    }
    o += s[i];
  }
  return o;
}
export function escapeCell(s) {
  return s.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n');
}
