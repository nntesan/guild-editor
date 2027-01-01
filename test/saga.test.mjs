import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseEvent, serializeEvent, merge3, lensesOf, list, num, people, BODY } from '../js/saga/event.js';
import { WHO, applyPeople, formatRoles, parseRoles, personText } from '../js/saga/people.js';
import { SagaWork, EVENTS, PEOPLE, wantedSaga } from '../js/saga/work.js';
import { SagaModel, byYear, cell, lanesAt, reorder, sameYear, spans, until, when } from '../js/saga/model.js';

const REPO = process.env.GUILD_REPO ?? path.resolve(import.meta.dirname, '../../guild');
const files = {};
(function walk(d) { for (const e of fs.readdirSync(path.join(REPO, d), { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) walk(p); else if (wantedSaga(p)) files[p] = fs.readFileSync(path.join(REPO, p), 'utf8'); } })('GuildSim');
const evs = Object.keys(files).filter(p => p.startsWith(EVENTS));

const memStore = () => { const m = new Map(); return { get: async k => structuredClone(m.get(k)), set: async (k, v) => { m.set(k, structuredClone(v)); },
  update: async (k, f) => { const v = f(structuredClone(m.get(k))); if (v === undefined) m.delete(k); else m.set(k, structuredClone(v)); },
  entries: async p => [...m].filter(([k]) => k.startsWith(p)).map(x => structuredClone(x)) }; };
class FakeGh {
  constructor(f) { this.files = { ...f }; this.n = 1; this.hook = null; }
  async head() { return 'c' + this.n; }
  async listFiles(_, want) { return Object.keys(this.files).filter(want).map(p => ({ path: p, sha: p + '\u0000' + this.files[p] })); }
  async blobText(sha) { return sha.split('\u0000')[1]; }
  async commit(parent, out) {
    if (this.hook) { const h = this.hook; this.hook = null; await h(); }
    if (parent !== 'c' + this.n) { const e = new Error('ff'); e.status = 422; throw e; }
    for (const [p, t] of Object.entries(out)) if (t === null) delete this.files[p]; else this.files[p] = t;
    return 'c' + ++this.n;
  }
  put(p, t) { this.files[p] = t; this.n++; }
}
const P = EVENTS + '001-a.md';
const ev = o => serializeEvent({ 表題: 'あ', 年: '1', 列: '闇ギルド', [BODY]: '本文', ...o });
const setup = async o => { const gh = new FakeGh({ [P]: ev(), ...o }); const w = new SagaWork(memStore()); await w.load(); await w.pull(gh); return { gh, w }; };

test('いまの出来事のファイルは、読んで書き戻しても一字も変わらない', () => {
  assert.ok(evs.length >= 40);
  for (const p of evs) assert.equal(serializeEvent(parseEvent(files[p])), files[p], p);
});
test('CRLF と、YAML に障る値', () => {
  const f = { 表題: '「あ」: 来る', 年: '3', 町: '- 海', [BODY]: '　字下げ\n\n- a\n---\nb' };
  assert.deepEqual(parseEvent(serializeEvent(f)), f);
  assert.deepEqual(parseEvent(serializeEvent(f).replace(/\n/g, '\r\n')), f);
});
test('出来事の列と人は、表にある', () => {
  const m = new SagaModel(files), ls = m.lenses.map(l => l.name);
  for (const p of evs) {
    const f = parseEvent(files[p]);
    assert.ok(lensesOf(f).length && lensesOf(f).every(l => ls.includes(l)), p); assert.ok(num(f['年']) !== null, p);
    for (const k of Object.keys(f)) if (k.startsWith('見え方_')) assert.ok(ls.includes(k.slice(4)), p + k);
    for (const n of people(f)) assert.ok(m.people.has(n), p + n);
  }
  assert.ok(m.fixed.every(e => !/[{}]/.test(e.f['表題'])));
  assert.ok(m.fixed.length > 0);
});
test('貴族の家の列と、生まれの札の両親（作り物の表で）', () => {
  const D = 'GuildSim/data/', m = new SagaModel({
    [D + 'houses.tsv']: 'キー\nA\nB\n',
    [D + 'named.tsv']: 'キー\t家\t生\t没\t父\t母\t入る\nf\tA\t-30\t50\t\t\t\nm\tB\t-28\t50\t\t\t\nc\tA\t5\t\tf\tm\t\nd\tA\t5\t\tf\tm\t\nx\tB\t5\t\t\t\t\nz\tB\t5\t\t\t\t縁組\n',
    [D + 'named_events.tsv']: '年\t月\t種\t甲\t乙\t家\t重さ\t文\n2\t\t縁組\tf\tm\tA\t2\t\n' });
  const t = k => m.fixed.filter(e => e.life && e.f['表題'].includes(k)), col = h => m.fixed.filter(e => m.inColumn(e, '家:' + h)).map(e => e.f['表題']);
  assert.deepEqual(t('生まれる').map(e => [e.f['表題'], e.f['人']]), [['c・dが生まれる（A）', 'c, d, f, m'], ['xが生まれる（B）', 'x'], ['zが生まれる（のちに縁組でBへ）', 'z']]);
  assert.deepEqual(t('亡くなる').map(e => e.f['人']), ['f, m']);   // 嫁いだ先の家で、一枚
  assert.deepEqual(col('B'), ['xが生まれる（B）']);
  assert.equal(col('A').length, 3);
  const own = (y, who) => m.inColumn({ f: { 年: String(y), 人: who } }, '家:B');
  assert.deepEqual([own(1, 'm'), own(2, 'm'), own(9, '知らない人')], [true, false, false]);
});
// このリポジトリは公開なので、筋書きの人や出来事は書かず、作り物で確かめる。
test('その年の姿', () => {
  const m = new SagaModel({ 'GuildSim/docs/saga/people.tsv': '名\t生\t没\t列\t立場\tどんな人\t添え書き\n甲\t-10\t40\t列\t0:見習い/20:親方\tひと\t\n乙\t\t\t列\t\t\t\n' });
  assert.deepEqual(m.at('甲', 19), { age: '29歳', role: '見習い', known: true });
  assert.equal(m.at('甲', 20).role, '親方');
  assert.equal(m.at('甲', 40).age, '50歳');
  assert.match(m.at('甲', 41).age, /故人（40年に50歳/);
  assert.match(m.at('甲', -11).age, /まだ生まれていない/);
  assert.equal(m.at('乙', 3).age, '年齢は未定');
  assert.equal(m.at('丙', 3).known, false);
});
test('主な列がいくつかあれば、どの列にも札が出て、その列の見え方も添う', () => {
  const es = [{ path: 'a', f: { 年: '2', 列: 'い, ろ', 見え方_ろ: '見える', 見え方_は: '噂' } }];
  const at = l => cell(es, l).map(c => [c.main, c.text]);
  assert.deepEqual([at('い'), at('ろ'), at('は'), at('に')], [[[true, undefined]], [[true, '見える']], [[false, '噂']], []]);
  assert.deepEqual(list({ 町: '甲、乙, 丙' }, '町'), ['甲', '乙', '丙']);
});

test('欄：主な列は札、ほかの列は見え方', () => {
  const es = byYear([{ path: 'a', f: { 年: '2', 列: 'い', 見え方_ろ: '見える' } }]).get(2);
  assert.equal(cell(es, 'い')[0].main, true);
  assert.equal(cell(es, 'ろ')[0].text, '見える');
  assert.equal(cell(es, 'は').length, 0);
});
test('期間：重なる帯は別の筋、終わった筋は使い回す', () => {
  const e = (path, 年, 終わり) => ({ path, f: { 年, 終わり } });
  const ss = spans([e('a', '0', '3'), e('b', '1', '9'), e('c', '4', '6'), e('d', '5'), e('e', '7', '7'), e('f', '8', '2')]);
  assert.deepEqual(ss.map(s => [s.e.path, s.lane]), [['a', 0], ['b', 1], ['c', 0]]);
  assert.deepEqual([0, 3, 7, 10].map(y => lanesAt(ss, y)), [1, 2, 2, 0]);
  assert.equal(until(e('x', '3', '3')), null);
});
test('同じ年の順：順のあるもの、ないもの、貴族。入れ替えは変わるものだけ直す', () => {
  const e = (path, 順, x = {}) => ({ path, f: { 年: '5', 順 }, ...x });
  const l = [e('n', undefined, { fixed: true }), e('a'), e('c', '1'), e('b', '2')];
  assert.deepEqual(byYear(l).get(5).map(x => x.path), ['c', 'b', 'a', 'n']);
  const s = sameYear(l, 5);
  assert.deepEqual(s.map(x => x.e.path), ['c', 'b', 'a']);
  assert.deepEqual(reorder(s, 'a', -1).map(x => [x.e.path, x.順]), [['a', '2'], ['b', '3']]);
  assert.deepEqual(reorder(s, 'c', -1), []);
});
test('混ぜ：別の項目は両方残り、同じ項目はぶつかる', () => {
  const b = { 年: '1', 町: 'a', [BODY]: 'x' };
  assert.deepEqual(merge3(b, { ...b, 年: '2' }, { ...b, 町: 'b' }), { merged: { 年: '2', 町: 'b', [BODY]: 'x' }, clash: [] });
  assert.deepEqual(merge3(b, { ...b, [BODY]: 'm' }, { ...b, [BODY]: 't' }).clash, [BODY]);
  assert.deepEqual(merge3(b, null, { ...b, 町: 'b' }).clash, ['*']);
  assert.equal(merge3(b, null, b).merged, null);
});
test('直す・足す・消すを送る。元に戻した下書きは消える', async () => {
  const { gh, w } = await setup({ [EVENTS + '002-b.md']: ev({ 表題: 'い' }) });
  await w.edit(P, { ...parseEvent(ev()), 町: 'x' });
  assert.equal(w.count, 1);
  await w.edit(P, parseEvent(ev()));
  assert.equal(w.count, 0);
  await w.edit(P, { ...parseEvent(ev()), 町: 'x' });
  await w.edit(EVENTS + '003-c.md', { 表題: 'う', 年: '3', [BODY]: '' });
  await w.edit(EVENTS + '002-b.md', null);
  assert.equal((await w.send(gh, 'm')).n, 3);
  assert.equal(w.count, 0);
  assert.deepEqual(Object.keys(gh.files).sort(), [P, EVENTS + '003-c.md']);
  assert.match(gh.files[P], /町: x/);
  assert.equal(w.paths().length, 2);
});
test('表題や年のない出来事は送らない', async () => {
  const { gh, w } = await setup();
  await w.edit(EVENTS + '003-c.md', { 表題: '', 年: '3', [BODY]: 'あ' });
  assert.equal((await w.send(gh, 'm')).incomplete.length, 1);
  assert.equal(w.count, 1);
});
test('送る間に main が進んでも、両方の直しが残る', async () => {
  const { gh, w } = await setup();
  await w.edit(P, { ...parseEvent(ev()), [BODY]: '自分の文' });
  gh.hook = () => gh.put(P, ev({ 町: 'カルナ' }));
  assert.equal((await w.send(gh, 'm')).ok, true);
  assert.match(gh.files[P], /カルナ[\s\S]*自分の文/);
});
test('送る間に書き足した分は、下書きに残る', async () => {
  const { gh, w } = await setup();
  await w.edit(P, { ...parseEvent(ev()), [BODY]: '一' });
  gh.hook = () => w.edit(P, { ...parseEvent(ev()), [BODY]: '一二' });
  assert.equal((await w.send(gh, 'm')).ok, true);
  assert.match(gh.files[P], /一\n$/);
  assert.equal(w.count, 1);
  await w.send(gh, 'm');
  assert.match(gh.files[P], /一二\n$/);
});
test('同じ本文がぶつかったら、送らずに聞く', async () => {
  for (const [choice, want] of [['mine', '自分'], ['theirs', '向こう']]) {
    const { gh, w } = await setup();
    await w.edit(P, { ...parseEvent(ev()), 町: '商都', [BODY]: '自分' });
    gh.put(P, ev({ [BODY]: '向こう' }));
    const r = await w.send(gh, 'm');
    assert.equal(r.conflicts.length, 1);
    assert.match(gh.files[P], /向こう/);
    await w.settle(r.conflicts[0], choice);
    assert.equal((await w.send(gh, 'm')).ok, true);
    assert.match(gh.files[P], new RegExp(`町: 商都[\\s\\S]*${want}`));
  }
});
test('下書きは、開き直しても残る', async () => {
  const { w } = await setup();
  await w.edit(P, { ...parseEvent(ev()), 町: 'x' });
  const w2 = new SagaWork(w.store);
  await w2.load();
  assert.equal(parseEvent(w2.text(P))['町'], 'x');
});
test('前の版がまとめてしまった下書きを、そのまま引き継ぐ', async () => {
  const { w } = await setup();
  await w.store.set('saga.drafts', { [P]: { base: ev(), mine: ev({ [BODY]: '前の版' }) } });
  const w2 = new SagaWork(w.store);
  await w2.load();
  assert.match(w2.text(P), /前の版/);
  assert.equal(await w.store.get('saga.drafts'), undefined);
});
const twoTabs = async () => { const { gh, w: a } = await setup({ [EVENTS + '002-b.md']: ev({ 表題: 'い' }) }), b = new SagaWork(a.store); await b.load(); return { gh, a, b, again: async () => { const w = new SagaWork(a.store); await w.load(); return w; } }; };
const set = (w, p, o) => w.edit(p, { ...parseEvent(w.text(p)), ...o });
test('古いタブで書いても、別のタブの下書きは消えない', async () => {
  const { a, b, again } = await twoTabs(), Q = EVENTS + '002-b.md';
  await set(b, Q, { [BODY]: '新しいタブ' });
  await set(a, P, { [BODY]: '古いタブ' });
  const w = await again();
  assert.match(w.text(Q), /新しいタブ/);
  assert.match(w.text(P), /古いタブ/);
});
test('同じ出来事を二つのタブで書いたら、項目ごとに混ぜ、文がぶつかった分は別に残す', async () => {
  const { a, b, again } = await twoTabs();
  await set(b, P, { 町: '商都', [BODY]: '新しいタブ' });
  await set(a, P, { 季節: '秋', [BODY]: '古いタブ' });
  const w = await again(), xs = w.events().filter(e => e.path.startsWith(P.slice(0, -3)));
  assert.deepEqual([parseEvent(w.text(P))['町'], parseEvent(w.text(P))['季節'], parseEvent(w.text(P))[BODY]], ['商都', '秋', '古いタブ']);
  assert.deepEqual(xs.map(e => e.f[BODY]).sort(), ['古いタブ', '新しいタブ']);
  await set(a, P, { [BODY]: '古いタブの続き' });
  assert.equal((await again()).count, 2);
});
test('画面に戻ると、別のタブで書いた分・送った分を読み直す', async () => {
  const { gh, a, b } = await twoTabs();
  await set(b, P, { [BODY]: '書いた' });
  assert.deepEqual(await a.sync(), [P]);
  assert.match(a.text(P), /書いた/);
  await b.send(gh, 'm');
  assert.ok((await a.sync()).includes(P));
  assert.equal(a.count, 0);
  assert.match(a.text(P), /書いた/);
});
test('端末にしまえなくても直しは残り、送ることもでき、直ればしまい直す', async () => {
  const { gh, w } = await setup(), { update, set: put } = w.store;
  w.store.update = w.store.set = async () => { throw new Error('x'); };
  await set(w, P, { [BODY]: '残る' });
  assert.ok(w.failed);
  assert.match(w.text(P), /残る/);
  assert.equal((await w.send(gh, 'm')).ok, true);
  assert.match(gh.files[P], /残る/);
  await set(w, P, { [BODY]: '次' });
  Object.assign(w.store, { update, set: put });
  await w.saveDrafts();
  assert.equal(w.failed, null);
  const w2 = new SagaWork(w.store);
  await w2.load();
  assert.match(w2.text(P), /次/);
});

test('人の表：直さなければ一字も変わらず、直した人の行だけが変わる', () => {
  const t = files[PEOPLE], names = t.split('\n').filter(l => l && !l.startsWith('#')).slice(1).map(l => l.split('\t'));
  assert.ok(names.length);
  assert.equal(applyPeople(t, names.map(c => [c[0], parseEvent(personText(t, c[0]))])), t);
  for (const c of names) assert.equal(formatRoles(parseRoles(c[4])), c[4]);
  const n = names[3][0], out = applyPeople(t, [[n, { ...parseEvent(personText(t, n)), 生: '-99' }]]).split('\n');
  assert.equal(out.filter((l, i) => l !== t.split('\n')[i]).length, 1);
});
test('人を直す・足す・消すを、出来事と一緒に送る', async () => {
  const T = '# 注\n名\t生\t没\t列\t立場\tどんな人\t添え書き\n甲\t\t9\tい\t0:子\t\t\n乙\t1\t\tろ\t\t\t\n';
  const { gh, w } = await setup({ [PEOPLE]: T });
  const k = n => WHO + n;
  await w.edit(k('甲'), { ...parseEvent(w.text(k('甲'))), 生: '-3' });
  assert.equal(new SagaModel(w.files()).people.get('甲').born, -3);
  await w.edit(k('甲'), { ...parseEvent(w.text(k('甲'))), 生: '' });
  assert.equal(w.count, 0);
  await w.edit(k('甲'), { ...parseEvent(w.text(k('甲'))), 生: '-3' });
  await w.edit(k('丙'), { 名: '丙', 列: 'い', 生: '5' });
  await w.edit(k('乙'), null);
  await w.edit(P, { ...parseEvent(ev()), 町: 'x' });
  assert.equal(w.events().length, 1);
  gh.hook = () => gh.put(PEOPLE, T.replace('0:子', '0:親'));   // 送る間に、同じ人の別の項目が直された
  assert.equal((await w.send(gh, 'm')).n, 4);
  assert.equal(gh.files[PEOPLE], '# 注\n名\t生\t没\t列\t立場\tどんな人\t添え書き\n甲\t-3\t9\tい\t0:親\t\t\n丙\t5\t\tい\n');
  assert.match(gh.files[P], /町: x/);
  assert.equal(w.count, 0);
  await w.edit(k('甲'), { ...parseEvent(w.text(k('甲'))), 生: '-4' });
  gh.put(PEOPLE, gh.files[PEOPLE].replace('-3', '-5'));
  const r = await w.send(gh, 'm');
  assert.deepEqual(r.conflicts[0].clash, ['生']);
  await w.settle(r.conflicts[0], 'mine');
  await w.send(gh, 'm');
  assert.match(gh.files[PEOPLE], /甲\t-4\t9/);
});

test('期間の終わりも、その年の順に並んで動かせる', () => {
  const e = (path, f) => ({ path, f: { 年: '5', ...f } });
  const span = e('s', { 年: '2', 終わり: '5', 季節: '冬', 終わりの季節: '夏' });
  const l = [e('a', { 季節: '秋' }), e('b', { 季節: '春' }), span];
  assert.deepEqual(sameYear(l, 5).map(x => [x.e.path, x.end]), [['b', false], ['s', true], ['a', false]]);
  assert.deepEqual(reorder(sameYear(l, 5), 's', 1).map(x => [x.e.path, x.key, x.順]), [['b', '順', '1'], ['a', '順', '2'], ['s', '終わりの順', '3']]);
  assert.deepEqual(sameYear(l, 2).map(x => [x.e.path, x.end]), [['s', false]]);
  assert.equal(when(span), '2年冬〜5年夏');
  assert.equal(when(e('a', { 季節: '秋' })), '5年秋');
});
