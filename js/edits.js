// 直しの記録と、その時の表への当てはめ（行ごとの混ぜ）。
// 直し1つ＝{ path, key, base, mine, after }。
//   base：直す前の行の値（列の名前→値）。null なら新しい行。
//   mine：直した後の値。null なら行を消す。
//   after：新しい行を置く場所（前の行の鍵。null なら表の終わり）。
// 送る前に main が変わっていても、行の鍵で探して当てはめる。
import { rows, cellsByName, cellsFromNames, rekey } from './tsv.js';

const same = (a, b) => {
  if (a === null || b === null) return a === b;
  const ks = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of ks) if ((a[k] ?? '') !== (b[k] ?? '')) return false;
  return true;
};
export { same as sameValues };

/** 直しを一つ記録する（同じ行の前の直しと一つにまとめる）。元に戻ったら記録を消す。 */
export function record(list, e) {
  const i = list.findIndex(x => x.path === e.path && x.key === e.key);
  if (i >= 0) {
    const merged = { ...list[i], mine: e.mine, time: e.time ?? Date.now() };
    if (same(merged.base, merged.mine)) list.splice(i, 1);
    else list[i] = merged;
    return list;
  }
  if (same(e.base, e.mine)) return list;
  list.push({ after: null, ...e, time: e.time ?? Date.now() });
  return list;
}

/**
 * 表（parseTsv の結果）に直しを当てはめる。表は書き換わる。
 * 返り値：{ applied, already, conflicts }。conflicts の行には直しを当てない
 *   （{ edit, theirs }：theirs は今の表の値。null なら行がない）。
 */
export function applyEdits(t, edits) {
  const res = { applied: [], already: [], conflicts: [] };
  for (const e of edits) {
    const idx = t.lines.findIndex(l => l.kind === 'row' && l.key === e.key);
    const line = idx >= 0 ? t.lines[idx] : null;
    const cur = line ? cellsByName(t, line) : null;
    if (same(cur, e.mine)) { res.already.push(e); continue; }
    if (!same(cur, e.base)) { res.conflicts.push({ edit: e, theirs: cur }); continue; }
    if (e.mine === null) {
      t.lines.splice(idx, 1);
    } else if (line) {
      line.cells = cellsFromNames(t, e.mine, line.cells);
      line.dirty = true;
      line.ek = e.key;   // この行の直しの鍵（キーの欄を変えても、同じ直しにまとめる）
    } else {
      const nl = { kind: 'row', cells: cellsFromNames(t, e.mine, null), dirty: true, raw: '', ek: e.key };
      let at = -1;
      if (e.after) at = t.lines.findIndex(l => l.kind === 'row' && l.key === e.after);
      if (at < 0) {
        // 表の終わり：最後の行（注釈の行の後ろでなく、最後の行の後ろ）
        for (let i = t.lines.length - 1; i >= 0; i--) if (t.lines[i].kind !== 'note' || i === 0) { at = i; break; }
        if (at < 0) at = t.lines.length - 1;
      }
      t.lines.splice(at + 1, 0, nl);
    }
    rekey(t);
    res.applied.push(e);
  }
  return res;
}

/** 食い違いに答える：choice = 'mine'（自分の文で上書き）／'theirs'（向こうの文にして自分の直しを捨てる）。 */
export function resolve(edit, theirs, choice) {
  if (choice === 'theirs') return null;
  return { ...edit, base: theirs };
}

/** 行の直しの鍵：直した行は直しを記録した時の鍵、ほかは行の鍵。 */
export const editKey = l => l.ek ?? l.key;

export { rows };
