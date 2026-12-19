// 画面。表の写しと直しは Workspace が持ち、ここは見せ方と操作だけ。
import * as store from './store.js';
import { Workspace } from './workspace.js';
import { GitHub } from './github.js';
import { rows, col, cellsByName, unescapeCell, escapeCell } from './tsv.js';
import { HOLE_RX, argKinds, todoId } from './model.js';
import { checkAll, checkRow } from './check.js';
import { candidates, tokens, joinTokens, checkCell, keyColumn } from './columns.js';
import { samples, sampleSource, sourceOf, sourceRows, holeUsers, holeSources, usersFor } from './sample.js';
import { sameValues, editKey } from './edits.js';
import { effectsOf, sourcesOf, reactionFor, actsOf } from './acts.js';
import { viewFields, valueCounts, applyView } from './listview.js';
import { LocalFs } from './localfs.js';

const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
};

const LIST_LIMIT = 400;
const ws = new Workspace(store);
let settings = { token: '', repo: 'nntesan/guild', branch: 'main', confirm: true };
let problems = new Map();      // path → Map key → [誤り]
const ui = { path: null, key: null, query: '', history: [], views: {}, visible: [] };

// ───────── 始まり ─────────

async function start() {
  settings = { ...settings, ...((await store.get('settings')) ?? {}) };
  await ws.load();
  ui.views = (await store.get('views')) ?? {};
  oneTab();
  // 手元モード：前に選んだフォルダを、許しがまだ生きていれば開く（切れていれば「手元を開く」を出す）
  if (settings.local) {
    const dir = await store.get('localdir').catch(() => null);
    const lf = dir ? new LocalFs(dir) : null;
    if (lf && await lf.permitted(false).catch(() => false)) await openLocal(lf, true).catch(e => toast(e.message || String(e)));
    else { ui.needLocal = true; if (ws.local) { ws.leaveLocal(); } }
  }
  refreshProblems();
  bind();
  readHash();
  render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  window.addEventListener('online', renderStatus);
  window.addEventListener('unhandledrejection', e => toast(e.reason?.message || String(e.reason)));
  // 手元モード：タブに戻ったとき、外でファイルが変わっていれば読み直す（pull.bat・VS Code など）
  const reread = debounce(async () => {
    if (ui.inactive || !ws.fs || !ws.local || document.hidden) return;
    const r = await ws.readLocal().catch(e => { toast(e.message || String(e)); return null; });
    if (r?.changed) { refreshProblems(); render(); toast(`手元のファイルが変わっていたので読み直した（${r.changed}）`); }
  }, 300);
  document.addEventListener('visibilitychange', reread);
  window.addEventListener('focus', reread);
  window.addEventListener('offline', renderStatus);
}

function gh() {
  const [owner, repo] = (settings.repo || 'nntesan/guild').split('/');
  return new GitHub({ token: settings.token, owner, repo, branch: settings.branch || 'main' });
}

function refreshProblems() { problems = ws.model ? checkAll(ws.model) : new Map(); }

function bind() {
  $('btn-pull').onclick = pull;
  $('btn-local').onclick = resumeLocal;
  $('s-local-pick').onclick = e => { e.preventDefault(); pickLocal(); };
  $('s-local-off').onclick = e => { e.preventDefault(); leaveLocal(); };
  $('btn-send').onclick = openSend;
  $('btn-settings').onclick = openSettings;
  $('btn-conflicts').onclick = openConflicts;
  $('btn-todo').onclick = () => { const td = ws.model?.todoTable(); if (!td) return; ui.path = td.path; ui.query = ''; $('search').value = ''; renderTables(); renderRows(); show('list'); };
  $('btn-menu').onclick = () => show('tables');
  $('search').addEventListener('input', debounce(() => { ui.query = $('search').value.trim(); renderRows(); if (ui.query) show('list'); }, 200));
  for (const id of ['f-state', 'f-edited', 'f-errors']) $(id).onchange = renderRows;
  $('s-save').onclick = saveSettings;
  $('send-go').onclick = e => { e.preventDefault(); doSend(); };
  window.addEventListener('keydown', e => { if (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); document.activeElement?.blur?.(); step(e.key === 'ArrowDown' ? 1 : -1); } });
  window.addEventListener('hashchange', () => { readHash(); renderRows(); renderDetail(); });
}

function debounce(f, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; }

// ───────── 場所（URL の # で、行に直接飛べる） ─────────

function readHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (!h || !ws.model) return;
  const p = new URLSearchParams(h.includes('=') ? h : '');
  if (p.get('t')) { ui.path = p.get('t'); ui.key = p.get('k'); return; }
  const hit = ws.model.tx.get(h)?.[0] ?? ws.model.keys.get(h)?.[0];
  if (hit) { ui.path = hit.path; ui.key = hit.key; }
}

function go(path, key, push = true) {
  if (push && ui.path && ui.key && !(ui.path === path && ui.key === key)) ui.history.push({ path: ui.path, key: ui.key });
  ui.path = path; ui.key = key;
  history.replaceState(null, '', '#' + new URLSearchParams({ t: path, k: key }).toString());
  renderTables(); renderRows(); renderDetail();
  show('detail');
  scrollRowIntoView();
}

function back() {
  const h = ui.history.pop();
  if (h) go(h.path, h.key, false);
}

function show(which) { $('panes').dataset.show = which; }

// ───────── 描く ─────────

function render() {
  renderStatus();
  const empty = !ws.model;
  $('welcome').hidden = !empty;
  if (empty) renderWelcome();
  renderTables(); renderRows(); renderDetail();
}

function renderStatus() {
  const n = ws.edits.length;
  $('btn-send').textContent = n ? `送る（${n}）` : '送る';
  $('btn-send').disabled = n === 0;
  const td = ws.model?.todoTable();
  const tn = td ? rows(td.t).length : 0;
  $('btn-todo').hidden = tn === 0;
  $('btn-todo').textContent = `宿題 ${tn}`;
  const c = ws.conflicts.length;
  $('btn-conflicts').hidden = c === 0;
  $('btn-conflicts').textContent = `食い違い ${c}`;
  const s = ws.snapshot;
  const fmt = t => new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const when = s?.at ? fmt(s.at) : '—';
  $('btn-local').hidden = !ui.needLocal;
  $('btn-pull').textContent = ws.local ? '読み直す' : '取ってくる';
  if (ws.local) {
    const saved = ws.savedAt ? new Date(ws.savedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '';
    $('status').textContent = `手元：${ws.fs?.name ?? ''}${saved ? '・保存 ' + saved : ''}${n ? '・未送信 ' + n : ''}`;
  } else {
    $('status').textContent = `${navigator.onLine ? '' : '電波なし・'}取ってきた：${when}${s?.head ? '（' + s.head.slice(0, 7) + '）' : ''}`;
  }
}

function renderWelcome() {
  const w = $('welcome');
  if (ui.needLocal) { w.replaceChildren(el('h2', { text: '手元モード' }), el('p', { text: '右上の「手元を開く」を押して、手元のフォルダを読む許しを出す（ブラウザを開き直したときは毎回。Chrome で「毎回許可」を選べば要らなくなる）。' })); return; }
  w.replaceChildren(
    el('h2', { text: 'はじめに' }),
    el('ol', {},
      el('li', { text: '右上の ⚙ で、GitHub のトークンを貼る。' }),
      el('li', { text: '「取ってくる」で main の表をこのタブレットにしまう（電波のない所でも直せるようになる）。' }),
      el('li', { text: '直したら「送る」で main へコミットする。家の PC では pull.bat で入る。' })),
    el('p', { class: 'hint', text: '直しはタブレットの中に貯まる。送るまでは main は変わらない。' }));
}

function renderTables() {
  const box = $('tables');
  if (!ws.model) { box.replaceChildren(); return; }
  const editedPaths = new Set(ws.edits.map(e => e.path));
  const groups = { tx: '文の表', triggers: 'きっかけ', stage: '演出', data: 'データの表' };
  const kids = [];
  let last = null;
  for (const tb of ws.model.list()) {
    if (tb.kind !== last) { kids.push(el('div', { class: 'group', text: groups[tb.kind] ?? tb.kind })); last = tb.kind; }
    const pm = problems.get(tb.path);
    const errs = pm ? [...pm.values()].flat().filter(p => p.level === 'err').length : 0;
    kids.push(el('button', { class: tb.path === ui.path && !ui.query ? 'sel' : '', onclick: () => { ui.path = tb.path; ui.query = ''; $('search').value = ''; renderTables(); renderRows(); show('list'); } },
      tb.name,
      editedPaths.has(tb.path) ? el('span', { class: 'dot edited', title: '直した行がある' }) : null,
      errs ? el('span', { class: 'dot err', title: `誤り ${errs}` }) : null,
      el('span', { class: 'n', text: rows(tb.t).length })));
  }
  box.replaceChildren(...kids);
}

/** 行の一覧に出す一行の文（文の表は text、データの表は 名前・説明 など）。 */
function preview(tb, l) {
  const pick = ['text', '名前', '文', '説明', 'name', 'memo'];
  for (const n of pick) { const i = col(tb.t, n); if (i >= 0 && l.cells[i]) return unescapeCell(l.cells[i]); }
  const nm = ws.model.rowText(tb, l, 'name');   // 文面4：名前は文の表に
  if (nm) return nm;
  return l.cells.slice(1).filter(Boolean).join('　');
}

function rowMatches(tb, l, q) {
  if (!q) return true;
  const lq = q.toLowerCase();
  return l.cells.some(c => c.toLowerCase().includes(lq)) || unescapeCell(l.cells[col(tb.t, 'text')] ?? '').includes(q);
}

function renderRows() {
  const box = $('rows');
  if (!ws.model) { box.replaceChildren(); $('list-title').textContent = ''; renderViewBar(null); return; }
  const st = $('f-state').value, onlyEdited = $('f-edited').checked, onlyErr = $('f-errors').checked;
  const edited = new Set(ws.edits.map(e => e.path + '\u0000' + e.key));
  const tables = ui.query ? ws.model.list() : [ws.model.table(ui.path)].filter(Boolean);
  const single = !ui.query && tables.length === 1 ? tables[0] : null;
  renderViewBar(single);
  // 日本語の名前の辞書（「長剣」→ items の Sword_Long）
  const dictHits = ui.query ? (ws.model.words.get(ui.query) ?? []) : [];
  const out = [];
  const visible = [];
  let count = 0;
  const pushRow = (tb, l) => {
    count++;
    visible.push({ path: tb.path, key: l.key });
    if (out.length >= LIST_LIMIT) return;
    const ps = problems.get(tb.path)?.get(l.key) ?? [];
    const stI = col(tb.t, 'state');
    const state = stI >= 0 ? l.cells[stI] : '';
    out.push(el('button', { class: 'row' + (tb.path === ui.path && l.key === ui.key ? ' sel' : ''), 'data-key': l.key, onclick: () => go(tb.path, l.key) },
      el('div', { class: 'id' },
        ui.query ? el('span', { class: 'badge', text: tb.name }) : null,
        l.key,
        state ? el('span', { class: 'badge' + (state === '確' ? ' kaku' : ''), text: state }) : null,
        edited.has(tb.path + '\u0000' + editKey(l)) ? el('span', { class: 'dot edited', title: '直した' }) : null,
        ws.model.todoCount(tb, l.key) ? el('span', { class: 'badge todo', text: '宿題' }) : null,
        ps.some(p => p.level === 'err') ? el('span', { class: 'dot err', title: '誤り' }) : ps.length ? el('span', { class: 'dot note', title: '気づき' }) : null),
      el('div', { class: 'tx', text: preview(tb, l) })));
  };
  for (const h of dictHits) { const tb = ws.model.table(h.path); const l = ws.model.line(h.path, h.key); if (l) pushRow(tb, l); }
  const dictSet = new Set(dictHits.map(h => h.path + '\u0000' + h.key));
  // act_sources：対象（タグ）で見る
  const fxTag = single?.name === 'act_sources' ? ui.fxTag : null;
  if (single?.name === 'act_sources') out.push(fxBar(single));
  if (fxTag) { const mx = fxMatrix(fxTag); if (mx) out.push(mx); }
  for (const tb of tables) {
    const stI = col(tb.t, 'state');
    const ls = [];
    for (const l of rows(tb.t)) {
      if (dictSet.has(tb.path + '\u0000' + l.key)) continue;
      if (st && (stI < 0 || l.cells[stI] !== st)) continue;
      if (onlyEdited && !edited.has(tb.path + '\u0000' + editKey(l))) continue;
      if (onlyErr && !(problems.get(tb.path)?.get(l.key)?.some(p => p.level === 'err'))) continue;
      if (!rowMatches(tb, l, ui.query)) continue;
      if (fxTag && !(cellsByName(tb.t, l)['対象'] ?? '').split('|').map(x => x.trim()).includes(fxTag)) continue;
      ls.push(l);
    }
    // 並べ方と絞り（表を一つ見ているときだけ。見るだけで、ファイルの順は変えない）
    const view = tb === single ? ui.views[tb.path] : null;
    for (const { line, head } of view ? applyView(ws.model, tb, ls, view) : ls.map(line => ({ line, head: null }))) {
      if (head && out.length < LIST_LIMIT) out.push(groupHead(tb, view, head));
      pushRow(tb, line);
    }
  }
  ui.visible = visible;
  $('list-title').textContent = ui.query ? `「${ui.query}」${count} 行` : `${ws.model.table(ui.path)?.name ?? '表を選ぶ'}　${count} 行`;
  if (count > LIST_LIMIT) out.push(el('div', { class: 'more', text: `ほか ${count - LIST_LIMIT} 行。検索や絞り込みで狭める。` }));
  if (!out.length) out.push(el('div', { class: 'empty', text: ui.path || ui.query ? '合う行がない' : '左の一覧から表を選ぶ' }));
  box.replaceChildren(...out);
}

// ───────── 並べる・絞る ─────────

function setView(tb, v) {
  const cur = { ...(ui.views[tb.path] ?? {}), ...v };
  if (!cur.sort) { delete cur.sort; delete cur.desc; }
  if (!cur.filter || !cur.values?.length) { delete cur.filter; delete cur.values; if (v.filter) cur.filter = v.filter; }
  if (cur.filter && !cur.values) cur.values = [];
  if (Object.keys(cur).length) ui.views[tb.path] = cur; else delete ui.views[tb.path];
  store.set('views', ui.views).catch(() => {});
  renderRows();
}

/** 見出し（並べた欄の値が変わる所）。押すとその値だけに絞る／もう一度で戻す。 */
function groupHead(tb, view, head) {
  const on = view.filter === view.sort && view.values?.length === 1 && view.values[0] === head.value;
  return el('button', { class: 'grp' + (on ? ' on' : ''), title: on ? '絞りを外す' : 'この値だけにする',
    onclick: () => setView(tb, on ? { values: [] } : { filter: view.sort, values: [head.value] }) },
    el('span', { text: head.value }), el('span', { class: 'n', text: `${head.n} 行` }));
}

function renderViewBar(tb) {
  const bar = $('viewbar');
  const fields = tb ? viewFields(ws.model, tb) : [];
  if (!fields.length) { bar.hidden = true; bar.replaceChildren(); return; }
  bar.hidden = false;
  const view = ui.views[tb.path] ?? {};
  const sortSel = el('select', { title: '並べる（見るだけ。ファイルの順は変えない）', onchange: () => setView(tb, { sort: sortSel.value || null, desc: false }) },
    el('option', { value: '', text: '並べる：ファイルの順' }),
    ...fields.map(f => el('option', { value: f.name, text: `並べる：${f.name}` })));
  sortSel.value = fields.some(f => f.name === view.sort) ? view.sort : '';
  const groups = fields.filter(f => f.group);
  const kids = [sortSel];
  if (sortSel.value) kids.push(el('button', { class: 'dir', title: '向きを変える', onclick: () => setView(tb, { desc: !view.desc }), text: view.desc ? '↓ 大きい順' : '↑ 小さい順' }));
  if (groups.length) {
    const fSel = el('select', { title: '絞る欄', onchange: () => setView(tb, { filter: fSel.value || null, values: [] }) },
      el('option', { value: '', text: '絞る：なし' }),
      ...groups.map(f => el('option', { value: f.name, text: `絞る：${f.name}` })));
    fSel.value = groups.some(f => f.name === view.filter) ? view.filter : '';
    kids.push(fSel);
    const ff = groups.find(f => f.name === fSel.value);
    if (ff) {
      const have = new Set(view.values ?? []);
      const chips = valueCounts(ws.model, tb, ff).map(({ value, n }) => el('button', { class: 'chip' + (have.has(value) ? ' on' : ''),
        onclick: () => setView(tb, { filter: ff.name, values: have.has(value) ? [...have].filter(x => x !== value) : [...have, value] }) },
        value, el('span', { class: 'n', text: n })));
      kids.push(el('div', { class: 'vchips' }, ...chips,
        have.size ? el('button', { class: 'chip clear', onclick: () => setView(tb, { values: [] }), text: '× 全部に戻す' }) : null));
    }
  }
  bar.replaceChildren(...kids);
}

/** 今の行の一覧での位置。直して絞りから外れたときは、さっきまでいた位置（次の行がそこへ詰まる）。 */
function where() {
  const i = ui.visible.findIndex(v => v.path === ui.path && v.key === ui.key);
  if (i >= 0) { ui.pos = { path: ui.path, key: ui.key, i }; return { i, prev: i - 1, next: i + 1 }; }
  if (ui.pos && ui.pos.path === ui.path && ui.pos.key === ui.key) return { i: -1, prev: ui.pos.i - 1, next: ui.pos.i };
  return null;
}

function stepper() {
  const w = where();
  if (!w || !ui.visible.length) return null;
  const has = j => j >= 0 && j < ui.visible.length;
  return el('span', { class: 'stepper' },
    el('button', { disabled: has(w.prev) ? null : '', onclick: () => step(-1), title: '一覧の前の行（Alt+↑）', text: '↑ 前' }),
    el('span', { class: 'pos', text: w.i >= 0 ? `${w.i + 1} / ${ui.visible.length}` : `一覧の外 / ${ui.visible.length}` }),
    el('button', { disabled: has(w.next) ? null : '', onclick: () => step(1), title: '一覧の次の行（Alt+↓）', text: '次 ↓' }));
}

/** 一覧に見えている順で、次・前の行へ（絞った行を順に直す）。 */
function step(d) {
  const w = where();
  const n = w && ui.visible[d < 0 ? w.prev : w.next];
  if (n) go(n.path, n.key, false);
}

function scrollRowIntoView() {
  const r = $('rows').querySelector('.row.sel');
  if (r) r.scrollIntoView({ block: 'nearest' });
}

// ───────── 行の詳しい欄 ─────────

function renderDetail() {
  const box = $('detail');
  const tb = ws.model?.table(ui.path);
  const l = tb && ui.key ? ws.model.line(ui.path, ui.key) : null;
  if (!l) { box.replaceChildren(el('div', { class: 'empty', text: ws.model ? '行を選ぶ' : '' })); return; }
  const t = tb.t;
  const values = cellsByName(t, l);
  const edit = ws.edits.find(e => e.path === tb.path && e.key === editKey(l));
  const id = (l.cells[0] ?? '').trim();
  const kids = [];

  kids.push(el('div', { class: 'crumbs' },
    el('button', { class: 'only-narrow', onclick: () => show('list'), text: '一覧' }),
    ui.history.length ? el('button', { onclick: back, text: '← 戻る' }) : null,
    el('span', { class: 'tname', text: tb.name }),
    el('span', { class: 'key', text: l.key }),
    edit ? el('span', { class: 'dot edited', title: '直した' }) : null,
    stepper()));

  // 表の頭の注釈
  const notes = t.lines.filter(x => x.kind === 'note' && x.raw.trim().startsWith('#')).map(x => x.raw.trim().replace(/^#\s?/, ''));
  if (notes.length) kids.push(el('details', { class: 'box', 'data-keep': 'note' }, el('summary', { text: 'この表について（表の頭の注釈）' }), el('div', { class: 'tablenote', text: notes.join('\n') })));

  // 文面4：文の表へ移した欄（名前・説明など）。押すとその文の行へ
  const moved = tb.kind === 'data' ? ws.model.movedCols(tb, l) : [];
  if (moved.length) kids.push(el('div', { class: 'box moved' }, el('h3', { text: '文の表にある欄' }),
    moved.map(m => {
      const hit = ws.model.tx.get(m.id)?.[0];
      const txt = hit ? ws.model.txText(m.id) : '';
      return el('div', { class: 'movedrow' }, el('span', { class: 'lab', text: m.col }),
        hit ? el('button', { class: 'go', onclick: () => go(hit.path, hit.key), text: txt || '（空）' }) : el('span', { class: 'hint', text: `まだない（${m.id}）` }));
    })));

  // 文の表の行が、ほかの表の行の名前・説明なら、その行へ戻る口
  const owner = tb.kind === 'tx' ? ws.model.textOwner?.get(id) : null;
  if (owner) kids.push(el('div', { class: 'box moved' }, el('h3', { text: 'この文の持ち主' }),
    el('button', { class: 'go', onclick: () => go(owner.path, owner.key), text: `${ws.model.table(owner.path).name} › ${owner.key} の「${owner.col}」` })));

  // 2026-12-19 esan：この行の値（名前など）を差し込む文へ
  kids.push(...valueUsers(tb, l, id));

  // 行列表のつながり：行い → reactions（表B）・exceptions（表C）の結果、reactions → その作用を加える行い
  if (['act_sources', 'spells', 'items'].includes(tb.name) && t.header.includes('作用') && (values['作用'] ?? '').trim()) kids.push(fxBox(tb, l, values));
  if (tb.name === 'reactions') {
    const src = sourcesOf(ws.model, l);
    const lab = r => { const n = ws.model.rowText(r.tb, r.l, 'name'); return `${r.tb.name} › ${r.l.key}${n ? ' ' + n : ''}（${r.str}）`; };
    const btns = src.slice(0, 40).map(r => el('button', { class: 'go', onclick: () => go(r.tb.path, r.l.key), text: lab(r) }));
    kids.push(el(src.length > 8 ? 'details' : 'div', { class: 'box fxbox', 'data-keep': 'src' },
      el(src.length > 8 ? 'summary' : 'h3', { text: `この作用を加えるもの（${src.length}）` }),
      src.length ? null : el('div', { class: 'hint', text: '行い・術・武器のどれも、この作用をこの強さで加えていない' }),
      btns, src.length > 40 ? el('div', { class: 'hint', text: `ほか ${src.length - 40}` }) : null));
  }

  // 宿題の表の行なら、宿題のある欄へ
  if (tb.name === 'editor/todo') {
    const target = ws.model.tableByName(values['表'] ?? '');
    const tl = target && ws.model.line(target.path, values['行'] ?? '');
    kids.push(el('div', { class: 'box moved' }, el('h3', { text: '宿題のある欄' }),
      tl ? el('button', { class: 'go', onclick: () => go(target.path, tl.key), text: `${target.name} › ${tl.key} の「${values['欄']}」` })
        : el('span', { class: 'hint', text: `行が見つからない（${values['表']} › ${values['行']}。消したか、キーを変えたのかもしれない）` })));
  }

  // 揺れ（同じ id の行）
  if (tb.kind === 'tx') {
    const sibs = rows(t).filter(r => (r.cells[0] ?? '').trim() === id);
    if (sibs.length > 1) kids.push(el('div', { class: 'variants' }, sibs.map((s, i) =>
      el('button', { class: s.key === l.key ? 'sel' : '', onclick: () => go(tb.path, s.key, false), text: `揺れ ${i + 1}` }))));
  }

  // 欄
  const textCol = (tb.kind === 'tx' || tb.kind === 'triggers') ? 'text' : null;
  const fieldsFrom = kids.length;
  for (const h of t.header) {
    const big = h === textCol || h === 'memo' || h === '説明' || h === 'if';
    const raw = values[h] ?? '';
    const shown = h === textCol && tb.kind === 'tx' ? unescapeCell(raw) : raw;
    const before = edit?.base ? (edit.base[h] ?? '') : raw;
    const input = big
      ? el('textarea', { rows: h === textCol ? 4 : 2, 'data-col': h })
      : el('input', { 'data-col': h, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    input.value = shown;
    const commit = () => {
      let v = input.value;
      // 宿題のある欄：直すのは宿題の値（ゲームの値は、読める語だけ自動で）
      if (ws.model.todo(tb, l.key, h)) { applyTodo(tb, l, h, ws.model.spec(tb, h), v.replace(/\t/g, ' ').replace(/\r?\n/g, ' ')); return; }
      if (h === textCol && tb.kind === 'tx') v = escapeCell(v);
      else v = v.replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
      if (v === (cellsByName(t, ws.model.line(tb.path, l.key) ?? l)[h] ?? '')) return;
      const mine = { ...cellsByName(t, l), [h]: v };
      if (settings.confirm && tb.kind === 'tx' && h === 'text' && mine.state === '仮') mine.state = '確';
      saveEdit(tb, l, mine);
    };
    input.addEventListener('change', commit);
    if (h === textCol) input.addEventListener('input', debounce(() => renderReading(tb, l, input.value), 150));
    const spec = ws.model.spec(tb, h);
    const setValue = v => { input.value = v; commit(); };
    const todo = ws.model.todo(tb, l.key, h);
    const field = el('div', { class: 'field' + (before !== raw ? ' changed' : '') },
      el('div', { class: 'lab' }, h,
        ws.model.keyLabels?.get(h) ? el('span', { class: 'keylabel', text: ws.model.keyLabels.get(h) }) : null,
        spec ? el('span', { class: 'badge', text: kindLabel(spec) }) : null,
        before !== raw ? el('span', { class: 'badge', text: '直した' }) : null,
        todo ? el('span', { class: 'badge todo', text: '宿題' }) : null),
      spec?.desc ? el('div', { class: 'coldesc', text: spec.desc }) : null);
    // 宿題：欄には宿題の値（エディタだけの値）を出し、札も手書きもそれを直す。ゲームの値は読める語だけ（自動）
    const cur = todo ? todo.value : raw;
    if (todo) { field.classList.add('todo'); field.append(todoBox(tb, l, h, spec, todo, raw)); input.value = cur; }
    if (spec && spec.pick && h !== textCol) {
      field.append(pickerControl(tb, h, spec, cur, setValue));
      // 欄の値は札で見せ、手で書く枠は畳む
      const hand = el('details', { class: 'hand', 'data-keep': 'hand:' + h }, el('summary', { text: '手で書く' }), input);
      if (spec.type === '式' || spec.type === '範囲') hand.open = true;
      field.append(hand);
    } else field.append(input);
    const bad = spec ? checkCell(ws.model, tb, h, spec, cur) : [];
    for (const m of bad) field.append(el('div', { class: todo ? 'cellerr todoerr' : 'cellerr', text: (todo ? '宿題：' : '× ') + m }));
    // 赤い値は、宿題にして置いておける（ゲームの値は読める語だけになる。札はそのまま直せる）
    if (bad.length && !todo && before !== raw && h !== t.header[tb.kind === 'data' ? keyColumn(t) : 0])
      field.append(el('button', { class: 'todo-make', onclick: () => makeTodo(tb, l, h, raw, readablePart(tb, h, spec, raw, before)), text: '宿題にする（読めない語はエディタだけに置き、ゲームには読める語だけ入れる）' }));
    // 欄の中の参照（決まりのない欄）
    if (!spec && h !== textCol && h !== t.header[0]) {
      const refs = ws.model.refsIn(tb, h, raw);
      if (refs.length) field.append(el('div', { class: 'chips' }, refs.map(r => refChip(r))));
    }
    if (spec?.type === '数' && h !== textCol && !todo) { field.dataset.num = h; field.dataset.desc = spec.desc ?? ''; input.inputMode = 'decimal'; }
    kids.push(field);
    if (h === textCol) kids.push(el('div', { id: 'reading-slot' }));
  }
  // 数の欄が3つ以上続く所は、小さな入力欄を横に並べて折り返す（一目で見て直せるように）
  for (let i = fieldsFrom; i < kids.length; i++) {
    let j = i;
    while (j < kids.length && kids[j]?.dataset?.num) j++;
    if (j - i >= 3) {
      const run = kids.slice(i, j);
      for (const f of run) { f.classList.add('compact'); const lab = f.querySelector('.lab'); if (f.dataset.desc) lab.title = f.dataset.desc; }
      const descs = run.filter(f => f.dataset.desc).map(f => el('div', {}, el('b', { text: f.dataset.num }), '　' + f.dataset.desc));
      const grid = el('div', { class: 'numgrid' }, el('div', { class: 'cells' }, run),
        descs.length ? el('details', { class: 'numdesc', 'data-keep': 'numdesc:' + run[0].dataset.num }, el('summary', { text: '欄の説明' }), descs) : null);
      kids.splice(i, j - i, grid);
    }
  }

  // 使っている所（表の中の参照と、コードの索引 data/editor/index.json）
  const uses = [...(ws.model.usedBy.get(id) ?? []), ...(id.endsWith('.pc') ? ws.model.usedBy.get(id.slice(0, -3)) ?? [] : [])];
  const code = ws.model.usage[id] ?? (id.endsWith('.pc') ? ws.model.usage[id.slice(0, -3)] : null) ?? [];
  const evName = tb.kind === 'triggers' && (values.when ?? '').startsWith('event.') ? values.when.slice(6) : null;
  const emits = evName ? ws.model.events?.[evName] ?? [] : [];
  const noIndex = !Object.keys(ws.model.usage).length;
  kids.push(el('div', { class: 'box uses' }, el('h3', { text: `使っている所（${uses.length + code.length + emits.length}）` }),
    uses.length + code.length + emits.length === 0 ? el('div', { class: 'hint', text: noIndex ? '表の中では見つからない（コードの使い所の索引 data/editor/index.json がまだない）' : '見つからない（コードが id を組み立てて呼んでいるのかもしれない）' }) : null,
    uses.map(u => el('button', { onclick: () => go(u.path, u.key) }, `${ws.model.table(u.path).name} › ${u.key}`, u.how ? el('span', { class: 'badge', text: u.how }) : null)),
    code.map(c => codeUse(c)),
    emits.map(c => el('div', { class: 'code', text: `出来事 ${evName} を出す所：${c.at}${c.fn ? '（' + c.fn + '）' : ''}` }))));

  // 誤り
  const ps = problems.get(tb.path)?.get(l.key) ?? [];
  if (ps.length) kids.push(el('div', { class: 'box probs' }, el('h3', { text: '誤り・気づき' }), ps.map(p => el('div', { class: p.level, text: (p.level === 'err' ? '× ' : '・ ') + p.msg }))));

  // 手
  const acts = el('div', { class: 'actions' });
  const stI = col(t, 'state');
  if (stI >= 0) for (const s of ['仮', '確', '未使用']) if (values.state !== s) acts.append(el('button', { onclick: () => saveEdit(tb, l, { ...cellsByName(t, l), state: s }), text: `${s} にする` }));
  acts.append(el('button', { onclick: () => duplicateRow(tb, l), text: '行を複製' }));
  acts.append(el('button', { onclick: () => addRow(tb, l), text: '下に行を足す' }));
  if (edit) acts.append(el('button', { onclick: () => revert(edit), text: '直しを取り消す' }));
  acts.append(el('button', { class: 'warn', onclick: () => removeRow(tb, l), text: '行を消す' }));
  kids.push(acts);

  // 同じ行を描き直すときは、開いていた枠と、見ていた位置をそのままにする（直すたびに上へ戻らない）
  const same = box.dataset.row === tb.path + '\n' + l.key;
  const opened = same ? new Set([...box.querySelectorAll('details[data-keep]')].map(d => d.dataset.keep + (d.open ? ':open' : ':shut'))) : null;
  const scrolls = same ? [box.scrollTop, document.scrollingElement?.scrollTop ?? 0, $('panes').scrollTop] : null;
  box.replaceChildren(...kids);
  box.dataset.row = tb.path + '\n' + l.key;
  if (same) {
    for (const d of box.querySelectorAll('details[data-keep]')) {
      if (opened.has(d.dataset.keep + ':open')) d.open = true;
      else if (opened.has(d.dataset.keep + ':shut')) d.open = false;
    }
    box.scrollTop = scrolls[0];
    if (document.scrollingElement) document.scrollingElement.scrollTop = scrolls[1];
    $('panes').scrollTop = scrolls[2];
  }
  if (textCol) renderReading(tb, l, tb.kind === 'tx' ? unescapeCell(values[textCol] ?? '') : values[textCol] ?? '');
}

/** 式から一つの語を外す（「A+B|C」から B を外すと「A|C」）。 */
export function removeAtom(raw, start, end) {
  let a = start, b = end;
  if (a > 0 && '+|'.includes(raw[a - 1])) a--;
  else if (b < raw.length && '+|'.includes(raw[b])) b++;
  let out = raw.slice(0, a) + raw.slice(b);
  for (let prev = ''; prev !== out;) { prev = out; out = out.replace(/\(\)/g, '').replace(/\(([+|])/g, '(').replace(/([+|])\)/g, ')').replace(/^[+|]|[+|]$/g, '').replace(/([+|])[+|]/g, '$1'); }
  return out.trim();
}

function kindLabel(spec) {
  if (spec.type === '表') return (spec.column ? `${spec.table}の${spec.column}` : `${spec.table}`) + (spec.sep ? ` を ${spec.sep} で` : '');
  if (spec.type === '一覧') return '選ぶ' + (spec.sep ? ` を ${spec.sep} で` : '');
  if (spec.exprTables) return `式（${spec.exprTables.join('・')}）`;
  return spec.type + (spec.sep && spec.type !== '文' ? ` を ${spec.sep} で` : '');
}

/** 欄の値を札で見せ、× で外し、＋ で候補から足す（一つだけの欄は「選ぶ」で置き換える）。 */
function pickerControl(tb, h, spec, raw, setValue) {
  const cands = candidates(ws.model, tb, h, spec);
  const label = new Map(cands.map(c => [c.value, c.label]));
  const known = new Set(cands.map(c => c.value));
  const toks = spec.type === '式' ? [] : tokens(spec, raw);
  const box = el('div', { class: 'chips picks' });
  const multi = !!spec.sep && spec.type !== '式';
  // 式：語ごとに札を出し、× でその語を外す（前後の + | も一緒に）
  if (spec.type === '式') for (const m of raw.matchAll(/!?[^+|!()]+/g)) {
    const text = m[0].trim(); if (!text) continue;
    const word = text.replace(/^!/, '').split(/[<>=:]/)[0];
    box.append(el('span', { class: 'chip tok' },
      el('button', { class: 'go', title: '飛ぶ', onclick: () => jumpTo(spec, word), text: text + (label.get(word) ? ' ' + label.get(word) : '') }),
      el('button', { class: 'x', title: '外す', onclick: () => setValue(removeAtom(raw, m.index, m.index + m[0].length)), text: '×' })));
  }
  // 比：数を書いた語があれば、数のない語は 10 として割合を出す（シムと同じ読み方）
  const num = x => x.value !== null && /^\d+(\.\d+)?$/.test(x.value) ? Number(x.value) : null;
  const anyNum = spec.ratio && toks.some(x => num(x) !== null);
  const wsum = anyNum ? toks.reduce((a, x) => a + (num(x) ?? 10), 0) : 0;
  for (const tk of toks) {
    const bad = spec.strict && known.size && checkCell(ws.model, tb, h, spec, tk.text).length > 0;
    const lab = label.get(tk.text) || label.get(tk.word);
    const chip = el('span', { class: 'chip tok' + (bad ? ' bad' : '') },
      el('button', { class: 'go', title: '飛ぶ', onclick: () => jumpTo(spec, tk.word), text: (spec.ratio ? tk.word : tk.text) + (lab && lab !== tk.text && lab !== tk.word ? ' ' + lab : '') }),
      spec.ratio ? (() => {
        // 比率の数：その場で直せる（空にすると数なし）
        const inp = el('input', { class: 'ratio', inputmode: 'decimal', placeholder: anyNum ? '10' : '数', title: '比率（大ざっぱでよい）' });
        inp.value = tk.value ?? '';
        inp.addEventListener('change', () => { const v = inp.value.trim(); setValue(joinTokens(spec, toks.map(x => x === tk ? (v ? `${x.word}:${v}` : x.word) : x.text))); });
        return el('span', { class: 'ratiobox' }, inp, anyNum ? el('small', { text: `${Math.round(100 * (num(tk) ?? 10) / Math.max(1e-9, wsum))}%` }) : null);
      })() : null,
      multi ? el('button', { class: 'x', title: '外す', onclick: () => setValue(joinTokens(spec, toks.filter(x => x !== tk).map(x => x.text))), text: '×' }) : null);
    box.append(chip);
  }
  const add = word => {
    if (spec.type === '式') { setValue(raw ? raw + '+' + word : word); return; }
    if (multi) setValue(joinTokens(spec, [...toks.map(x => x.text), word]));
    else setValue(word);
  };
  const have = new Set(toks.map(x => x.word));
  // この列でほかの行がもう使っている語（「Bow の行で使っている」）。二つ名のように、まだ行のない語を探すときに
  const usedIn = new Map();
  if (spec.type !== '式' && spec.type !== '旗') {
    const ci = col(tb.t, h);
    for (const r of rows(tb.t)) {
      if (r.key === ui.key) continue;
      for (const x of tokens(spec, r.cells[ci] ?? '')) for (const w of new Set([x.word, x.text])) { if (!usedIn.has(w)) usedIn.set(w, []); usedIn.get(w).push(r.key); }
    }
  }
  const mark = c => {
    const u = usedIn.get(c.value);
    if (!u) return c;
    const where = u.length > 3 ? `${u.slice(0, 3).join('・')} ほか${u.length - 3}行` : u.join('・');
    return { ...c, desc: `もう使っている：${where}の行` + (c.desc ? '　' + c.desc : ''), used: true };
  };
  box.append(el('button', { class: 'chip add', onclick: () => openPicker(`${h}：${kindLabel(spec)}`, (multi ? cands.filter(c => !have.has(tokens(spec, c.value)[0]?.word ?? c.value)) : cands).map(mark), spec, add), text: multi || spec.type === '式' ? '＋ 足す' : '選ぶ' }));
  if (!multi && toks.length && spec.type !== '旗') box.append(el('button', { class: 'chip', onclick: () => setValue(''), text: '空にする' }));
  return box;
}

function jumpTo(spec, word) {
  if (spec.type === '表' && !spec.column) {
    const tb = ws.model.tableByName(spec.table);
    const l = tb && rows(tb.t).find(r => (r.cells[keyColumn(tb.t)] ?? '').trim() === word);
    if (l) go(tb.path, l.key);
  } else if (spec.type === '文id') {
    const r = ws.model.tx.get(word)?.[0];
    if (r) go(r.path, r.key);
  }
}

/** 候補の一覧を開く。値つき（Wolf:3）の欄は、値の欄も出す。 */
function openPicker(title, cands, spec, onPick) {
  const dlg = $('dlg-pick');
  $('pick-title').textContent = title;
  const q = $('pick-q');
  const val = $('pick-val');
  $('pick-val-row').hidden = !(spec.withValue || spec.head);
  val.value = '';
  q.value = '';
  const list = $('pick-list');
  const draw = () => {
    const s = q.value.trim().toLowerCase();
    const hits = cands.filter(c => !s || c.value.toLowerCase().includes(s) || c.label.toLowerCase().includes(s) || c.desc.toLowerCase().includes(s)).slice(0, 300);
    list.replaceChildren(...hits.map(c => el('button', { class: 'cand' + (c.used ? ' used' : ''), onclick: ev => {
      ev.preventDefault();
      const tail = val.value.trim();
      const v = (spec.withValue || spec.head) && tail ? (spec.head && /^[:+\-\/x@.]/.test(tail) ? c.value + tail : `${c.value}${spec.valueSep}${tail}`) : c.value;
      dlg.close(); onPick(v);
    } }, el('b', { text: c.value }), c.label ? el('span', { text: c.label }) : null, c.desc ? el('small', { text: c.desc }) : null)));
    // 候補にない語も足せる（まだ表にない語。赤くなるので宿題にできる）
    const raw = q.value.trim();
    if (raw && !cands.some(c => c.value === raw)) list.prepend(el('button', { class: 'cand free', onclick: ev => {
      ev.preventDefault();
      const tail = val.value.trim();
      const v = (spec.withValue || spec.head) && tail ? (spec.head && /^[:+\-\/x@.]/.test(tail) ? raw + tail : `${raw}${spec.valueSep}${tail}`) : raw;
      dlg.close(); onPick(v);
    } }, el('b', { text: `「${raw}」を足す` }), el('small', { text: '候補にない語（まだ表にない。赤くなるので、宿題にできる）' })));
    else if (!hits.length) list.replaceChildren(el('div', { class: 'hint', text: s ? '合う候補がない' : '候補がない（手で書く）' }));
  };
  q.oninput = draw;
  draw();
  dlg.showModal();
  setTimeout(() => q.focus(), 50);
}

/** コードの使い所一つ：ファイル:行（関数）と、同じ所で一緒に出る文（問いが先）。 */
function codeUse(c) {
  if (typeof c === 'string') return el('div', { class: 'code', text: c });
  const asks = c.with.filter(x => /\.(ask|q|title|head)\d*$/.test(x) || x.includes('.ask'));
  const others = c.with.filter(x => !asks.includes(x));
  const link = x => {
    const r = ws.model.tx.get(x)?.[0];
    const t = ws.model.txText(x);
    return el('button', { class: 'withtx', onclick: () => r && go(r.path, r.key) }, el('span', { class: 'wid', text: x }), t ? el('span', { text: '「' + t + '」' }) : null);
  };
  return el('div', { class: 'codeuse' },
    el('div', { class: 'code', text: `${c.at}${c.fn ? '（' + c.fn + '）' : ''}` }),
    asks.length ? el('div', { class: 'withgroup' }, el('small', { text: '一緒に出る問い' }), asks.map(link)) : null,
    others.length ? el('details', { class: 'withgroup' }, el('summary', { text: `同じ所のほかの文（${others.length}）` }), others.map(link)) : null);
}

function refChip(r) {
  const tg = ws.model.targets(r);
  return el('button', { class: 'chip ' + (tg.length ? 'ref' : 'bad'), onclick: () => tg.length && go(tg[0].path, tg[0].key), text: (r.type === 'tx' ? '→ ' : '→ ') + r.target + (tg.length > 1 ? `（${tg.length}）` : '') });
}

/** 文の読み：差し込みと参照に色を付け、触れると説明・飛び先。見本の文も。 */
function renderReading(tb, l, text) {
  const slot = document.getElementById('reading-slot');
  if (!slot) return;
  const values = cellsByName(tb.t, l);
  const kinds = argKinds(values.args);
  const memo = values.memo ?? '';
  const reading = el('div', { class: 'reading' });
  const info = el('div', { class: 'holeinfo' });
  // triggers の #id
  if (tb.kind === 'triggers' && text.startsWith('#')) {
    const r = { target: text.slice(1).trim(), type: 'tx' };
    const tg = ws.model.targets(r);
    reading.append(el('span', { class: 'ref', onclick: () => tg.length && go(tg[0].path, tg[0].key), text }));
    const t2 = ws.model.txText(r.target);
    if (t2 != null) reading.append(el('div', { class: 'hint', text: '→ ' + t2 }));
  } else {
    let i = 0;
    const pieces = [];
    const rx = /(\{\{|\}\})|(\{[^{}]*\})|(\[[^\]]*\])/g;
    for (const m of text.matchAll(rx)) {
      if (m.index > i) pieces.push(document.createTextNode(text.slice(i, m.index)));
      const s = m[0];
      if (m[1]) pieces.push(document.createTextNode(s[0]));
      else if (m[2]) {
        const h = s.slice(1, -1);
        if (h.startsWith('>')) {
          const tg = ws.model.targets({ target: h.slice(1), type: 'tx' });
          pieces.push(el('span', { class: 'ref', onclick: () => tg.length && go(tg[0].path, tg[0].key), text: s }));
        } else {
          const name = h.split(':')[0];
          const ok = tb.kind !== 'tx' || name in kinds;
          pieces.push(el('span', { class: 'hole' + (ok ? '' : ' bad'), onclick: () => { info.textContent = holeInfo(h, kinds, memo, ok); }, text: s }));
        }
      } else pieces.push(el('span', { class: 'cmd', text: s }));
      i = m.index + s.length;
    }
    if (i < text.length) pieces.push(document.createTextNode(text.slice(i)));
    reading.append(...pieces);
  }
  const kids = [el('h3', { text: '読み（色の所を触ると説明・飛び先）' }), reading, info];
  // 差し込みの一覧
  if (tb.kind === 'tx' && Object.keys(kinds).length) kids.push(el('div', { class: 'chips' }, Object.entries(kinds).map(([n, k]) => el('span', { class: 'badge', text: `{${n}} ${kindWord(k)}` }))));
  // 中身が別の文（memo の「v＝(… ? 〔id〕 : 〔id〕)」）の差し込みは、その文へ飛べる
  const alts = tb.kind === 'tx' ? holeAlts(memo, Object.keys(kinds)) : new Map();
  // 中身が表の行から来る差し込み（samples.tsv の出どころ 表:T.列）：その行の一覧。押すと飛ぶ
  if (tb.kind === 'tx') {
    if (ws.model.__srcOf === undefined) ws.model.__srcOf = sourceOf(ws.model);
    const rid = (l.cells[0] ?? '').trim();
    for (const n of Object.keys(kinds)) {
      if (alts.has(n)) continue;
      const src = ws.model.__srcOf(n, rid);
      const rs = sourceRows(ws.model, src);
      if (!rs.length) continue;
      const shown = rs.slice(0, 40);
      kids.push(el('details', { class: 'srcrows', 'data-keep': 'src:' + n },
        el('summary', { text: `{${n}} の中身の行：${src.slice(2)}（${rs.length}）` }),
        el('div', { class: 'chips' }, shown.map(r => el('button', { class: 'chip', title: r.label, onclick: () => go(r.path, r.key), text: `${r.label.includes('.') ? r.label.split('.').slice(-2, -1)[0] : r.label}：${r.text ? r.text.slice(0, 24) + (r.text.length > 24 ? '…' : '') : '（空）'}` })),
          rs.length > shown.length ? el('span', { class: 'hint', text: `ほか ${rs.length - shown.length}` }) : null)));
    }
  }
  // 2026-12-19 esan：同じ差し込みを使うほかの文へ（検索の字を打たずに）
  if (tb.kind === 'tx' || tb.kind === 'triggers') {
    const rid = (l.cells[0] ?? '').trim();
    for (const n of Object.keys(kinds)) {
      const us = usersFor(holeUsersOf(), n).filter(u => !(u.path === tb.path && u.key === l.key));
      if (us.length) kids.push(userBox(`{${n}} を使うほかの文`, us, 'use:' + n));
    }
  }
  for (const [n, a] of alts) kids.push(el('div', { class: 'chips' }, el('span', { class: 'hint', text: `{${n}} の中身：` }),
    a.ids.map(x => { const tg = ws.model.targets({ target: x, type: 'tx' }); return el('button', { class: 'chip', onclick: () => tg.length && go(tg[0].path, tg[0].key), text: ws.model.txText(x) ?? x }); }),
    a.empty ? el('span', { class: 'hint', text: 'または空' }) : null));
  const box = el('div', { class: 'box' }, ...kids);
  const out = [box];
  if (tb.kind === 'tx') {
    const id = (l.cells[0] ?? '').trim();
    const pcText = !id.endsWith('.pc') ? ws.model.txText(id + '.pc') : null;
    if (ws.model.__sampleFor === undefined) ws.model.__sampleFor = sampleSource(ws.model);
    const base = { lookup: x => ws.model.txText(x), me: ws.model.txText('ui.quest.who.me') ?? '自分', sampleFor: ws.model.__sampleFor };
    // 中身が別の文の差し込みは、その文の見本を見本の値にする
    const altPool = new Map();
    for (const [n, a] of alts) {
      const vals = [];
      for (const x of a.ids) {
        const hit = ws.model.tx.get(x)?.[0];
        const row = hit && ws.model.line(hit.path, hit.key);
        if (!row) continue;
        const rv = cellsByName(ws.model.table(hit.path).t, row);
        for (const s2 of samples(unescapeCell(rv.text ?? ''), rv.args, base).slice(0, 2)) vals.push(s2.text);
      }
      if (a.empty) vals.push('');
      if (vals.length) altPool.set(n, [...new Set(vals)]);
    }
    const sampleFor = k => altPool.get(k) ?? ws.model.__sampleFor(k, id);
    const ss = samples(text, values.args, { ...base, pcText, sampleFor });
    out.push(el('div', { class: 'box samples' }, el('h3', { text: '見本の文' }), ss.map(s => el('div', { class: s.me ? 'me' : '', text: s.text })),
      ss.missing.length ? el('div', { class: 'hint', text: `見本なし：${ss.missing.map(x => '{' + x + '}').join('・')}（data/editor/samples.tsv に足すと本物の値になる）` }) : null));
    const live = checkRow(ws.model, tb, { ...l, cells: l.cells.map((c, i) => tb.t.header[i] === 'text' ? escapeCell(text) : c) }).filter(p => p.col === 'text');
    if (live.length) out.push(el('div', { class: 'box probs' }, el('h3', { text: 'いま書いている文の誤り' }), live.map(p => el('div', { class: p.level, text: '× ' + p.msg }))));
  }
  slot.replaceChildren(...out);
}

function holeUsersOf() {
  if (ws.model.__users === undefined) ws.model.__users = holeUsers(ws.model);
  return ws.model.__users;
}

/** 文の行の一覧（押すとその行へ）。多ければ畳む。 */
function userBox(title, us, keep) {
  const shown = us.slice(0, 40);
  const chip = u => {
    const t = ws.model.txText(u.id) ?? '';
    return el('button', { class: 'chip', title: u.id, onclick: () => go(u.path, u.key), text: `${u.id}：${t.slice(0, 20)}${t.length > 20 ? '…' : ''}` });
  };
  return el('details', { class: 'srcrows', 'data-keep': keep },
    el('summary', { text: `${title}（${us.length}）` }),
    el('div', { class: 'chips' }, shown.map(chip), us.length > shown.length ? el('span', { class: 'hint', text: `ほか ${us.length - shown.length}` }) : null));
}

/** 表の行（または、その行の名前・説明の文の行）の値を差し込む文：samples.tsv の「表:T.列」から。 */
function valueUsers(tb, l, id) {
  if (ws.model.__holeSrc === undefined) ws.model.__holeSrc = holeSources(ws.model);
  let tname = tb.name, col = null;
  if (tb.kind === 'tx') {
    const owner = ws.model.textOwner?.get(id);
    if (!owner) return [];
    tname = ws.model.table(owner.path).name; col = owner.col;
  }
  const out = [];
  for (const s of ws.model.__holeSrc.get(tname) ?? []) {
    if (col && s.col !== col) continue;
    const us = usersFor(holeUsersOf(), s.name, s.only);
    if (us.length) out.push(userBox(`この表の「${s.col}」を {${s.name}} に差し込む文`, us, 'val:' + s.name + '|' + s.only));
  }
  return out;
}

/** memo の「名＝(条件 ? 〔id〕 : 〔id〕)」から、差し込みごとの中身の文の id を拾う：名 → { ids, empty }。 */
export function holeAlts(memo, names) {
  const out = new Map();
  for (const n of names) {
    const m = memo.match(new RegExp(`(?:^|[、：\\s])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}＝(.*?)(?=、[A-Za-z_0-9]+＝|（出どころ|$)`));
    if (!m) continue;
    const ids = [...m[1].matchAll(/〔([^〕]+)〕/g)].map(x => x[1]);
    if (!ids.length) continue;
    out.set(n, { ids: [...new Set(ids)], empty: /""/.test(m[1]) });
  }
  return out;
}

function kindWord(k) { return { person: '人', num: '数', town: '町', str: '語' }[k] ?? k; }

function holeInfo(h, kinds, memo, ok) {
  const [name, mod] = h.split(':');
  if (!ok) return `{${name}} は args にない。使える差し込み：${Object.keys(kinds).map(k => '{' + k + '}').join('・') || 'なし'}`;
  let s = `{${name}}：${kindWord(kinds[name] ?? 'str')}`;
  if (mod) {
    if (/^[ぁ-ゖ]{1,2}$/.test(mod)) s += `。助詞つき：他人なら「名${mod}」、主人公なら${'はがも'.includes(mod) && mod.length === 1 ? '何も出ない' : '「自分' + mod + '」'}`;
    else if (mod.includes('|')) s += '。見えている性で選ぶ：男|女|どちらでもない';
    else s += `。書き方 :${mod}`;
  }
  const m = memo.match(new RegExp(`${name}＝([^、。]*)`));
  if (m) s += `。memo：${m[1]}`;
  return s;
}

// ───────── 直す ─────────

async function saveEdit(tb, l, mine) {
  const base = cellsByName(tb.t, l);
  if (sameValues(base, mine)) return;
  // キーの欄（二つ名のスキルなど）を変えると行の鍵が変わるので、同じ並びの行を開いたままにする
  const ri = rows(tb.t).indexOf(l);
  await ws.edit({ path: tb.path, key: editKey(l), base, mine });
  const nl = ri >= 0 ? rows(ws.model.table(tb.path).t)[ri] : null;
  if (nl && ui.path === tb.path && ui.key === l.key && nl.key !== l.key) {
    ui.key = nl.key;
    history.replaceState(null, '', '#' + new URLSearchParams({ t: tb.path, k: nl.key }).toString());
  }
  afterEdit();
}

/** 行を複製する：どの列もそのまま写し、すぐ下に置く。文面の列（text・文）の頭に「copy:」を付ける。 */
/** act_sources の一覧の上：「対象で見る」。 */
function fxBar(tb) {
  const as = tb;
  const pick = () => openPicker('対象で見る：タグを選ぶ', candidates(ws.model, as, '対象', ws.model.spec(as, '対象')), {}, tag => { ui.fxTag = tag; renderRows(); });
  return el('div', { class: 'fxbar' },
    el('button', { class: ui.fxTag ? 'sel' : '', onclick: pick, text: ui.fxTag ? `対象：${nmOf(ui.fxTag)}` : '対象で見る' }),
    ui.fxTag ? el('button', { onclick: () => { ui.fxTag = null; renderRows(); }, text: 'やめる' }) : null);
}

/** 選んだタグ × すべての作用：結果（reactions）と、それを加える行い。結果のない作用はその場で書ける。 */
function fxMatrix(tag) {
  const rt = ws.model.tableByName('reactions'), at = ws.model.tableByName('acts'), as = ws.model.tableByName('act_sources');
  if (!rt || !at) return null;
  const all = rows(rt.t).map(l => ({ l, v: cellsByName(rt.t, l) })).filter(x => x.v['タグ'] === tag);
  const ex = ws.model.tableByName('exceptions');
  const exRows = ex ? rows(ex.t).map(l => ({ l, v: cellsByName(ex.t, l) })).filter(x => x.v['タグ'] === tag) : [];
  const actKeys = rows(at.t).map(l => (l.cells[0] ?? '').trim()).filter(Boolean);
  const done = actKeys.filter(a => all.some(x => x.v['作用'] === a)).length;
  const lines = actKeys.map(a => {
    const rs = all.filter(x => x.v['作用'] === a);
    const srcs = as ? rows(as.t).filter(l => { const v = cellsByName(as.t, l); return actsOf(v['作用']).some(x => x.act === a) && (v['対象'] ?? '').split('|').map(x => x.trim()).includes(tag); }) : [];
    const right = rs.length
      ? el('div', {}, rs.map(x => el('button', { class: 'go fx', onclick: () => go(rt.path, x.l.key) }, `${x.v['下限'] ? x.v['下限'] + '以上：' : ''}${x.v['結果'] || '（結果なし）'}`,
          (() => { const tx = ws.model.rowText(rt, x.l, 'text'); return tx ? el('div', { class: 'hint', text: tx }) : null; })())))
      : el('details', {}, el('summary', { text: 'まだ（書く）' }), comboEditor(tag, a, '並', null, null));
    return el('div', { class: 'fxrow' + (rs.length ? '' : ' none') },
      el('div', {}, el('b', { text: nmOf(a) }),
        srcs.length ? el('div', { class: 'hint' }, srcs.map(l => el('a', { href: '#', onclick: ev => { ev.preventDefault(); go(as.path, l.key); }, text: (ws.model.rowText(as, l, 'name') || l.key) + ' ' }))) : null),
      right);
  });
  return el('div', { class: 'box fxmatrix' },
    el('h3', { text: `${nmOf(tag)}：作用 ${actKeys.length} のうち ${done} に結果あり` }),
    exRows.length ? el('div', { class: 'hint', text: '表C（決まった行い × このタグ）：' + exRows.map(x => `${x.v['コマンド']} → ${x.v['結果'] || '（結果なし）'}`).join('・') }) : null,
    el('div', { class: 'hint', text: '左＝作用（その下はこのタグを対象に持つ行い）、右＝結果（reactions）。下の一覧は、このタグを対象に持つ行いだけ' }),
    lines);
}

// ───────── 行列表：行い × 対象 → 結果（reactions）をこの場で書く ─────────

const nmOf = k => ws.model.keyLabels?.get(k) ? `${k} ${ws.model.keyLabels.get(k)}` : k;

/** 行いの行の「この行いで起きること」：対象 × 作用ごとに結果と一言を書ける。 */
function fxBox(tb, l, values) {
  const acts = actsOf(values['作用']);
  const targets = (values['対象'] ?? '').split('|').map(x => x.trim()).filter(Boolean);
  const fx = effectsOf(ws.model, tb, l);
  const items = [];
  // 表C（決まった行い × タグ）は先に、読むだけ
  for (const e of fx.filter(e => e.via === 'exceptions'))
    items.push(el('button', { class: 'go fx', onclick: () => go(e.tb.path, e.l.key) }, el('span', { class: 'badge', text: '表C' }), ` ${nmOf(e.tag)} → ${e.result || '（結果なし）'}`));
  const exTags = new Set(fx.filter(e => e.via === 'exceptions').map(e => e.tag));
  // 対象のある行い：対象 × 作用をすべて（まだのものも）。対象のない行い：結果のある組と、足した組
  const combos = [];
  if (targets.length) { for (const tag of targets) if (!exTags.has(tag)) for (const a of acts) combos.push({ tag, ...a }); }
  else for (const e of fx.filter(e => e.via === 'reactions')) combos.push({ tag: e.tag, act: e.act, str: e.str });
  for (const c of ui.fxExtra?.[tb.path + '\n' + l.key] ?? []) if (!combos.some(x => x.tag === c.tag && x.act === c.act)) combos.push(c);
  for (const c of combos) items.push(comboEditor(c.tag, c.act, c.str, tb, l));
  const head = `この行いで起きること（${combos.length + exTags.size}）`;
  const hint = el('div', { class: 'hint', text: targets.length
    ? '対象 × 作用ごとの結果（reactions）。ここで書くと reactions の行が直る・できる。結果は行いでなく「タグ × 作用」に付くので、同じ組を使うほかの行いにも効く'
    : '作用が当たった相手・場が、そのタグを持っていたときの結果。「タグを足して書く」で新しい組も書ける' });
  const add = el('button', { onclick: () => openPicker('タグを選ぶ（この行いが当たったときの結果を書く）', (() => { const as = ws.model.tableByName('act_sources'); return candidates(ws.model, as, '対象', ws.model.spec(as, '対象')); })(), {}, tag => {
    const a = acts[0];
    const k = tb.path + '\n' + l.key;
    ui.fxExtra = ui.fxExtra ?? {};
    (ui.fxExtra[k] = ui.fxExtra[k] ?? []).push({ tag, act: a.act, str: a.str });
    renderDetail();
  }), text: '＋ タグを足して書く' });
  const kidsFx = [hint, ...items, targets.length ? null : add];
  if (combos.length > 8) return el('details', { class: 'box fxbox', 'data-keep': 'fx' }, el('summary', { text: head }), ...kidsFx);
  return el('div', { class: 'box fxbox' }, el('h3', { text: head }), ...kidsFx);
}

/** 一つの組（タグ × 作用・強さ）の結果と一言の欄。 */
function comboEditor(tag, act, str, srcTb, srcL) {
  const rt = ws.model.tableByName('reactions');
  const r = reactionFor(ws.model, tag, act, str);
  const todo = r ? ws.model.todo(rt, r.l.key, '結果') : null;
  const res = el('input', { autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'まだ（書くと reactions に行ができる。例：外す:OilJar;付ける:Oil:2@相手の場）' });
  const pk = tag + '|' + act;
  ui.fxPending = ui.fxPending ?? {};
  const pending = ui.fxPending[pk];
  res.value = pending ?? (todo ? todo.value : r?.v['結果'] ?? '');
  const txId = r ? `reactions.${r.l.key}.text` : null;
  const say = el('input', { autocomplete: 'off', placeholder: '出る一言（PC に見える。なくてよい）' });
  say.value = txId ? ws.model.txText(txId) ?? '' : '';
  const spec = ws.model.spec(rt, '結果');
  const bad = spec && pending != null ? checkCell(ws.model, rt, '結果', spec, pending) : [];
  res.addEventListener('change', () => {
    const v = res.value.trim();
    // 赤い結果は表に入れず、ここに置いておく（宿題にするか、書き直す）
    if (v && spec && checkCell(ws.model, rt, '結果', spec, v).length) { ui.fxPending[pk] = v; afterEdit(); return; }
    delete ui.fxPending[pk];
    // 宿題の組に正しい結果を書いたら、宿題は済み
    (todo ? dropTodo(rt, r.l.key, '結果') : Promise.resolve()).then(() => setReaction(tag, act, str, { 結果: v }));
  });
  say.addEventListener('change', () => setReaction(tag, act, str, { text: say.value.trim() }));
  const others = r ? sourcesOf(ws.model, r.l).filter(x => !(srcTb && x.tb === srcTb && x.l.key === srcL.key)) : [];
  return el('div', { class: 'combo' + (r ? '' : ' empty') + (todo ? ' todo' : '') },
    el('div', { class: 'combohead' },
      el('span', { class: 'badge', text: '表B' }), ` ${nmOf(tag)} × ${nmOf(act)}（${str}）`,
      r ? el('button', { class: 'small', onclick: () => go(rt.path, r.l.key), text: r.l.key + ' へ' }) : el('span', { class: 'hint', text: '　まだ' }),
      todo ? el('span', { class: 'badge todo', text: '宿題' }) : null),
    res,
    ...bad.map(m => el('div', { class: 'cellerr', text: '× ' + m })),
    bad.length ? el('button', { class: 'todo-make', onclick: () => { delete ui.fxPending[pk]; reactionTodo(tag, act, str, pending); }, text: '宿題にする（この結果はエディタだけに置く）' }) : null,
    todo ? el('div', { class: 'hint', text: `宿題（ゲームの値：${r.v['結果'] || '空'}）。「${r.l.key} へ」で済ませる・消す` }) : null,
    say,
    others.length ? el('div', { class: 'hint', text: 'ほかに使う行い：' + others.map(x => (ws.model.rowText(x.tb, x.l, 'name') || x.l.key)).join('・') + '（直すとそちらも変わる）' }) : null);
}

/** reactions の行を（なければ作って）直す。change：{ 結果 } か { text }（一言＝line.tsv の reactions.<キー>.text）。 */
async function setReaction(tag, act, str, change) {
  const rt = ws.model.tableByName('reactions');
  let r = reactionFor(ws.model, tag, act, str);
  if (!r) {
    if (!(change['結果'] || change.text)) return;
    const used = new Set(rows(rt.t).map(x => x.key));
    let n = 0; while (used.has(`${tag}_${act}_${n}`)) n++;
    const key = `${tag}_${act}_${n}`;
    const mine = Object.fromEntries(rt.t.header.map(h => [h, '']));
    Object.assign(mine, { キー: key, タグ: tag, 作用: act, 結果: change['結果'] ?? '' });
    // 同じタグの行の後ろ（なければ表の終わり）
    const sameTag = rows(rt.t).filter(x => cellsByName(rt.t, x)['タグ'] === tag).at(-1);
    await ws.edit({ path: rt.path, key, base: null, mine, after: (sameTag ?? rows(rt.t).at(-1))?.key ?? null });
    r = reactionFor(ws.model, tag, act, str);
    if (!r) { afterEdit(); return; }
  } else if ('結果' in change && change['結果'] !== (r.v['結果'] ?? '')) {
    const base = cellsByName(rt.t, r.l);
    await ws.edit({ path: rt.path, key: editKey(r.l), base, mine: { ...base, 結果: change['結果'] } });
    r = reactionFor(ws.model, tag, act, str);
  }
  if ('text' in change) await setTxText(`reactions.${r.l.key}.text`, change.text, '戦いで作用がタグに反応したときの一言（PC に見える）。');
  afterEdit();
}

/** 文の表（line.tsv など、textcols が指す所）の一行を直す・作る。 */
async function setTxText(id, text, memo) {
  const hit = ws.model.tx.get(id)?.[0];
  if (hit) {
    const tb = ws.model.table(hit.path), l = ws.model.line(hit.path, hit.key);
    const base = cellsByName(tb.t, l);
    if ((base.text ?? '') === escapeCell(text)) return;
    await ws.edit({ path: tb.path, key: editKey(l), base, mine: { ...base, text: escapeCell(text) } });
    return;
  }
  if (!text) return;
  const prefix = id.split('.')[0] + '.';
  const tb = ws.model.list().find(x => x.kind === 'tx' && rows(x.t).some(r => (r.cells[0] ?? '').startsWith(prefix)));
  if (!tb) return;
  const last = rows(tb.t).filter(r => (r.cells[0] ?? '').startsWith(prefix)).at(-1);
  const mine = Object.fromEntries(tb.t.header.map(h => [h, '']));
  Object.assign(mine, { id, text: escapeCell(text), state: '仮', memo });
  await ws.edit({ path: tb.path, key: id, base: null, mine, after: last?.key ?? null });
}

/** 結果が赤いとき：reactions の行は（なければ空の結果で）作り、書いた結果は宿題に。 */
async function reactionTodo(tag, act, str, value) {
  const rt = ws.model.tableByName('reactions');
  let r = reactionFor(ws.model, tag, act, str);
  if (!r) {   // 空の結果では作られないので、ここで作る
    const used = new Set(rows(rt.t).map(x => x.key));
    let n = 0; while (used.has(`${tag}_${act}_${n}`)) n++;
    const key = `${tag}_${act}_${n}`;
    const mine = Object.fromEntries(rt.t.header.map(h => [h, '']));
    Object.assign(mine, { キー: key, タグ: tag, 作用: act });
    await ws.edit({ path: rt.path, key, base: null, mine, after: rows(rt.t).at(-1)?.key ?? null });
    r = reactionFor(ws.model, tag, act, str);
  }
  const t2 = ws.model.tableByName('reactions');
  await addTodo(t2, r.l.key, '結果', value, r.v['結果'] ?? '');
  afterEdit();
  toast('宿題にした');
}

/** 宿題の表に一行足す（欄は変えない）。 */
async function addTodo(tb, rowKey, h, value, gameValue) {
  const td = ws.model.todoTable();
  if (!td) { alert('宿題の表（data/editor/todo.tsv）がまだない。「取ってくる」をしてから'); return false; }
  const key = todoId(tb.name, rowKey, h);
  const mine = Object.fromEntries(td.t.header.map(c => [c, '']));
  Object.assign(mine, { キー: key, 表: tb.name, 行: rowKey, 欄: h, 値: value, ゲームの値: gameValue, 日付: today() });
  await ws.edit({ path: td.path, key, base: null, mine, after: rows(td.t).at(-1)?.key ?? null });
  return true;
}

/** 宿題の枠：書きたい値（直せる）・ゲームの値・宿題の行へ・済ませる・消す。 */
function todoBox(tb, l, h, spec, todo, raw) {
  const td = ws.model.todoTable();
  return el('div', { class: 'todobox' },
    el('div', { class: 'todolab', text: '宿題あり：この欄はエディタだけの値を出している（下の札・手書きで直すと宿題の値が直る）' }),
    todo.memo ? el('div', { class: 'hint', text: 'メモ：' + todo.memo }) : null,
    el('div', { class: 'hint', text: `ゲームが読む値：${raw || '（空）'}（読める語だけ。全部読めるようになると宿題は自動で済む）` }),
    el('div', { class: 'todoacts' },
      el('button', { onclick: () => go(td.path, todo.line.key), text: '宿題の行を見る' }),
      el('button', { class: 'warn', onclick: () => dropTodo(tb, l.key, h), text: '宿題を消す（ゲームの値に戻す）' })));
}

/** ゲームに入れられる部分：区切りのある欄は読める語だけ、一つの値の欄は fallback（元の値）。 */
function readablePart(tb, h, spec, v, fallback) {
  if (!spec) return fallback;
  if (!checkCell(ws.model, tb, h, spec, v).length) return v;
  if (!spec.sep || spec.type === '式') return fallback;
  return joinTokens(spec, tokens(spec, v).filter(tk => !checkCell(ws.model, tb, h, spec, tk.text).length).map(tk => tk.text));
}

/** 宿題のある欄を直した：全部読めるなら欄に入れて宿題は済み。まだなら宿題の値を直し、ゲームの値は読める語だけに。 */
async function applyTodo(tb, l, h, spec, v) {
  const todo = ws.model.todo(tb, l.key, h);
  if (!todo) return;
  if (spec && !checkCell(ws.model, tb, h, spec, v).length) {
    await dropTodo(tb, l.key, h);
    const t2 = ws.model.table(tb.path), nl = ws.model.line(tb.path, l.key);
    if (nl) await saveEdit(t2, nl, { ...cellsByName(t2.t, nl), [h]: v });
    toast('宿題が済んだ（全部ゲームが読める）');
    return;
  }
  const cur0 = cellsByName(tb.t, ws.model.line(tb.path, l.key) ?? l)[h] ?? '';
  const game0 = readablePart(tb, h, spec, v, cur0);
  await setTodo(tb, l.key, h, { 値: v, ゲームの値: game0 });
  const t2 = ws.model.table(tb.path), nl = ws.model.line(tb.path, l.key);
  const cur = nl ? cellsByName(t2.t, nl)[h] ?? '' : '';
  const game = readablePart(t2, h, spec, v, cur);
  if (nl && game !== cur) await saveEdit(t2, nl, { ...cellsByName(t2.t, nl), [h]: game });
}

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** 赤い値を宿題にする：宿題の表に一行足し、欄はゲームの値に戻す。 */
async function makeTodo(tb, l, h, value, gameValue) {
  const td = ws.model.todoTable();
  if (!td) { alert('宿題の表（data/editor/todo.tsv）がまだ main にない。それを足す PR をマージしてから「取ってくる」'); return; }
  const key = todoId(tb.name, l.key, h);
  const mine = Object.fromEntries(td.t.header.map(c => [c, '']));
  Object.assign(mine, { キー: key, 表: tb.name, 行: l.key, 欄: h, 値: value, ゲームの値: gameValue, 日付: today() });
  const last = rows(td.t).at(-1);
  await ws.edit({ path: td.path, key, base: null, mine, after: last?.key ?? null });
  const t2 = ws.model.table(tb.path), nl = ws.model.line(tb.path, l.key);
  if (nl) await saveEdit(t2, nl, { ...cellsByName(t2.t, nl), [h]: gameValue });
  else afterEdit();
  toast('宿題にした');
}

/** 宿題の行の値を直す。 */
async function setTodo(tb, key, h, change) {
  const td = ws.model.todoTable();
  const todo = ws.model.todo(tb, key, h);
  if (!td || !todo) return;
  const base = cellsByName(td.t, todo.line);
  await ws.edit({ path: td.path, key: editKey(todo.line), base, mine: { ...base, ...change } });
  afterEdit();
}

/** 宿題の行を消す。 */
async function dropTodo(tb, key, h) {
  const td = ws.model.todoTable();
  const todo = ws.model.todo(tb, key, h);
  if (!td || !todo) return;
  await ws.edit({ path: td.path, key: editKey(todo.line), base: cellsByName(td.t, todo.line), mine: null });
  afterEdit();
}

/** 宿題を済ませる：値を欄に入れ、宿題の行を消す。 */
async function finishTodo(tb, l, h) {
  const todo = ws.model.todo(tb, l.key, h);
  if (!todo) return;
  const value = todo.value;
  await dropTodo(tb, l.key, h);
  const t2 = ws.model.table(tb.path), nl = ws.model.line(tb.path, l.key);
  if (nl) await saveEdit(t2, nl, { ...cellsByName(t2.t, nl), [h]: value });
  toast('済ませた');
}

async function duplicateRow(tb, l) {
  const v = cellsByName(tb.t, l);
  const mine = { ...v };
  const textCol = ['text', '文'].find(h => h in mine);
  if (textCol) mine[textCol] = 'copy:' + (mine[textCol] ?? '');
  if ('state' in mine) mine.state = '仮';
  if ('weight' in mine) mine.weight = '';
  // 直しの鍵は表にない名前にする（すぐ下に入れると、同じ id の揺れの番号がずれるため）
  const key = `${l.key}~copy${Date.now().toString(36)}`;
  await ws.edit({ path: tb.path, key, base: null, mine, after: l.key });
  afterEdit();
  const nl = rows(ws.model.table(tb.path).t).find(r => r.ek === key);
  if (nl) go(tb.path, nl.key, true);
}

async function addRow(tb, l) {
  const id = prompt('新しい行の id（キー）', '');
  if (!id) return;
  const kc = tb.kind === 'data' ? keyColumn(tb.t) : 0;   // データの表は「キー」の列（names の 種類 のように最初の列でないことがある）
  if (rows(tb.t).some(r => (r.cells[kc] ?? '').trim() === id.trim())) { alert('その id はもうある。揺れなら、その行を開いて「行を複製」で'); return; }
  const mine = {};
  for (const h of tb.t.header) mine[h] = '';
  mine[tb.t.header[kc]] = id.trim();
  if ('state' in mine) mine.state = '仮';
  await ws.edit({ path: tb.path, key: id.trim(), base: null, mine, after: l.key });
  afterEdit();
  go(tb.path, id.trim(), true);
}

async function removeRow(tb, l) {
  if (!confirm(`${l.key} を消す？（送るまでは取り消せる）`)) return;
  await ws.edit({ path: tb.path, key: editKey(l), base: cellsByName(tb.t, l), mine: null });
  ui.key = null;
  afterEdit();
}

async function revert(edit) {
  await ws.revert(edit);
  afterEdit();
}

function afterEdit() {
  refreshProblems();
  renderStatus(); renderTables(); renderRows(); renderDetail();
}

// ───────── 取ってくる・送る ─────────

async function pull() {
  if (settings.local) {
    if (!ws.fs) { await resumeLocal(); return; }
    try {
      const r = await ws.readLocal();
      refreshProblems(); render();
      toast(r.changed ? `手元から ${r.changed} 個の表を読み直した` : '手元のファイルは変わっていない');
    } catch (e) { toast(e.message || String(e)); }
    return;
  }
  if (!settings.token) { openSettings(); return; }
  const b = $('btn-pull');
  b.disabled = true;
  try {
    const r = await ws.pull(gh(), (d, n) => { b.textContent = `${d}/${n}`; });
    refreshProblems();
    if (!ui.path) ui.path = ws.model.list()[0]?.path ?? null;
    readHash();
    render();
    toast(r.changed ? `${r.changed} 個の表が新しくなった` : 'main は変わっていない');
  } catch (e) {
    toast(e.message || String(e));
  } finally {
    b.disabled = false; b.textContent = '取ってくる';
  }
}

function openSend() {
  const list = $('send-list');
  const byPath = new Map();
  for (const e of ws.edits) { if (!byPath.has(e.path)) byPath.set(e.path, []); byPath.get(e.path).push(e); }
  list.replaceChildren(...[...byPath].map(([p, es]) => el('div', {}, `${ws.model.table(p)?.name ?? p}：`, es.map(e => (e.base === null ? '＋' : e.mine === null ? '－' : '') + e.key).join('、'))));
  const names = [...byPath.keys()].map(p => ws.model.table(p)?.name ?? p);
  $('send-msg').value = `表を直す（${ws.local ? '手元' : 'タブレット'}）：${names.join('・')} ${ws.edits.length} 行`;
  $('send-result').replaceChildren();
  $('send-go').disabled = false;
  $('dlg-send').showModal();
}

async function doSend() {
  const res = $('send-result');
  const go_ = $('send-go');
  if (!settings.token) { res.replaceChildren(el('div', { class: 'err', text: '設定でトークンを貼ってから' })); return; }
  if (!navigator.onLine) { res.replaceChildren(el('div', { class: 'err', text: '電波がない。直しはタブレットにしまってあるので、つながってからもう一度' })); return; }
  go_.disabled = true;
  res.replaceChildren(el('div', { text: '送っている…' }));
  try {
    const r = ws.local ? await ws.sendLocal(gh(), $('send-msg').value || '表を直す（手元）') : await ws.send(gh(), $('send-msg').value || '表を直す（タブレット）');
    refreshProblems();
    render();
    if (r.ok) res.replaceChildren(el('div', { class: 'ok', text: r.nothing ? '送るものがなかった' : ws.local ? `送った（${r.sha.slice(0, 7)}）。手元のファイルも main と同じ中身にしたので、pull.bat はそのまま通る。` : `送った（${r.sha.slice(0, 7)}）。家の PC では pull.bat で入る。` }));
    else if (r.conflicts) { $('dlg-send').close(); openConflicts(); }
    else if (r.errors) res.replaceChildren(el('div', { class: 'err', text: '誤りのある行があるので送らなかった：' }), ...r.errors.map(e => el('div', { class: 'err' }, el('a', { href: '#' + new URLSearchParams({ t: e.edit.path, k: e.edit.key }), text: e.edit.key }), '：' + e.msg)));
  } catch (e) {
    res.replaceChildren(el('div', { class: 'err', text: e.message || String(e) }));
  } finally {
    go_.disabled = false;
  }
}

function openConflicts() {
  const list = $('conflict-list');
  list.replaceChildren(...ws.conflicts.map(c => {
    const e = c.edit;
    const cols = new Set([...Object.keys(e.mine ?? {}), ...Object.keys(c.theirs ?? {})]);
    const diff = [...cols].filter(k => (e.mine?.[k] ?? '') !== (c.theirs?.[k] ?? ''));
    const side = (title, v) => el('div', { class: 'side' }, el('b', { text: title }), v === null ? '（行がない）' : diff.map(k => `${k}：${v[k] ?? ''}`).join('\n'));
    return el('div', { class: 'conflict' },
      el('div', { text: `${ws.model.table(e.path)?.name ?? e.path} › ${e.key}` }),
      side('自分の直し', e.mine), side('main の今', c.theirs),
      el('div', { class: 'actions' },
        el('button', { class: 'primary', onclick: async ev => { ev.preventDefault(); await ws.settle(c, 'mine'); afterEdit(); openConflicts(); }, text: '自分の直しにする' }),
        el('button', { onclick: async ev => { ev.preventDefault(); await ws.settle(c, 'theirs'); afterEdit(); openConflicts(); }, text: 'main の今にする' })));
  }));
  if (!ws.conflicts.length) list.replaceChildren(el('div', { class: 'hint', text: '食い違いはない' }));
  if (!$('dlg-conflicts').open) $('dlg-conflicts').showModal();
}

// ───────── 設定 ─────────

// ───────── 手元モード ─────────

async function pickLocal() {
  if (!LocalFs.supported()) { toast('このブラウザでは手元モードが使えない（PC の Chrome か Edge で開く）'); return; }
  let dir;
  try { dir = await window.showDirectoryPicker({ id: 'guild', mode: 'readwrite' }); } catch { return; }
  const lf = new LocalFs(dir);
  if (!(await lf.looksRight())) { toast('GuildSim/data がないフォルダだった。D:\\claude\\guild を選ぶ'); return; }
  await store.set('localdir', dir);
  settings.local = true;
  await store.set('settings', settings);
  $('dlg-settings').close();
  await openLocal(lf);
}

async function resumeLocal() {
  const dir = await store.get('localdir').catch(() => null);
  if (!dir) { await pickLocal(); return; }
  const lf = new LocalFs(dir);
  if (await lf.permitted(true)) await openLocal(lf);
  else toast('手元のフォルダを読む許しがもらえなかった');
}

async function openLocal(lf, quiet = false) {
  if (ui.inactive) return;
  ui.needLocal = false;
  const r = await ws.readLocal(lf);
  refreshProblems();
  if (!ui.path || !ws.model.table(ui.path)) ui.path = ws.model.list()[0]?.path ?? null;
  readHash();
  render();
  if (!quiet) toast(`手元（${lf.name}）を開いた。直すとすぐ保存するので、Unity で F5`);
  return r;
}

async function leaveLocal() {
  settings.local = false;
  await store.set('settings', settings);
  ws.leaveLocal();
  ui.needLocal = false;
  $('dlg-settings').close();
  render();
  toast('GitHub モードに戻した。「取ってくる」で main を読む');
}

/** 開いているタブは一つだけ：新しく開いたタブ（Unity から開いた時など）が前のタブに代わる。 */
function oneTab() {
  if (typeof BroadcastChannel === 'undefined') return;
  const ch = new BroadcastChannel('guild-editor');
  const me = Math.random().toString(36).slice(2);
  ch.onmessage = e => {
    if (e.data?.type !== 'hello' || e.data.me === me || ui.inactive) return;
    ui.inactive = true;
    ws.fs = null;
    document.body.append(el('div', { class: 'inactive' }, el('div', {},
      el('h2', { text: '別のタブで開いています' }),
      el('p', { text: '新しく開いたタブで直してください。このタブは閉じてかまいません（同じファイルに二つのタブで書かないように、ここでは直せなくしました）。' }),
      el('button', { onclick: () => location.reload(), text: 'このタブで直す' }))));
  };
  ch.postMessage({ type: 'hello', me });
}

function openSettings() {
  $('s-token').value = settings.token;
  $('s-repo').value = settings.repo;
  $('s-branch').value = settings.branch;
  $('s-confirm').checked = !!settings.confirm;
  $('s-local-state').textContent = !LocalFs.supported() ? 'このブラウザでは使えない（PC の Chrome・Edge で）' : ws.local ? `いまは手元モード（${ws.fs?.name ?? ''}）` : settings.local ? '手元モード（まだ開いていない）' : 'いまは GitHub モード';
  $('s-local-off').hidden = !settings.local;
  $('s-local-pick').hidden = !LocalFs.supported();
  $('dlg-settings').showModal();
}

async function saveSettings() {
  settings = { ...settings, token: $('s-token').value.trim(), repo: $('s-repo').value.trim() || 'nntesan/guild', branch: $('s-branch').value.trim() || 'main', confirm: $('s-confirm').checked };
  await store.set('settings', settings);
}

let toastTimer;
function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = el('div', { id: 'toast', style: 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:10px;z-index:9;max-width:90vw' }); document.body.append(t); }
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}

// 開発用：試験から中を見られるように
window.__guild = { ws, ui, go, renderRows };

start();
