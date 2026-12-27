import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseEvent, serializeEvent, merge3, lensesOf, list, num, people, BODY } from '../js/saga/event.js';
import { SagaWork, EVENTS, wantedSaga } from '../js/saga/work.js';
import { SagaModel, byYear, cell, lanesAt, reorder, sameYear, spans, until } from '../js/saga/model.js';

const REPO = process.env.GUILD_REPO ?? path.resolve(import.meta.dirname, '../../guild');
const files = {};
(function walk(d) { for (const e of fs.readdirSync(path.join(REPO, d), { withFileTypes: true })) { const p = d + '/' + e.name; if (e.isDirectory()) walk(p); else if (wantedSaga(p)) files[p] = fs.readFileSync(path.join(REPO, p), 'utf8'); } })('GuildSim');
const evs = Object.keys(files).filter(p => p.startsWith(EVENTS));

const memStore = () => { const m = new Map(); return { get: async k => structuredClone(m.get(k)), set: async (k, v) => { m.set(k, structuredClone(v)); } }; };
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
  assert.deepEqual(s.map(x => x.path), ['c', 'b', 'a']);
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
