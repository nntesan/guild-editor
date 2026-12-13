// 読み込んだ表の全体と、相互参照の索引。
import { parseTsv, rows, col, unescapeCell } from './tsv.js';
import { parseColumns, keyColumn } from './columns.js';

export const HOLE_RX = /(?<!\{)\{(?!\{)([^{}]*)\}/g;
const ASCII_TOKEN_RX = /[A-Za-z][A-Za-z0-9_.]{2,}/g;

export function holes(text) {
  const o = [];
  for (const m of text.matchAll(HOLE_RX)) o.push(m[1]);
  return o;
}

/** args の欄「who=person dest=str」→ { who: 'person', dest: 'str' }（Unity の TextSample.ArgKinds と同じ）。 */
export function argKinds(args) {
  const o = {};
  for (const a of (args ?? '').split(' ').filter(Boolean)) {
    const [n, k] = a.split('=');
    if (!(n in o)) o[n] = k ?? 'str';
  }
  return o;
}

/** 表の種類：tx＝文の表（ui・choice）、triggers＝きっかけの表、stage＝演出表、data＝そのほか。 */
export function kindOf(path, header) {
  const name = path.split('/').pop();
  if (/\/text\/[^/]+\/triggers\.tsv$/.test(path)) return 'triggers';
  if (/\/text\/[^/]+\/[^/]+\.tsv$/.test(path) && header.includes('id') && header.includes('text')) return 'tx';
  if (name === 'stage.tsv') return 'stage';
  return 'data';
}

/** 表の短い名前（画面に出す）。 */
export function shortName(path) {
  return path.replace(/^GuildSim\/data\//, '').replace(/^GuildUnity\/Assets\/GuildScreen\/Resources\//, 'unity/').replace(/\.tsv$/, '');
}

export class Model {
  /** files：{ パス: 中身の文字列 }。usage：コードの使い所の索引（data/editor/index.json、なくてよい）。 */
  constructor(files, usage = null) {
    this.tables = new Map();
    for (const [path, text] of Object.entries(files)) {
      if (!path.endsWith('.tsv')) continue;
      const t = parseTsv(text);
      this.tables.set(path, { path, name: shortName(path), t, kind: kindOf(path, t.header) });
    }
    this.usage = usage ?? {};
    this.refsSpec = null;
    const refs = Object.entries(files).find(([p]) => p.endsWith('data/editor/refs.tsv'));
    if (refs) this.refsSpec = parseTsv(refs[1]);
    const cols = Object.entries(files).find(([p]) => p.endsWith('data/editor/columns.tsv'));
    this.columns = parseColumns(cols ? cols[1] : '');
    this.byName = new Map([...this.tables.values()].map(tb => [tb.name, tb]));
    this.reindex();
  }

  table(path) { return this.tables.get(path); }
  tableByName(name) { return this.byName.get(name) ?? null; }
  /** 欄の決まり（columns.tsv）。なければ null。 */
  spec(tb, column) { return this.columns.get(tb.name)?.get(column) ?? null; }
  list() { return [...this.tables.values()].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)); }

  /** 索引を作り直す（直したら呼ぶ）。 */
  reindex() {
    this.tx = new Map();        // 文の id → [{ path, key }]
    this.keys = new Map();      // データの表のキー → [{ path, key }]
    this.usedBy = new Map();    // 文の id・キー → [{ path, key, how }]
    this.words = new Map();     // 日本語の名前 → [{ path, key }]
    const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
    for (const tb of this.tables.values()) {
      const t = tb.t;
      const idc = tb.kind === 'data' ? keyColumn(t) : 0;
      const nameCols = ['名前', 'name', '名'].map(n => col(t, n)).filter(i => i >= 0);
      for (const l of rows(t)) {
        const id = (l.cells[idc] ?? '').trim();
        if (!id) continue;
        if (tb.kind === 'tx') push(this.tx, id, { path: tb.path, key: l.key });
        else if (tb.kind === 'data') push(this.keys, id, { path: tb.path, key: l.key });
        for (const i of nameCols) { const w = (l.cells[i] ?? '').trim(); if (w) push(this.words, w, { path: tb.path, key: l.key }); }
      }
    }
    // 参照：{>id}・きっかけの #id・データの表の英字のキー
    for (const tb of this.tables.values()) {
      const t = tb.t;
      for (const l of rows(t)) {
        const self = (l.cells[0] ?? '').trim();
        const kc = tb.kind === 'data' ? keyColumn(t) : 0;
        l.cells.forEach((c, i) => {
          if (i === kc || !c) return;
          const colName = t.header[i] ?? '';
          for (const r of this.refsIn(tb, colName, c)) if (r.target !== self) push(this.usedBy, r.target, { path: tb.path, key: l.key, how: colName });
        });
      }
    }
  }

  /** セルの中の参照を、文字の位置つきで返す：{ start, end, target, type: 'tx'|'key' }。 */
  refsIn(tb, colName, cell) {
    const out = [];
    if (tb.kind === 'triggers' && colName === 'text' && cell.startsWith('#')) {
      const id = cell.slice(1).trim();
      out.push({ start: 0, end: cell.length, target: id, type: 'tx' });
      return out;
    }
    for (const m of cell.matchAll(HOLE_RX)) {
      if (m[1].startsWith('>')) out.push({ start: m.index, end: m.index + m[0].length, target: m[1].slice(1), type: 'tx' });
    }
    if (tb.kind === 'data' || tb.kind === 'stage' || tb.kind === 'triggers') {
      const spec = this.refSpecFor(tb.name, colName);
      if (spec === 'none') return out;
      for (const m of cell.matchAll(ASCII_TOKEN_RX)) {
        const w = m[0];
        if (this.tx.has(w) && tb.kind !== 'data') { out.push({ start: m.index, end: m.index + w.length, target: w, type: 'tx' }); continue; }
        const owners = this.keys.get(w);
        if (!owners) continue;
        const own = spec ? owners.filter(o => this.tables.get(o.path).name === spec || this.tables.get(o.path).name.endsWith('/' + spec)) : owners.filter(o => o.path !== tb.path);
        if (own.length) out.push({ start: m.index, end: m.index + w.length, target: w, type: 'key' });
      }
    }
    return out;
  }

  /** refs.tsv（表・列・飛び先の表）。'none' ならその列は参照を探さない。null なら自動で探す。 */
  refSpecFor(tableName, colName) {
    if (!this.refsSpec) return null;
    for (const l of rows(this.refsSpec)) {
      const [tn, cn, target] = l.cells.map(s => (s ?? '').trim());
      if (tn === tableName && cn === colName) return target || 'none';
    }
    return null;
  }

  /** 参照の飛び先：[{ path, key }]。 */
  targets(ref) {
    if (ref.type === 'tx') return this.tx.get(ref.target) ?? [];
    return this.keys.get(ref.target) ?? [];
  }

  /** 文の表の id の最初の行の text（見本の「自分」など）。 */
  txText(id) {
    const r = this.tx.get(id)?.[0];
    if (!r) return null;
    const tb = this.tables.get(r.path);
    const l = tb.t.lines.find(x => x.kind === 'row' && x.key === r.key);
    return unescapeCell(l.cells[col(tb.t, 'text')] ?? '');
  }

  /** 行を鍵で。 */
  line(path, key) {
    return this.tables.get(path)?.t.lines.find(l => l.kind === 'row' && l.key === key) ?? null;
  }
}

function order(tb) {
  return { tx: 0, triggers: 1, stage: 2, data: 3 }[tb.kind] ?? 9;
}
