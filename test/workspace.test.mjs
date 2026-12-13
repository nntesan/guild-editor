import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Workspace } from '../js/workspace.js';
import { cellsByName, rows } from '../js/tsv.js';

const P = 'GuildSim/data/text/ja/ui.tsv';
const H = 'id\ttext\tweight\tstate\targs\tmemo\n';

// 偽の GitHub：コミットを持ち、main を早送りで進める
class FakeGh {
  constructor(files) { this.commits = new Map(); this.n = 0; this.head_ = this.put(files); this.calls = []; }
  put(files) { const sha = 'c' + (++this.n); this.commits.set(sha, { ...files }); return sha; }
  async head() { return this.head_; }
  async listFiles(sha) { this.blobs ??= new Map(); return Object.entries(this.commits.get(sha)).map(([p, text]) => { const b = 'b:' + p + ':' + text; this.blobs.set(b, text); return { path: p, sha: b }; }); }
  async blobText(blobSha) { return this.blobs.get(blobSha); }
  async commit(parent, files, message) {
    this.calls.push(message);
    if (parent !== this.head_) { const e = new Error('not ff'); e.status = 422; throw e; }
    this.head_ = this.put({ ...this.commits.get(parent), ...files });
    return this.head_;
  }
  thread(files) { this.head_ = this.put({ ...this.commits.get(this.head_), ...files }); }
}
const mem = () => { const m = new Map(); return { get: async k => m.get(k), set: async (k, v) => { m.set(k, structuredClone(v)); } }; };

async function setup() {
  const gh = new FakeGh({ [P]: H + 'ui.a\t一\t\t仮\t\t\nui.b\t二\t\t仮\t\t\n' });
  const ws = new Workspace(mem());
  await ws.load();
  await ws.pull(gh);
  const v = k => cellsByName(ws.model.table(P).t, rows(ws.model.table(P).t).find(r => r.key === k));
  return { gh, ws, v };
}

test('直して送ると main に一つのコミットが入る', async () => {
  const { gh, ws, v } = await setup();
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一（直し）', state: '確' } });
  const r = await ws.send(gh, '文面：直し');
  assert.equal(r.ok, true);
  assert.equal(gh.commits.get(gh.head_)[P], H + 'ui.a\t一（直し）\t\t確\t\t\nui.b\t二\t\t仮\t\t\n');
  assert.equal(ws.edits.length, 0);
});

test('その間にスレッドが別の行を変えていても、混ぜて送れる', async () => {
  const { gh, ws, v } = await setup();
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '一（esan）' } });
  gh.thread({ [P]: H + 'ui.a\t一\t\t仮\t\t\nui.b\t二（スレッド）\t\t仮\t\t\n' });
  const r = await ws.send(gh, '文面');
  assert.equal(r.ok, true);
  assert.equal(gh.commits.get(gh.head_)[P], H + 'ui.a\t一（esan）\t\t仮\t\t\nui.b\t二（スレッド）\t\t仮\t\t\n');
});

test('同じ行が両方で変わったら送らず、選んでから送る', async () => {
  const { gh, ws, v } = await setup();
  await ws.edit({ path: P, key: 'ui.b', base: v('ui.b'), mine: { ...v('ui.b'), text: '二（esan）' } });
  gh.thread({ [P]: H + 'ui.a\t一\t\t仮\t\t\nui.b\t二（スレッド）\t\t仮\t\t\n' });
  const r = await ws.send(gh, '文面');
  assert.equal(r.ok, false);
  assert.equal(r.conflicts.length, 1);
  await ws.settle(ws.conflicts[0], 'mine');
  const r2 = await ws.send(gh, '文面');
  assert.equal(r2.ok, true);
  assert.ok(gh.commits.get(gh.head_)[P].includes('二（esan）'));
});

test('誤りのある直しは送らない', async () => {
  const { gh, ws, v } = await setup();
  await ws.edit({ path: P, key: 'ui.a', base: v('ui.a'), mine: { ...v('ui.a'), text: '{dest}へ' } });
  const r = await ws.send(gh, '文面');
  assert.equal(r.ok, false);
  assert.ok(r.errors[0].msg.includes('args にない'));
});

test('取ってくるとき、変わっていないファイルは取り直さない', async () => {
  const { gh, ws } = await setup();
  let n = 0; const orig = gh.blobText.bind(gh); gh.blobText = async s => { n++; return orig(s); };
  gh.thread({ 'GuildSim/data/x.tsv': 'キー\t名前\nA\tあ\n' });
  await ws.pull(gh);
  assert.equal(n, 1);
});
