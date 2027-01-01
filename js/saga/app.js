// 大河の年表の画面。中身は SagaWork（写しと下書き）と SagaModel（列・人・貴族）が持ち、ここは見せ方と操作だけ。
import * as store from '../store.js';
import { GitHub } from '../github.js';
import { SagaWork, EVENTS } from './work.js';
import { NOBLE, SagaModel, byYear, covers, cell, involves, lanesAt, reorder, sameYear, spans, until, when } from './model.js';
import { WHO, formatRoles, parseRoles } from './people.js';
import { BODY, VIEW, lensesOf, list, num, people, parseEvent } from './event.js';

const $ = id => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else if (k === 'value' || k === 'checked') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(9)) if (c !== null && c !== undefined && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
};

const FIRST = 0, LAST = 80;   // いつも並べる年の幅。外の年の出来事があれば広がる
const work = new SagaWork(store);
let model = new SagaModel(null);
let settings = {};
let ui = { hidden: [], people: [], top: null, big: false };   // 端末が覚える見せ方
let open = null;       // 開いている出来事のパス
let editing = false;
let fresh = null;      // まだ表題のない新しい出来事 { path, f }
let who = null;        // 詳細で押した人
let inactive = false;
let pushed = false;    // この画面から詳細を開いた（戻るボタンで年表に戻れる）

// ───────── 始まり ─────────

async function start() {
  await oneTab();
  settings = { repo: 'nntesan/guild', branch: 'main', ...((await store.get('settings')) ?? {}) };
  ui = { ...ui, ...((await store.get('saga.ui')) ?? {}) };
  try { await work.load(); }
  catch (e) {   // 下書きを読めないまま始めると、なくなったように見える
    document.body.append(el('div', { class: 'inactive' }, el('div', {}, el('h2', { text: '端末の下書きを読めなかった' }),
      el('p', { text: `下書きは消していません。開き直してください。（${e?.message || e}）` }), el('button', { onclick: () => location.reload(), text: '開き直す' }))));
    return;
  }
  work.onsave = renderSaved;
  model = new SagaModel(work.files());
  bind();
  readHash();
  render();
  if (ui.top !== null) scrollToYear(ui.top);
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (work.snapshot && settings.token && navigator.onLine && !editing) pull(true);
}

/** 開いているタブは一つだけ。前のタブは下書きをしまってから手を引く。 */
async function oneTab() {
  if (typeof BroadcastChannel === 'undefined') return;
  const ch = new BroadcastChannel('guild-saga');
  const me = Math.random().toString(36).slice(2);
  ch.onmessage = async e => {
    if (e.data?.type !== 'hello' || e.data.me === me || inactive) return;
    await flush();
    inactive = true;
    ch.postMessage({ type: 'bye', to: e.data.me });
    document.body.append(el('div', { class: 'inactive' }, el('div', {}, el('h2', { text: '別のタブで開いています' }),
      el('p', { text: '下書きはしまってあります。このタブは閉じてかまいません。' }), el('button', { onclick: () => location.reload(), text: 'このタブで書く' }))));
  };
  await new Promise(res => {
    ch.addEventListener('message', e => { if (e.data?.type === 'bye' && e.data.to === me) res(); });
    ch.postMessage({ type: 'hello', me });
    setTimeout(res, 400);
  });
}

function gh() {
  const [owner, repo] = (settings.repo || 'nntesan/guild').split('/');
  return new GitHub({ token: settings.token, owner, repo, branch: settings.branch || 'main' });
}

function bind() {
  $('btn-pull').onclick = () => pull();
  $('btn-send').onclick = openSend;
  $('send-go').onclick = send;
  $('btn-conflicts').onclick = openConflicts;
  $('btn-settings').onclick = openSettings;
  $('s-save').onclick = saveSettings;
  $('btn-new').onclick = () => create(topYear(), '');
  $('btn-people').onclick = () => { $('people-q').value = ''; renderPeople(); $('dlg-people').showModal(); };
  $('people-q').oninput = renderPeople;
  $('people-none').onclick = () => { ui.people = []; saveUi(); renderPeople(); renderChips(); renderGrid(); };
  $('people-new').onclick = () => editPerson('', topYear());
  $('btn-big').onclick = () => { ui.big = !ui.big; saveUi(); renderChips(); renderGrid(); };
  new ResizeObserver(() => { alignOrder(); fitBands(); }).observe($('grid'));
  $('jump').onchange = () => { if ($('jump').value !== '') scrollToYear(Number($('jump').value)); $('jump').value = ''; };
  $('grid').addEventListener('scroll', debounce(() => { if (!work.snapshot) return; ui.top = topYear(); saveUi(); }, 300));
  $('grid').addEventListener('click', e => {
    const b = e.target.closest('.ev, .band');
    if (b) { show(b.dataset.path); return; }
    const td = e.target.closest('td');
    if (td) create(Number(td.parentElement.dataset.y), td.dataset.lens ?? '', td.dataset.person);
  });
  window.addEventListener('hashchange', async () => { await flush(); readHash(); renderSide(); markOpen(); });
  window.addEventListener('online', renderStatus);
  window.addEventListener('offline', renderStatus);
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else wake(); });
  window.addEventListener('pageshow', e => { if (e.persisted) wake(); });
  window.addEventListener('beforeunload', e => { if (work.failed) e.preventDefault(); });
  $('unsaved-retry').onclick = () => work.saveDrafts();
  $('unsaved-copy').onclick = copyDrafts;
  window.addEventListener('unhandledrejection', e => toast(e.reason?.message || String(e.reason)));
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && open && !document.querySelector('dialog[open]')) close(); });
}

function debounce(f, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; }
const saveUi = () => { store.set('saga.ui', ui).catch(() => {}); };

// ───────── 開く・閉じる（# に出来事の名前を置くので、スマホの戻るボタンで年表に戻る） ─────────

const idOf = path => path.startsWith(EVENTS) ? path.slice(EVENTS.length, -3) : path;
const pathOf = id => id.startsWith('noble:') ? id : EVENTS + id + '.md';

function readHash() {
  let id = '';
  try { id = decodeURIComponent(location.hash.slice(1)); } catch { /* 読めない # は年表 */ }
  const path = id ? pathOf(id) : null;
  if (path !== open) { editing = !!fresh && fresh.path === path; who = null; if (!editing) fresh = null; }
  open = path && find(path) ? path : null;
  if (!open) editing = false;
}

function show(path) {
  if (path === open) return;
  const hash = '#' + encodeURIComponent(idOf(path));
  if (open) { history.replaceState(null, '', hash); window.dispatchEvent(new HashChangeEvent('hashchange')); }
  else { pushed = true; location.hash = hash; }
}

async function close() {
  if (pushed) { pushed = false; history.back(); return; }
  history.replaceState(null, '', location.pathname + location.search);
  await flush();
  readHash(); renderSide(); markOpen();
}

const all = () => [...work.events(), ...model.fixed];
function find(path) {
  if (fresh?.path === path) return { path, f: fresh.f, draft: true };
  if (path.startsWith('noble:')) return model.fixed.find(e => e.path === path);
  const t = work.text(path);
  return t === null ? undefined : { path, f: parseEvent(t), draft: path in work.drafts };
}

// ───────── 年表 ─────────

function render() { renderStatus(); renderWelcome(); renderChips(); renderGrid(); renderSide(); }

function renderStatus() {
  const n = work.count;
  $('btn-send').textContent = n ? `送る（${n}）` : '送る';
  $('btn-send').disabled = !n;
  $('btn-conflicts').hidden = !work.conflicts.length;
  $('btn-conflicts').textContent = `食い違い ${work.conflicts.length}`;
  $('status').textContent = [navigator.onLine ? '' : '電波なし', n ? `未送信 ${n} 件（${work.failed ? 'まだ端末にしまえていない' : 'この端末にしまってある'}）` : ''].filter(Boolean).join('・');
}

function renderWelcome() {
  const w = $('welcome');
  w.hidden = !!work.snapshot;
  document.body.classList.toggle('blank', !w.hidden);   // まだ何もないうちは、空の年表も道具も出さない
  if (w.hidden) return;
  w.replaceChildren(el('h2', { text: '大河の年表' }), el('p', { text: settings.token ? '最初に一度、年表を取ってきます。その後は電波がなくても開けます。' : '表のエディタと同じ GitHub のトークンを、設定に貼ってください。' }),
    el('button', { class: 'primary', onclick: () => settings.token ? pull() : openSettings(), text: settings.token ? '取ってくる' : '設定を開く' }));
}

const shownLenses = () => model.lenses.filter(l => !ui.hidden.includes(l.name));

function renderChips() {
  const toggle = n => { ui.hidden = ui.hidden.includes(n) ? ui.hidden.filter(x => x !== n) : [...ui.hidden, n]; saveUi(); renderChips(); renderGrid(); };
  const none = model.lenses.length > 0 && !shownLenses().length;
  $('btn-big').setAttribute('aria-pressed', String(!!ui.big));
  $('chips').replaceChildren(
    ...ui.people.map(n => el('button', { class: 'p', title: `${colName(n)}の列をはずす`, onclick: () => togglePerson(n), text: `${colName(n)} ×` })),
    ...(ui.people.length ? [el('button', { onclick: () => { ui.hidden = none ? [] : model.lenses.map(l => l.name); saveUi(); renderChips(); renderGrid(); }, text: none ? '立場の列も出す' : '人だけにする' })] : []),
    ...model.lenses.map(l => el('button', { 'aria-pressed': String(!ui.hidden.includes(l.name)), title: l.desc, onclick: () => toggle(l.name), text: l.name })));
}

const colName = n => model.houses.get(n)?.name ?? n;   // 並べる列は、人の名前か、家
function togglePerson(n) {
  ui.people = ui.people.includes(n) ? ui.people.filter(x => x !== n) : [...ui.people, n];
  if (!ui.people.length && !shownLenses().length) ui.hidden = [];
  saveUi(); renderChips(); renderGrid();
}

function card(e, main, text) {
  const f = e.f, end = until(e);
  const cls = ['ev', main ? '' : 'see', e.fixed && main ? 'fixed' : '', e.life ? 'life' : '', main && !e.fixed && f['状態'] !== '決定' ? 'an' : '', main && f['柱'] === 'はい' ? 'pillar' : '', main && e.draft ? 'edited' : '', e.path === open ? 'on' : ''];
  const sub = main && !e.life ? [end !== null ? when(e) : f['季節'], !e.fixed && f['状態'] !== '決定' ? '案' : ''].filter(Boolean).join('・') : '';
  return el('button', { class: cls.filter(Boolean).join(' '), 'data-path': e.path, 'data-ord': !e.fixed && num(f['順']) !== null ? f['順'] : null }, main ? f['表題'] || '（表題なし）' : text, sub ? el('small', { text: sub }) : null, main && text ? el('small', { class: 'eye', text }) : null);
}

/** 「大きな出来事だけ」のときに残すもの。直している途中のものと開いているものは、いつも見せる。 */
const shown = e => !ui.big || e.f['柱'] === 'はい' || e.draft || e.path === open;

/** 期間の帯。始まりの年の欄に置く。上の端は同じ出来事の札に、下の端は終わりの順（なければ終わりの年の下の端）に、並べた後の fitBands が合わせる。 */
function band(s) {
  const f = s.e.f, cls = ['band', f['柱'] === 'はい' ? 'pillar' : '', f['状態'] !== '決定' && !s.e.fixed ? 'an' : '', s.e.path === open ? 'on' : ''];
  return el('button', { class: cls.filter(Boolean).join(' '), 'data-path': s.e.path, 'data-to': s.to, style: `--lane:${s.lane}`, title: `${f['表題']}（${s.from}〜${s.to}年）`, tabindex: -1 }, el('span', { text: f['表題'] || '（表題なし）' }));
}
/** 終わりの順が決まっている期間の、終わりの目印（高さのない要素。並べる高さだけを決める）。 */
const fin = s => ({ ord: num(s.e.f['終わりの順']), node: el('i', { class: 'fin', 'data-path': s.e.path, 'data-ord': s.e.f['終わりの順'] }) });
/** 札の並びの中へ、終わりの目印を順のとおりに差し込む。 */
function withFins(cards, fins) {
  const out = [...cards];
  for (const x of fins.filter(x => x.ord !== null).sort((a, b) => a.ord - b.ord)) {
    const i = out.findIndex(c => !c.dataset.ord || Number(c.dataset.ord) > x.ord);
    out.splice(i < 0 ? out.length : i, 0, x.node);
  }
  return out;
}
/**
 * 順の決まった出来事を、先に起きたものほど上に出す：同じ出来事は、どの列でも同じ高さにそろえ、
 * 次の出来事は（別の列でも）少しずつ下げる。
 */
const STEP = 20;
function alignOrder() {
  const evs = [...$('grid').querySelectorAll('td > .ev, td > .fin')];
  for (const b of evs) b.style.marginTop = '';
  const rows = new Map();
  for (const b of evs) { const tr = b.closest('tr'); if (!rows.has(tr)) rows.set(tr, []); rows.get(tr).push(b); }
  const out = [];
  for (const [tr, bs] of rows) {
    const steps = new Map(), bottom = new Map(), top0 = tr.getBoundingClientRect().top;
    for (const b of bs) {
      if (!bottom.has(b.parentElement)) bottom.set(b.parentElement, b.getBoundingClientRect().top - top0);
      const k = b.dataset.ord ? b.dataset.path : b;
      if (!steps.has(k)) steps.set(k, []);
      steps.get(k).push({ b, td: b.parentElement, h: b.offsetHeight, ord: b.dataset.ord });
    }
    const first = new Map(bottom);
    let prev = null;
    for (const xs of [...steps.values()].sort((p, q) => (p[0].ord ? Number(p[0].ord) : 1e6) - (q[0].ord ? Number(q[0].ord) : 1e6))) {
      const at = Math.max(...xs.map(x => bottom.get(x.td)), prev !== null && xs[0].ord ? prev + STEP : 0);
      if (xs[0].ord) prev = at;
      for (const x of xs) {
        const base = bottom.get(x.td), start = base === first.get(x.td);
        if (at > base) out.push([x.b, at - base + (start ? 0 : 4)]);
        bottom.set(x.td, at + x.h + 4);
      }
    }
  }
  for (const [b, m] of out) b.style.marginTop = `${m}px`;
}
function fitBands() {
  const g = $('grid');
  const at = [...g.querySelectorAll('.band')].map(b => {
    const td = b.parentElement, same = x => x.dataset.path === b.dataset.path, end = g.querySelector(`tr[data-y="${b.dataset.to}"]`).children[td.cellIndex];
    const box = td.getBoundingClientRect().top, card = [...td.querySelectorAll(':scope > .ev')].find(same), mark = [...end.querySelectorAll(':scope > .fin')].find(same);
    const top = card ? card.getBoundingClientRect().top - box : 3;
    return [b, top, (mark ? mark.getBoundingClientRect().top : end.getBoundingClientRect().bottom - 3) - box - top];
  });
  for (const [b, top, h] of at) { b.style.top = `${top}px`; b.style.height = `${Math.max(h, 24)}px`; }
}

function renderGrid() {
  const g = $('grid'), x = g.scrollLeft, row = y => g.querySelector(`tr[data-y="${y}"]`);
  const keep = topYear(), gapTop = (row(keep)?.offsetTop ?? 0) - g.scrollTop;   // 列や行の高さが変わっても、見ていた年を動かさない
  const evs = all().filter(shown), by = byYear(evs), lens = shownLenses();
  const pSpan = ui.people.map(n => spans(evs.filter(e => model.inColumn(e, n)))), lSpan = lens.map(l => spans(evs.filter(e => lensesOf(e.f).includes(l.name))));
  const cellOf = (ss, yr, attrs, age, cards) => { const n = lanesAt(ss, yr); return el('td', { ...attrs, style: n ? `--lanes:${n}` : null }, ss.filter(s => s.from === yr).map(band), age, withFins(cards, ss.filter(s => s.to === yr).map(fin))); };
  const ys = [...by.keys()], from = Math.min(FIRST, ...ys), to = Math.max(LAST, ...ys, ...[...pSpan, ...lSpan].flat().map(s => s.to));
  const body = [];
  for (let yr = from; yr <= to; yr++) {
    const es = by.get(yr) ?? [];
    const persons = ui.people.map(n => ({ n, es: es.filter(e => model.inColumn(e, n)) }));
    const cells = lens.map(l => ({ l, items: cell(es, l.name) }));
    const gap = !persons.some(p => p.es.length) && !cells.some(c => c.items.length);
    body.push(el('tr', { class: gap ? 'gap' : null, 'data-y': yr }, el('th', { scope: 'row', text: yr }),
      persons.map((p, i) => cellOf(pSpan[i], yr, { 'data-person': p.n }, p.es.length && !model.houses.has(p.n) ? el('div', { class: 'age', text: model.at(p.n, yr).age }) : null, p.es.map(e => card(e, true)))),
      cells.map((c, i) => cellOf(lSpan[i], yr, { 'data-lens': c.l.name }, null, c.items.map(i => card(i.e, i.main, i.text))))));
  }
  g.replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, el('th', { text: '年' }),
    ui.people.map(n => el('th', { class: 'p' }, colName(n), el('small', { text: lifespan(n) }))), lens.map(l => el('th', { text: l.name })))), el('tbody', {}, body)));
  alignOrder();
  fitBands();
  g.scrollLeft = x;
  if (row(keep)) g.scrollTop = row(keep).offsetTop - gapTop;
  $('jump').replaceChildren(el('option', { value: '', text: '年へ飛ぶ' }), ...Array.from({ length: Math.floor((to - from) / 5) + 1 }, (_, i) => from + i * 5).map(v => el('option', { value: v, text: `${v}年` })));
}

function lifespan(n) {
  const p = model.people.get(n);
  return p && (p.born !== null || p.died !== null) ? `${p.born ?? '？'}〜${p.died ?? ''}年` : '';
}

const markOpen = () => document.querySelectorAll('#grid .ev, #grid .band').forEach(b => b.classList.toggle('on', b.dataset.path === open));

function topYear() {
  const g = $('grid'), top = g.getBoundingClientRect().top + (g.querySelector('thead')?.offsetHeight ?? 0) + 2;
  for (const r of g.querySelectorAll('tbody tr')) if (r.getBoundingClientRect().bottom > top) return Number(r.dataset.y);
  return FIRST;
}
function scrollToYear(y) {
  const g = $('grid'), r = g.querySelector(`tr[data-y="${y}"]`);
  if (r) g.scrollTop = r.offsetTop - (g.querySelector('thead')?.offsetHeight ?? 0);
}

// ───────── 詳細 ─────────

function renderSide() {
  const e = open ? find(open) : null;
  $('main').classList.toggle('open', !!e);
  if (!e) { $('side').replaceChildren(); return; }
  $('side').replaceChildren(...(editing && !e.fixed ? form(e) : reading(e)));
  $('side').scrollTop = 0;
}

function reading(e) {
  const f = e.f, y = num(f['年']), end = num(f['終わり']), ns = people(f);
  const views = model.lenses.filter(l => f[VIEW + l.name]);
  const mine = e.fixed ? [] : sameYear(all(), y), same = all().filter(o => o.path !== e.path && covers(o, y) && !mine.some(m => m.e.path === o.path));
  const last = e.fixed || until(e) === null ? [] : sameYear(all(), end);
  const whoBox = el('div');
  const ppl = el('div', { class: 'ppl' }, ns.map(n => el('button', { 'data-n': n, onclick: () => pick(n) }, n, el('small', { text: model.at(n, y).age }))));
  const pick = n => {
    who = who === n ? null : n;
    for (const b of ppl.children) b.classList.toggle('sel', b.dataset.n === who);
    whoBox.replaceChildren(who ? whoCard(who, y) : '');
  };
  const out = [
    el('div', { class: 'sidetop' }, el('button', { onclick: close, text: '年表へ戻る' }), e.fixed ? null : el('button', { class: 'primary', onclick: () => { editing = true; renderSide(); }, text: '書く' })),
    el('h2', { text: f['表題'] || '（表題なし）' }),
    el('p', { class: 'meta', text: [when(e), list(f, '町').join('・'), lensesOf(f).join('／'), e.fixed ? 'ゲームの貴族の表から（ここでは直せない）' : f['状態']].filter(Boolean).join('　') }),
    ns.length ? el('h3', { text: '関わる人（押すと、この年の姿）' }) : null, ns.length ? ppl : null, whoBox,
    views.length ? el('h3', { text: 'それぞれの目から' }) : null,
    views.length ? el('dl', { class: 'views' }, views.map(l => [el('dt', { text: l.name }), el('dd', { text: f[VIEW + l.name] })])) : null,
    f[BODY] ? el('h3', { text: '本文' }) : null, f[BODY] ? prose(f[BODY]) : null,
    orderList(e, y, mine, 'この年の順（上ほど先に起きる）'),
    orderList(e, end, last, `終わりの年（${end}年）の順`),
    same.length ? el('h3', { text: '同じ年に、ほかで' }) : null,
    same.length ? el('div', { class: 'also' }, same.map(o => el('button', { onclick: () => show(o.path) }, o.f['表題'], ' ', el('small', { text: lensesOf(o.f).join('／') })))) : null,
    e.draft ? el('div', { class: 'actions' }, el('button', { onclick: () => undo(e.path), text: '送っていない直しを捨てる' })) : null,
  ].filter(Boolean);
  if (who && ns.includes(who)) { const n = who; who = null; pick(n); } else who = null;
  return out;
}

/** その年の順。期間の終わりも一緒に並び、↑↓ で動かせる。 */
function orderList(e, y, xs, title) {
  if (xs.length < 2) return null;
  const name = x => `${x.e.f['表題'] || '（表題なし）'}${x.end ? '（終わり）' : ''}`;
  return el('div', {}, el('h3', { text: title }), el('ol', { class: 'order' }, xs.map((x, i) => el('li', { class: [x.e.path === e.path ? 'on' : '', x.end ? 'end' : ''].filter(Boolean).join(' ') || null },
    el('button', { class: 'go', disabled: x.e.path === e.path, onclick: () => show(x.e.path) }, name(x), el('small', { text: lensesOf(x.e.f).join('／') })),
    el('button', { class: 'mv', 'aria-label': `「${name(x)}」を先にする`, disabled: i === 0, onclick: () => move(x.e.path, y, -1), text: '↑' }),
    el('button', { class: 'mv', 'aria-label': `「${name(x)}」を後にする`, disabled: i === xs.length - 1, onclick: () => move(x.e.path, y, 1), text: '↓' })))));
}

let moving = Promise.resolve();   // 続けて押しても、一つずつ順に直す
function move(path, y, d) {
  moving = moving.then(async () => {
    for (const x of reorder(sameYear(all(), y), path, d)) await work.edit(x.e.path, { ...x.e.f, [x.key]: x.順 });
    const s = $('side').scrollTop;
    renderStatus(); renderGrid(); renderSide();
    $('side').scrollTop = s;
  });
  return moving;
}

const houseBtn = h => (ui.people.includes(h.id) ? `${h.name}を列からはずす` : `${h.name}を家ごと並べる`);
function whoCard(n, y) {
  const p = model.people.get(n), a = model.at(n, y);
  const home = model.houses.get(model.homeOf(n, y));
  const list = all().filter(e => !e.life && involves(e, n)).sort((a, b) => num(a.f['年']) - num(b.f['年']));
  const on = ui.people.includes(n);
  return el('div', { class: 'who' }, el('b', { text: n }), `　${y}年に ${a.age}${p?.note ? `（${p.note}）` : ''}`,
    el('p', { text: a.role }), p?.who ? el('p', { text: p.who }) : null,
    el('button', { onclick: ev => { togglePerson(n); ev.target.textContent = ui.people.includes(n) ? '列からはずす' : '列に並べる'; }, text: on ? '列からはずす' : '列に並べる' }),
    home ? el('button', { onclick: ev => { togglePerson(home.id); ev.target.textContent = houseBtn(home); }, text: houseBtn(home) }) : null,
    p?.noble ? null : el('button', { onclick: () => editPerson(n, y), text: p ? 'この人を直す' : '人の表に足す' }),
    el('div', { class: 'also' }, list.map(e => el('button', { onclick: () => { who = n; const keep = n; show(e.path); who = keep; }, disabled: e.path === open }, `${e.f['年']}年　${e.f['表題']}`))));
}

/** 本文（段落・「- 」の箇条書き・「#」の見出し・**太字**だけの Markdown）。◇ の行は案の色で。 */
function prose(text) {
  const box = el('div', { class: 'prose' });
  const inline = s => s.split(/(\*\*[^*]+\*\*)/).map(p => /^\*\*[^*]+\*\*$/.test(p) ? el('strong', { text: p.slice(2, -2) }) : p);
  const cls = s => /^\s*(?:- )?◇/.test(s) ? 'd' : null;
  for (const block of text.split(/\n\s*\n/)) {
    let ul = null, para = null;
    for (const line of block.split('\n')) {
      const li = /^\s*- (.*)$/.exec(line), h = /^#+ (.*)$/.exec(line);
      if (li) { para = null; if (!ul) box.append(ul = el('ul')); ul.append(el('li', { class: cls(line) }, inline(li[1]))); }
      else if (h) { ul = para = null; box.append(el('h4', {}, inline(h[1]))); }
      else if (para) para.append(el('br'), ...inline(line).map(x => x.nodeType ? x : document.createTextNode(x)));
      else { ul = null; box.append(para = el('p', { class: cls(line) }, inline(line))); }
    }
  }
  return box;
}

// ───────── 書く ─────────

let pending = null;   // まだしまっていない直し { path, f, keys }（keys＝この欄で触った項目）
const SEASONS = ['', '春', '夏', '秋', '冬'];
const later = debounce(() => flush(), 250);

async function flush() {
  if (!pending || inactive) return;
  const p = pending;
  pending = null;
  if (fresh?.path === p.path) {
    if (!Object.keys(p.f).some(k => (k === '表題' || k === BODY || k.startsWith(VIEW)) && p.f[k])) return;   // 何も書いていない新しい出来事はしまわない
    fresh = null;
    await work.edit(p.path, p.f);
  } else {   // 欄を開いてから中身が新しくなっていても（取ってきた・別のタブで書いた）、触っていない項目は巻き戻さない
    const now = find(p.path)?.f;
    await work.edit(p.path, now ? { ...now, ...Object.fromEntries([...p.keys].map(k => [k, p.f[k] ?? ''])) } : p.f);
  }
  renderStatus(); renderGrid();
}

/** しまえたか・しまえていないかを見せる。しまえていないあいだは、くり返し試す。 */
let retry;
function renderSaved() {
  const s = document.querySelector('.saved'), bad = !!work.failed;
  if (s && !pending) s.textContent = bad ? 'まだ端末にしまえていない' : s.textContent ? 'この端末にしまった（「送る」で main へ）' : '';
  s?.classList.toggle('bad', bad);
  $('unsaved').hidden = !bad;
  renderStatus();
  document.body.classList.toggle('unsaved', bad);
  clearTimeout(retry);
  if (bad) retry = setTimeout(() => work.saveDrafts(), 5000);
}

async function copyDrafts() {
  await flush();
  const text = Object.entries(work.drafts).filter(([, d]) => d.mine !== null).map(([p, d]) => `${titleOf(p)}\n${d.mine}`).join('\n\n');
  try { await navigator.clipboard.writeText(text); toast('書いたものをコピーした。メモなどに貼っておける'); } catch { toast('コピーできなかった'); }
}

/** 画面に戻ったとき：別のタブで書いた分・取ってきた分を読み直す。 */
async function wake() {
  if (inactive) return;
  await flush();
  const changed = await work.sync();
  if (!changed.length) return;
  model = new SagaModel(work.files());
  refresh();
  if (editing && !pending && changed.includes(open)) renderSide();
}

function create(year, lens, person) {
  if (model.houses.has(person)) { lens = NOBLE; person = ''; }
  const y = Number.isFinite(year) ? year : FIRST;
  const path = `${EVENTS}${y < 0 ? 'm' + String(-y).padStart(2, '0') : String(y).padStart(3, '0')}-${Date.now().toString(36)}.md`;
  fresh = { path, f: { 表題: '', 年: String(y), 列: lens || (person && model.people.get(person)?.lens) || model.lenses[0]?.name || '', 人: person ?? '', 状態: '案', [BODY]: '' } };
  show(path);
}

function form(e) {
  const f = { ...e.f };
  const keys = new Set();
  const put = (k, v) => { f[k] = v; for (const x of Object.keys(f)) if ((f[x] ?? '') !== (e.f[x] ?? '')) keys.add(x); pending = { path: e.path, f: { ...f }, keys }; const s = document.querySelector('.saved'); if (s) s.textContent = '…'; later(); };
  const input = (k, label, attrs = {}) => el('label', {}, label, el('input', { id: 'f-' + k, value: f[k] ?? '', autocomplete: 'off', oninput: ev => put(k, ev.target.value.trim()), ...attrs }));
  const select = (k, label, opts) => { const v = f[k] ?? ''; const s = el('select', { id: 'f-' + k, onchange: ev => put(k, ev.target.value) }, (opts.includes(v) ? opts : [v, ...opts]).map(o => el('option', { value: o, text: o || '—' }))); s.value = v; return el('label', {}, label, s); };
  const area = (k, label, cls, rows) => el('label', {}, label, el('textarea', { id: 'f-' + k, class: cls, rows, value: f[k] ?? '', oninput: ev => put(k, ev.target.value) }));
  const ppl = el('div', { class: 'ppl' });
  const drawPeople = () => { ppl.replaceChildren(...people(f).map(n => el('button', { type: 'button', title: 'はずす', onclick: () => { put('人', people(f).filter(x => x !== n).join(', ')); drawPeople(); } }, `${n} ×`, el('small', { text: model.at(n, num(f['年']) ?? 0).age || '表にまだない' })))); if (!box.hidden) drawList(); };
  const add = el('input', { id: 'f-add', placeholder: '押すと候補が出る。名前や立場で絞れる', autocomplete: 'off', enterkeyhint: 'done' });
  // 途中までの名前でも、一人に決まればその人を足す
  const addNow = () => { const q = add.value.trim(); if (!q) return; const near = [...model.people.keys()].filter(x => x.includes(q)), n = !model.people.has(q) && near.length === 1 ? near[0] : q; if (!people(f).includes(n)) put('人', [...people(f), n].join(', ')); add.value = ''; drawPeople(); };
  add.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); addNow(); } });
  // 候補は「人を並べる」と同じく、立場ごとに分けて出す（欄に触れると開き、打った字で絞る）
  const names = el('div', { class: 'people-list' }), box = el('div', { class: 'pick', hidden: true }, names, el('button', { type: 'button', onclick: () => { box.hidden = true; }, text: '候補を閉じる' }));
  const drawList = () => {
    const y = num(f['年']) ?? 0, top = names.scrollTop, on = new Set(people(f));
    const gs = peopleGroups(add.value.trim(), n => on.has(n), n => { put('人', (on.has(n) ? people(f).filter(x => x !== n) : [...people(f), n]).join(', ')); drawPeople(); }, p => { const a = model.at(p.name, y); return [a.age, a.role].filter(Boolean).join('　'); });
    names.replaceChildren(...(gs.length ? gs : [el('p', { class: 'hint', text: '人の表にない名前。Enter でそのまま足せる。' })]));
    names.scrollTop = top;
  };
  add.addEventListener('focus', () => { if (box.hidden) { box.hidden = false; drawList(); } });
  add.addEventListener('input', () => { box.hidden = false; names.scrollTop = 0; drawList(); });
  drawPeople();
  // 主な列と町は、押すたびに付け外しする札で選ぶ（いくつでも）
  const toggles = (k, names, keepOne) => {
    const box = el('div', { class: 'toggles', role: 'group' });
    const draw = () => {
      const on = list(f, k), all = [...names, ...on.filter(n => !names.includes(n))];
      box.replaceChildren(...all.map(n => el('button', { type: 'button', 'aria-pressed': String(on.includes(n)), text: n, onclick: () => {
        const now = list(f, k), next = now.includes(n) ? now.filter(x => x !== n) : [...now, n];
        if (keepOne && !next.length) { toast('主な列は、一つは要る。先にほかの列を選ぶ'); return; }
        put(k, next.join(', '));
        draw();
      } })));
    };
    draw();
    return { box, draw };
  };
  const lens = toggles('列', model.lenses.map(l => l.name), true);
  const used = new Map();
  for (const x of work.events()) for (const t of list(x.f, '町')) used.set(t, (used.get(t) ?? 0) + 1);
  const town = toggles('町', [...used].sort((a, b) => b[1] - a[1]).map(([t]) => t));   // よく使う町から
  const other = el('input', { id: 'f-town', placeholder: 'ここにない町は、書いて Enter', autocomplete: 'off', enterkeyhint: 'done' });
  const addTown = () => { const now = list(f, '町'), more = list({ 町: other.value }, '町').filter(t => !now.includes(t)); other.value = ''; if (more.length) { put('町', [...now, ...more].join(', ')); town.draw(); } };
  other.addEventListener('keydown', ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); addTown(); } });
  other.addEventListener('change', addTown);
  return [
    el('div', { class: 'sidetop' }, el('button', { onclick: close, text: '年表へ戻る' }), el('button', { class: 'primary', onclick: async () => { if (model.people.has(add.value.trim())) addNow(); await flush(); editing = false; if (!find(open)) { close(); return; } renderSide(); }, text: '書き終える' })),
    el('p', { class: 'saved', role: 'status' }),
    el('div', { class: 'form' },
      input('表題', '表題'),
      el('div', { class: 'row pair' }, input('年', '年', { type: 'number', oninput: ev => { f['順'] = ''; put('年', ev.target.value.trim()); drawPeople(); } }), select('季節', '季節', SEASONS)),
      el('div', { class: 'row pair' }, input('終わり', '終わりの年（続くとき）', { type: 'number', oninput: ev => { f['終わりの順'] = ''; put('終わり', ev.target.value.trim()); } }), select('終わりの季節', '終わりの季節', SEASONS)),
      el('h3', { text: '主な列（いくつでも。選んだ列すべてに並ぶ）' }), lens.box,
      el('h3', { text: '町（いくつでも）' }), town.box, other,
      el('div', { class: 'row' }, select('状態', '状態', ['案', '決定'])),
      el('label', { class: 'check' }, el('input', { id: 'f-pillar', type: 'checkbox', checked: f['柱'] === 'はい', onchange: ev => put('柱', ev.target.checked ? 'はい' : '') }), '大筋の柱（色をつける）'),
      el('h3', { text: '関わる人' }), ppl, add, box,
      el('h3', { text: '本文（◇ で始まる行は案の色になる）' }), area(BODY, '', 'body', 12),
      el('h3', { text: 'それぞれの目から（その列に出る一行）' }), model.lenses.map(l => area(VIEW + l.name, l.name, '', 1))),
    el('div', { class: 'actions' }, e.draft ? el('button', { type: 'button', onclick: () => undo(e.path), text: '送っていない直しを捨てる' }) : null, el('button', { type: 'button', onclick: ev => remove(e.path, ev.target), text: 'この出来事を消す' })),
  ];
}

async function undo(path) {
  pending = null; fresh = null;
  await work.revert(path);
  editing = false;
  renderStatus(); renderGrid();
  if (find(path)) renderSide(); else close();
}

/** 二度押しで消す（送るまでは main に残っている）。 */
async function remove(path, b) {
  if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'もう一度押すと消す'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'この出来事を消す'; }, 4000); return; }
  pending = null;
  if (fresh?.path === path) fresh = null; else await work.edit(path, null);
  editing = false;
  renderStatus(); renderGrid(); close();
}

// ───────── 人を並べる ─────────

/** 人の一覧を、立場（列）ごとに分けて。貴族は家ごとに、最後。sub＝名前の下に出す一言。whole＝家そのものも選べるようにする。 */
function peopleGroups(q, isOn, toggle, sub, whole) {
  const homeOf = p => model.houses.get(p.house);
  const hit = p => !q || [p.name, p.who, p.lens, homeOf(p)?.name, homeOf(p)?.who, ...p.roles.map(r => r.role)].some(s => (s ?? '').includes(q));
  const ps = [...model.people.values()].filter(hit);
  const group = (title, list) => list.length ? [el('h3', { text: title }), ...list.map(p => el('label', {}, el('input', { type: 'checkbox', checked: isOn(p.name), onchange: () => toggle(p.name) }), el('span', {}, p.name, el('small', { text: sub(p) }))))] : [];
  const houses = whole ? [...model.houses.values()].filter(h => !q || ['家', h.name, h.who].some(s => s.includes(q))) : [];
  return [...(houses.length ? [el('h3', { text: '貴族の家（家の人の出来事を、一つの列にまとめる）' }), el('div', { class: 'toggles' }, houses.map(h => el('button', { type: 'button', title: h.who, 'aria-pressed': String(isOn(h.id)), onclick: ev => { toggle(h.id); ev.currentTarget.setAttribute('aria-pressed', String(isOn(h.id))); }, text: h.name })))] : []),
    ...model.lenses.flatMap(l => group(l.name, ps.filter(p => p.lens === l.name && !p.noble))),
    ...[...model.houses.values()].flatMap(h => group(`${h.name}（ゲームの表から）`, ps.filter(p => p.noble && homeOf(p) === h)))];
}

function renderPeople() {
  $('people-list').replaceChildren(...peopleGroups($('people-q').value.trim(), n => ui.people.includes(n), togglePerson, p => [p.roles.at(-1)?.role, lifespan(p.name)].filter(Boolean).join('　'), true));
}

// ───────── 人を直す・足す ─────────

/** 人の表の一行を直す。name が空なら新しい人。y＝いま見ている年（そのとき何歳かを添える）。 */
function editPerson(name, y) {
  const key = WHO + name, has = name && work.text(key) !== null;
  const f = { ...(has ? parseEvent(work.text(key)) : { 名: name, 列: model.lenses[0]?.name ?? '' }) };
  const field = (k, label, attrs = {}) => el('label', {}, label, el('input', { id: 'p-' + k, value: f[k] ?? '', autocomplete: 'off', oninput: ev => { f[k] = ev.target.value.trim(); age(); }, ...attrs }));
  const hint = el('p', { class: 'hint', role: 'status' }), err = el('p', { class: 'err', role: 'alert' });
  const age = () => {
    const b = num(f['生']), d = num(f['没']);
    hint.textContent = b === null ? '主人公が始める日を0年とした年。始まる前に生まれた人は、-12 のように負の数で書く。空なら未定。'
      : [y >= b && (d === null || y <= d) ? `${y}年に${y - b}歳` : '', b < 0 && y !== 0 ? `0年に${-b}歳` : '', d !== null ? (d < b ? '没年が生まれ年より前になっている' : `${d}年に${d - b}歳で死ぬ`) : ''].filter(Boolean).join('　') || `${b}年に生まれる`;
  };
  age();
  const roles = parseRoles(f['立場']).map(r => ({ from: String(r.from), role: r.role })), box = el('div', { class: 'roles' });
  const drawRoles = () => box.replaceChildren(...roles.map((r, i) => el('div', { class: 'role' },
    el('input', { type: 'number', 'aria-label': '何年から', value: r.from, oninput: ev => { r.from = ev.target.value; } }), el('span', { text: '年から' }),
    el('input', { 'aria-label': '立場', value: r.role, autocomplete: 'off', oninput: ev => { r.role = ev.target.value.trim(); } }),
    el('button', { type: 'button', 'aria-label': 'この立場を消す', onclick: () => { roles.splice(i, 1); drawRoles(); }, text: '×' }))));
  drawRoles();
  const lens = el('select', { id: 'p-lens', onchange: ev => { f['列'] = ev.target.value; } }, [...new Set([...model.lenses.map(l => l.name), f['列'] ?? ''])].map(l => el('option', { value: l, text: l || '—' })));
  lens.value = f['列'] ?? '';
  const save = async () => {
    const to = (f['名'] ?? '').trim();
    err.textContent = !to ? '名前がない' : /[,、，:]/.test(to) || to.startsWith('#') ? '名前に「、」「,」「:」は使えない' : to !== name && model.people.has(to) ? `「${to}」は、もう人の表にいる` : roles.some(r => r.role && !/^-?\d+$/.test(r.from)) ? '立場の「何年から」が空いている' : '';
    if (err.textContent) return;
    f['名'] = to;
    f['立場'] = formatRoles(roles.map(r => ({ from: Number(r.from), role: r.role })));
    await flush();
    if (has && to !== name) await rename(name, to);
    await work.edit(WHO + to, f);
    dlg.close();
    afterPerson();
  };
  const revert = work.drafts[key] && work.drafts[key].base !== null;   // main にいる人の直しだけ、ここで捨てられる
  const dlg = $('dlg-person');
  $('person').onsubmit = ev => { ev.preventDefault(); };
  $('person').replaceChildren(el('h2', { text: has ? `${name}を直す` : '人を足す' }),
    field('名', has ? '名前（変えると、出来事の「関わる人」も合わせて変わる。本文の字は変わらない）' : '名前'),
    el('div', { class: 'two' }, field('生', '生まれ年', { type: 'number' }), field('没', '没年', { type: 'number' })), hint,
    el('label', {}, 'よく出る列', lens),
    el('h3', { text: '立場（その年からの姿）' }), box, el('button', { type: 'button', onclick: () => { roles.push({ from: String(y), role: '' }); drawRoles(); box.lastChild.querySelectorAll('input')[1].focus(); }, text: '＋ 立場を足す' }),
    field('どんな人', '人となり'), field('添え書き', '添え書き（年齢の横に出す一言）'), err,
    el('menu', {}, revert ? el('button', { type: 'button', onclick: async () => { await work.revert(key); dlg.close(); afterPerson(); }, text: '送っていない直しを捨てる' }) : null,
      el('button', { type: 'button', onclick: () => dlg.close(), text: 'やめる' }), el('button', { id: 'p-save', type: 'button', class: 'primary', onclick: save, text: 'しまう' })));
  dlg.showModal();
}

/** 名前を変える：出来事の「関わる人」と、並べている列も合わせて変える。 */
async function rename(from, to) {
  for (const e of work.events()) if (involves(e, from)) await work.edit(e.path, { ...e.f, 人: people(e.f).map(n => (n === from ? to : n)).join(', ') });
  await work.edit(WHO + from, null);
  ui.people = ui.people.map(n => (n === from ? to : n));
  if (who === from) who = to;
  saveUi();
}

function afterPerson() {
  model = new SagaModel(work.files());
  if ($('dlg-people').open) renderPeople();
  refresh();
  toast('この端末にしまった（「送る」で main へ）');
}

// ───────── 取ってくる・送る ─────────

async function pull(quiet = false) {
  if (!settings.token) { openSettings(); return; }
  const b = $('btn-pull');
  b.disabled = true;
  try {
    await flush();
    const r = await work.pull(gh(), (d, n) => { b.textContent = `${d}/${n}`; });
    model = new SagaModel(work.files());
    refresh();
    if (work.conflicts.length) toast('同じ項目がほかでも直されていた。「食い違い」を開く');
    else if (!quiet) toast(r.changed ? '新しい中身を取ってきた' : 'main は変わっていない');
  } catch (e) { if (!quiet) toast(message(e)); }
  finally { b.disabled = false; b.textContent = '取ってくる'; }
}

/** 書いている最中の欄は作り直さない（変換の途中の字を消さないため）。 */
function refresh() { renderStatus(); renderWelcome(); renderChips(); renderGrid(); if (open && !find(open)) { open = null; editing = false; } if (!editing) renderSide(); }

const message = e => e.status === 401 ? 'トークンが切れているか、違っている（設定を見る）' : e.name === 'TypeError' ? 'GitHub につながらない。直しはこの端末に残っている' : e.message || String(e);
const titleOf = p => { if (p.startsWith(WHO)) return `人の表の「${p.slice(WHO.length)}」`; const t = work.text(p) ?? work.snapshot?.files[p]; return t ? parseEvent(t)['表題'] || idOf(p) : idOf(p); };

async function openSend() {
  await flush();
  const mark = d => d.base === null ? '足す：' : d.mine === null ? '消す：' : '直す：';
  $('send-list').replaceChildren(...Object.entries(work.drafts).map(([p, d]) => el('div', { text: mark(d) + titleOf(p) })));
  $('send-result').replaceChildren();
  $('send-go').disabled = false;
  $('dlg-send').showModal();
}

async function send() {
  const res = $('send-result'), say = (cls, t) => res.replaceChildren(el('div', { class: cls, text: t }));
  if (!settings.token) { say('err', '設定でトークンを貼ってから'); return; }
  if (!navigator.onLine) { say('err', work.failed ? '電波がない。端末にもしまえていないので、ページを閉じずに待つか「書いたものをコピー」を' : '電波がない。直しはこの端末にしまってあるので、つながってからもう一度'); return; }
  $('send-go').disabled = true;
  say('', '送っている…');
  const names = Object.keys(work.drafts).map(titleOf);
  try {
    const r = await work.send(gh(), `大河の年表：${names.slice(0, 3).join('、')}${names.length > 3 ? ` ほか${names.length - 3}件` : ''}`);
    model = new SagaModel(work.files());
    refresh();
    if (r.incomplete) say('err', `表題か年がないので送らなかった：${r.incomplete.map(titleOf).join('、')}`);
    else if (r.conflicts) { $('dlg-send').close(); openConflicts(); }
    else { $('send-list').replaceChildren(); say('ok', r.nothing ? '送るものがなかった' : `送った（${r.n}件）。`); }
  } catch (e) { say('err', message(e)); $('send-go').disabled = false; }
}

function openConflicts() {
  $('conflict-list').replaceChildren(...work.conflicts.map(c => {
    const mine = work.drafts[c.path]?.mine, m = mine ? parseEvent(mine) : null, t = c.theirs ? parseEvent(c.theirs) : null;
    const side = (title, f) => el('div', { class: 'side' }, el('b', { text: title }), !f ? '（消した）' : c.clash[0] === '*' ? f['表題'] ?? f['名'] : c.clash.map(k => `${k}：${f[k] ?? ''}`).join('\n'));
    const act = choice => async ev => { ev.preventDefault(); await flush(); await work.settle(c, choice); model = new SagaModel(work.files()); editing = false; refresh(); if (work.conflicts.length) openConflicts(); else $('dlg-conflicts').close(); };
    return el('div', { class: 'conflict' }, el('div', { text: titleOf(c.path) }), side('この端末の直し', m), side('main の今', t),
      el('div', { class: 'actions' }, el('button', { class: 'primary', onclick: act('mine'), text: 'この端末の直しにする' }), el('button', { onclick: act('theirs'), text: 'main の今にする' })));
  }));
  if (!$('dlg-conflicts').open) $('dlg-conflicts').showModal();
}

function openSettings() { $('s-token').value = settings.token ?? ''; $('dlg-settings').showModal(); }
async function saveSettings() {
  settings = { ...settings, ...((await store.get('settings')) ?? {}), token: $('s-token').value.trim() };
  await store.set('settings', settings);
  $('dlg-settings').close();
  renderWelcome();
  if (settings.token) pull();
}

let toastTimer;
function toast(msg) {
  document.querySelector('.toast')?.remove();
  const t = el('div', { class: 'toast', role: 'status', text: msg });
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), 4000);
}

start();
