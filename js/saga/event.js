// 出来事のファイル（docs/saga/events/*.md）の読み書きと、項目ごとの混ぜ。
// 形：頭に「---」で囲んだ「項目: 値」の行、その下に本文。項目は一行に一つ。

export const VIEW = '見え方_';
const ORDER = ['表題', '年', '終わり', '季節', '終わりの季節', '順', '終わりの順', '列', '町', '人', '状態', '柱'];
export const BODY = '本文';

/** ファイルの文字列 → { 項目: 値, 本文 }。知らない項目も残す。 */
export function parseEvent(text) {
  const t = text.replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n?---(?:\n|$)/.exec(t);
  const f = {};
  if (m) {
    for (const line of m[1].split('\n')) {
      const i = line.indexOf(':');
      if (i > 0) f[line.slice(0, i).trim()] = unquote(line.slice(i + 1).trim());
    }
  }
  f[BODY] = trimBlank(m ? t.slice(m[0].length) : t);
  return f;
}

/** { 項目: 値, 本文 } → ファイルの文字列。空の項目は書かない。 */
export function serializeEvent(f) {
  const keys = [...ORDER.filter(k => k in f), ...Object.keys(f).filter(k => k !== BODY && !ORDER.includes(k))];
  const head = keys.filter(k => (f[k] ?? '') !== '').map(k => `${k}: ${quote(oneLine(f[k]))}`);
  const body = trimBlank(f[BODY] ?? '');
  return ['---', ...head, '---', '', ...(body ? [body, ''] : [])].join('\n');
}

const oneLine = s => String(s).replace(/\s*\n\s*/g, ' ').trim();
const trimBlank = s => s.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '');
// YAML として Obsidian が読み違える値だけ、引用符で囲む
const quote = s => /^[\s\[\]{}>|*&!%#`@"',?-]|: |:$| #/.test(s) ? JSON.stringify(s) : s;
function unquote(s) {
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) { try { return JSON.parse(s); } catch { return s; } }
  return s;
}

/** 「, 」や「、」で並べて書く項目（人・列・町）の値。 */
export const list = (f, k) => (f[k] ?? '').split(/[,、，]/).map(s => s.trim()).filter(Boolean);
export const people = f => list(f, '人');
/** 主な列（いくつでも）。 */
export const lensesOf = f => list(f, '列');
/** 年の値（数でなければ null）。 */
export const num = v => (v !== undefined && /^-?\d+$/.test(String(v).trim()) ? Number(v) : null);

/**
 * 三つ巴の混ぜ：base から mine・theirs へ、項目ごとに変わったほうを採る。
 * どちらかが null（消した・ない）なら丸ごと比べる。
 * 返り値：{ merged, clash }。clash＝両方が違う値に変えた項目の名前（merged には自分の値が入る）。消したのとぶつかったら ['*']。
 */
export function merge3(base, mine, theirs) {
  const same = (a, b) => (a === null || b === null) ? a === b : serializeEvent(a) === serializeEvent(b);
  if (same(mine, theirs) || same(base, theirs)) return { merged: mine, clash: [] };
  if (same(base, mine)) return { merged: theirs, clash: [] };
  if (mine === null || theirs === null) return { merged: mine, clash: ['*'] };
  const b = base ?? {}, merged = {}, clash = [];
  for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine), ...Object.keys(b)])) {
    const [x, m, t] = [b[k] ?? '', mine[k] ?? '', theirs[k] ?? ''];
    if (m === t || t === x) merged[k] = m;
    else if (m === x) merged[k] = t;
    else { merged[k] = m; clash.push(k); }
  }
  return { merged, clash };
}
