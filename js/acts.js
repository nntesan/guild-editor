// 行列表のつながり：行い（act_sources・spells・items の作用）→ 当たった物のタグ × 作用 → reactions（表B）の結果。
// exceptions（表C：コマンド × タグ）は表B より先に見る。
import { rows, cellsByName } from './tsv.js';

const STR = { '弱': 1, '並': 2, '強': 3 };
const strength = s => STR[(s ?? '').trim()] ?? 2;

/** 「Push:並/Fire:強」→ [{ act, str }]。 */
export function actsOf(cell) {
  return (cell ?? '').split('/').map(x => x.trim()).filter(Boolean).map(x => { const [a, s] = x.split(':'); return { act: a, str: s ?? '並' }; });
}

function table(model, name) { return model.tableByName(name); }

/** その作用・強さで、そのタグに効く reactions の行（同じタグ×作用は下限の高い方から当てはまるもの）。 */
export function reactionFor(model, tag, act, str) {
  const tb = table(model, 'reactions');
  if (!tb) return null;
  const n = strength(str);
  let best = null, bestMin = -1;
  for (const l of rows(tb.t)) {
    const v = cellsByName(tb.t, l);
    if (v['タグ'] !== tag || v['作用'] !== act) continue;
    const min = STR[(v['下限'] ?? '').trim()] ?? 1;
    if (min <= n && min > bestMin) { best = { tb, l, v }; bestMin = min; }
  }
  return best;
}

/**
 * 行いの行から、起きることを並べる：[{ via: 'exceptions'|'reactions', tag, act, str, tb, l, result }]。
 * tags：対象の列のタグ（act_sources）。空なら、その作用に反応するタグをすべて。
 */
export function effectsOf(model, srcTb, l) {
  const v = cellsByName(srcTb.t, l);
  const acts = actsOf(v['作用']);
  const targets = (v['対象'] ?? '').split('|').map(x => x.trim()).filter(Boolean);
  const out = [];
  // 表C：コマンド × タグ（act_sources だけ）
  if (srcTb.name === 'act_sources') {
    const ex = table(model, 'exceptions');
    if (ex) for (const el of rows(ex.t)) {
      const e = cellsByName(ex.t, el);
      if (e['コマンド'] === v['キー'] && (!targets.length || targets.includes(e['タグ']))) out.push({ via: 'exceptions', tag: e['タグ'], act: '', str: '', tb: ex, l: el, result: e['結果'] ?? '' });
    }
  }
  const rt = table(model, 'reactions');
  for (const { act, str } of acts) {
    let tags = targets;
    if (!tags.length && rt) tags = [...new Set(rows(rt.t).map(r => cellsByName(rt.t, r)).filter(x => x['作用'] === act).map(x => x['タグ']))];
    for (const tag of tags) {
      if (out.some(o => o.via === 'exceptions' && o.tag === tag)) continue;   // 表C が先
      const r = reactionFor(model, tag, act, str);
      if (r) out.push({ via: 'reactions', tag, act, str, tb: r.tb, l: r.l, result: r.v['結果'] ?? '' });
    }
  }
  return out;
}

/** reactions の行に、その作用を加える行い：[{ tb, l, str }]（act_sources は対象にそのタグがあるか、対象なし）。 */
export function sourcesOf(model, l) {
  const rt = table(model, 'reactions');
  const v = cellsByName(rt.t, l);
  const min = STR[(v['下限'] ?? '').trim()] ?? 1;
  const out = [];
  for (const name of ['act_sources', 'spells', 'items']) {
    const tb = table(model, name);
    if (!tb) continue;
    for (const r of rows(tb.t)) {
      const x = cellsByName(tb.t, r);
      const hit = actsOf(x['作用']).find(a => a.act === v['作用'] && strength(a.str) >= min);
      if (!hit) continue;
      const targets = (x['対象'] ?? '').split('|').map(s => s.trim()).filter(Boolean);
      if (targets.length && !targets.includes(v['タグ'])) continue;
      out.push({ tb, l: r, str: hit.str });
    }
  }
  return out;
}
