import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workspace } from '../js/workspace.js';
import { cellsByName, rows } from '../js/tsv.js';

const P = 'GuildSim/data/text/ja/ui.tsv';
const H = 'id\ttext\tweight\tstate\targs\tmemo\n';
const crlf = s => s.replace(/\n/g, '\r\n');

class FakeGh {
  constructor(files) { this.commits = new Map(); this.n = 0; this.head_ = this.put(files); this.blobs = new Map(); }
  put(files) { const sha = 'c' + (++this.n); this.commits.set(sha, { ...files }); return sha; }
  async head() { return this.head_; }
  async listFiles(sha) { return Object.entries(this.commits.get(sha)).map(([p, text]) => { const b = 'b:' + p + ':' + text; this.blobs.set(b, text); return { path: p, sha: b }; }); }
  async blobText(b) { return this.blobs.get(b); }
  async commit(parent, files) { if (parent !== this.head_) { const e = new Error('nf'); e.status = 422; throw e; } this.head_ = this.put({ ...this.commits.get(parent), ...files }); return this.head_; }
  thread(files) { this.head_ = this.put({ ...this.commits.get(this.head_), ...files }); }
}
// 偽の手元のフォルダ（Windows の git が置いたように CRLF）
class FakeFs {
  constructor(files) { this.files = { ...files }; this.t = 1; this.mt = {}; for (const p in files) this.mt[p] = this.t++; this.writes = 0; }
  async list() { return Object.keys(this.files).map(path => ({ path, mtime: this.mt[path] })); }
  async read(p) { return this.files[p]; }
  async write(p, text) { this.files[p] = text; this.mt[p] = this.t++; this.writes++; return this.mt[p]; }
  outside(p, text) { this.files[p] = text; this.mt[p] = this.t++; }
}
const mem = () => { const m = new Map(); return { get: async k => m.get(k), set: async (k, v) => { m.set(k, structuredClone(v)); } }; };
const MAIN = H + 'ui.a\t一\t\t仮\t\t\nui.b\t二\t\t仮\t\t\n';

async function setup() {
  const gh = new FakeGh({ [P]: MAIN });
  const fs = new FakeFs({ [P]: crlf(MAIN) });
  const ws = new Workspace(mem());
  await ws.load();
  await ws.readLocal(fs);
  const v = k => cellsByName(ws.model.table(P).t, rows(ws.model.table(P).t).find(r => r.key === k));
  return { gh, fs, ws, v };
}

test('手元モード：直すとすぐ手元のファイルに書く（行末はそのまま）', async () => {
  const { fs, ws, v } = await setup();
  assert.equal(ws.local, true);
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一！' } });
  assert.equal(fs.files[P], crlf(H + 'ui.a\t一！\t\t仮\t\t\nui.b\t二\t\t仮\t\t\n'));
  // 元の文に戻すと、記録も消え、ファイルも戻る
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一' } });
  assert.equal(ws.edits.length, 0);
  assert.equal(fs.files[P], crlf(MAIN));
});

test('手元モード：取り消すと、ファイルの行も戻る（足した行は消える）', async () => {
  const { fs, ws, v } = await setup();
  await ws.edit({ path: P, key: 'ui.c', base: null, mine: { ...v('ui.a'), id: 'ui.c', text: '三' }, after: 'ui.b' });
  assert.match(fs.files[P], /ui\.c\t三/);
  await ws.revert(ws.edits[0]);
  assert.equal(fs.files[P], crlf(MAIN));
});

test('手元モード：外で変わったら読み直し、送っていない直しを重ね直す', async () => {
  const { fs, ws, v } = await setup();
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一！' } });
  fs.outside(P, crlf(MAIN + 'ui.z\t末\t\t仮\t\t\n'));   // 例：git checkout で直しが消え、ほかの行が増えた
  await ws.readLocal();
  assert.equal(fs.files[P], crlf(H + 'ui.a\t一！\t\t仮\t\t\nui.b\t二\t\t仮\t\t\nui.z\t末\t\t仮\t\t\n'));
  assert.equal(v('ui.z').text, '末');
});

test('手元モード：送ると main に入り、手元は main と同じ中身になる（行末は CRLF のまま）', async () => {
  const { gh, fs, ws, v } = await setup();
  gh.thread({ [P]: MAIN.replace('ui.b\t二', 'ui.b\t二（スレッド）') });
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一！' } });
  const r = await ws.sendLocal(gh, '表を直す（手元）');
  assert.equal(r.ok, true);
  const committed = gh.commits.get(gh.head_)[P];
  assert.equal(committed, H + 'ui.a\t一！\t\t仮\t\t\nui.b\t二（スレッド）\t\t仮\t\t\n');
  assert.equal(fs.files[P], crlf(committed));
  assert.equal(ws.edits.length, 0);
});

test('手元モード：main と食い違ったら止まり、「main の今」を選ぶと手元の行も main に', async () => {
  const { gh, fs, ws, v } = await setup();
  gh.thread({ [P]: MAIN.replace('ui.a\t一', 'ui.a\t一（スレッド）') });
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一！' } });
  const r = await ws.sendLocal(gh, 'x');
  assert.equal(r.ok, false);
  assert.equal(ws.conflicts.length, 1);
  await ws.settle(ws.conflicts[0], 'theirs');
  assert.equal(ws.edits.length, 0);
  assert.equal(ws.conflicts.length, 0);
  assert.match(fs.files[P], /ui\.a\t一（スレッド）/);
});

test('手元モード：食い違いで「自分の直し」を選ぶと、送れる', async () => {
  const { gh, ws, v } = await setup();
  gh.thread({ [P]: MAIN.replace('ui.a\t一', 'ui.a\t一（スレッド）') });
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一！' } });
  await ws.sendLocal(gh, 'x');
  await ws.settle(ws.conflicts[0], 'mine');
  const r = await ws.sendLocal(gh, 'x');
  assert.equal(r.ok, true);
  assert.match(gh.commits.get(gh.head_)[P], /ui\.a\t一！/);
});
