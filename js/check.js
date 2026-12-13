// 誤りの見つけ方（Guild.Observe --text-check の、表だけで分かる部分）。
import { rows, col, unescapeCell } from './tsv.js';
import { holes, argKinds } from './model.js';
import { checkCell } from './columns.js';

const STATES = new Set(['仮', '確', '未使用']);

/** 文の書き間違い（TextTools.SyntaxErrors と同じ）。 */
export function syntaxErrors(t) {
  const out = [];
  let depth = 0;
  for (let i = 0; i < t.length; i++) {
    if ((t[i] === '{' || t[i] === '}') && i + 1 < t.length && t[i + 1] === t[i]) { i++; continue; }
    if (t[i] === '{') { if (depth > 0) out.push('{ の中に {'); depth++; }
    else if (t[i] === '}') { if (depth === 0) out.push('開いていない }'); else depth--; }
  }
  if (depth > 0) out.push('閉じていない {');
  const s = t.split('[[').join('');
  const b = [...s].filter(c => c === '[').length - [...t].filter(c => c === ']').length;
  if (b !== 0) out.push('[ と ] の数が合わない');
  return out;
}

/** 一つの行の誤り：[{ level: 'err'|'note', msg, col }]。 */
export function checkRow(model, tb, line) {
  const out = [];
  const t = tb.t;
  const err = (msg, c = null) => out.push({ level: 'err', msg, col: c });
  const note = (msg, c = null) => out.push({ level: 'note', msg, col: c });
  if (line.cells.length > t.header.length && line.cells.slice(t.header.length).some(c => c !== '')) note(`欄が列（${t.header.length}）より多い`);
  const get = n => { const i = col(t, n); return i >= 0 ? (line.cells[i] ?? '') : null; };
  // 欄ごとの入れられる語（columns.tsv）
  t.header.forEach((h, i) => {
    const spec = model.spec(tb, h);
    if (!spec || (tb.kind === 'tx' && h === 'text')) return;
    for (const m of checkCell(model, tb, h, spec, line.cells[i] ?? '')) err(`${h}：${m}`, h);
  });
  if (tb.kind === 'tx') {
    const text = unescapeCell(get('text') ?? '');
    const st = get('state') ?? '';
    if (!STATES.has(st)) err(`state が「${st}」（仮・確・未使用 のどれか）`, 'state');
    for (const e of syntaxErrors(text)) err(e, 'text');
    const kinds = argKinds(get('args'));
    for (const h of holes(text)) {
      if (h.startsWith('>')) { if (!model.tx.has(h.slice(1))) err(`{${h}} の id が文の表にない`, 'text'); continue; }
      const name = h.split(':')[0];
      if (!(name in kinds)) err(`{${name}} が args にない（使える差し込み：${get('args') || 'なし'}）`, 'text');
    }
    const id = (line.cells[0] ?? '').trim();
    const base = id.endsWith('.pc') ? id.slice(0, -3) : id;
    if (st !== '未使用' && !model.usedBy.has(id) && !model.usedBy.has(base) && Object.keys(model.usage).length && !model.usage[id] && !model.usage[base])
      note('どこからも使われていない（仮 は消してよい・確 は state を 未使用 に）');
  } else if (tb.kind === 'triggers') {
    const text = get('text') ?? '';
    const st = get('state') ?? '';
    if (st && !STATES.has(st)) err(`state が「${st}」`, 'state');
    if (text.startsWith('#')) { if (!model.tx.has(text.slice(1).trim())) err(`${text} の id が文の表にない`, 'text'); }
    else if (!text.startsWith('file:')) for (const e of syntaxErrors(text)) err(e, 'text');
    const kind = get('kind');
    if (kind && kind !== 'event' && kind !== 'look') err(`kind が「${kind}」（event・look）`, 'kind');
  }
  return out;
}

/** 表ごとの誤り：きっかけの表の id の重なり（データの表は同じキーの行を何行も持つものがあるので見ない）。 */
export function checkTable(model, tb) {
  const out = [];
  // データの表：もとからキーがかぶらない表（goals・skills など）で、直した行のキーがかぶったら知らせる。
  // ゲームは一つのキーに一行しか読まない（後の行で上書きされるか、読めずに止まる）
  if (tb.kind === 'data') {
    const rs = rows(tb.t);
    const dupKey = l => /#\d+$/.test(l.key);
    const allowsDup = rs.some(l => dupKey(l) && !l.ek);
    if (!allowsDup) for (const l of rs) if (dupKey(l) && l.ek) out.push({ key: l.key, level: 'err', msg: `キー「${l.key.replace(/#\d+$/, '')}」がほかの行とかぶっている（この表は一つのキーに一行だけ。複製したらキーを変える）` });
    return out;
  }
  if (tb.kind !== 'triggers') return out;
  const seen = new Set();
  for (const l of rows(tb.t)) {
    const id = (l.cells[0] ?? '').trim();
    if (!id) continue;
    if (seen.has(id)) out.push({ key: l.key, level: 'err', msg: `「${id}」が表に二つある` });
    seen.add(id);
  }
  return out;
}

/** 全部の表の誤り：Map path → Map key → [誤り]。 */
export function checkAll(model) {
  const all = new Map();
  for (const tb of model.tables.values()) {
    const m = new Map();
    for (const l of rows(tb.t)) { const p = checkRow(model, tb, l); if (p.length) m.set(l.key, p); }
    for (const p of checkTable(model, tb)) { if (!m.has(p.key)) m.set(p.key, []); m.get(p.key).push(p); }
    all.set(tb.path, m);
  }
  return all;
}
