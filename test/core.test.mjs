import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTsv, serializeTsv, cellsByName, rows } from '../js/tsv.js';
import { record, applyEdits } from '../js/edits.js';
import { Model } from '../js/model.js';
import { checkAll } from '../js/check.js';
import { samples } from '../js/sample.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// 表は guild のリポジトリから読む（GUILD_REPO、なければ隣のフォルダ ../guild）
const repo = process.env.GUILD_REPO ?? path.resolve(here, '..', '..', 'guild');
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.tsv')) out.push(p);
  }
  return out;
}
const files = {};
for (const p of [...walk(path.join(repo, 'GuildSim/data')), path.join(repo, 'GuildUnity/Assets/GuildScreen/Resources/stage.tsv')])
  files[path.relative(repo, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8');

test('どの表も、読んで書くと一字も変わらない', () => {
  assert.ok(Object.keys(files).length > 50);
  for (const [p, text] of Object.entries(files)) assert.equal(serializeTsv(parseTsv(text)), text, p);
});

test('CRLF・BOM・最後の改行なしも保つ', () => {
  for (const s of ['﻿id\ttext\r\na\tb\r\n', 'id\ttext\na\tb', '# c\n\nid\ttext\na\tb\t\t\n'])
    assert.equal(serializeTsv(parseTsv(s)), s);
});

test('一行を直すと、差はその行だけ（行末の空の欄も保つ）', () => {
  const p = 'GuildSim/data/items.tsv';
  const t = parseTsv(files[p]);
  const l = rows(t).find(r => r.key === 'Sword_Short');
  const base = cellsByName(t, l);
  const c = '重さ' in base ? '重さ' : '説明';
  const e = record([], { path: p, key: 'Sword_Short', base, mine: { ...base, [c]: '短い剣' } });
  const r = applyEdits(t, e);
  assert.equal(r.applied.length, 1);
  const a = files[p].split('\n'), b = serializeTsv(t).split('\n');
  assert.equal(a.length, b.length);
  const diff = a.map((x, i) => x === b[i] ? null : i).filter(i => i !== null);
  assert.equal(diff.length, 1);
  assert.equal(a[diff[0]].split('\t').length, b[diff[0]].split('\t').length);
  assert.ok(b[diff[0]].includes('短い剣'));
});

test('揺れの行（同じ id）は id#2 で分かれる', () => {
  const t = parseTsv('id\ttext\na\tx\na\ty\nb\tz\n');
  assert.deepEqual(rows(t).map(r => r.key), ['a', 'a#2', 'b']);
});

test('行ごとの混ぜ：別の行の直しは両方入る、同じ行は食い違いになる', () => {
  const base = 'id\ttext\tstate\na\t一\t仮\nb\t二\t仮\nc\t三\t仮\n';
  const theirs = 'id\ttext\tstate\na\t一\t仮\nb\t二（スレッド）\t仮\nc\t三\t仮\nd\t四\t仮\n';
  const tb = parseTsv(base);
  const v = k => cellsByName(tb, rows(tb).find(r => r.key === k));
  let edits = [];
  record(edits, { path: 'x', key: 'a', base: v('a'), mine: { ...v('a'), text: '一（esan）', state: '確' } });
  record(edits, { path: 'x', key: 'b', base: v('b'), mine: { ...v('b'), text: '二（esan）' } });
  record(edits, { path: 'x', key: 'e', base: null, mine: { id: 'e', text: '五', state: '仮' }, after: 'c' });
  const t = parseTsv(theirs);
  const r = applyEdits(t, edits);
  assert.equal(r.applied.length, 2);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].edit.key, 'b');
  assert.equal(r.conflicts[0].theirs.text, '二（スレッド）');
  assert.equal(serializeTsv(t), 'id\ttext\tstate\na\t一（esan）\t確\nb\t二（スレッド）\t仮\nc\t三\t仮\ne\t五\t仮\nd\t四\t仮\n');
});

test('直して元に戻すと、直しの記録が消える', () => {
  const t = parseTsv('id\ttext\na\t一\n');
  const v = cellsByName(t, rows(t)[0]);
  const list = record([], { path: 'x', key: 'a', base: v, mine: { ...v, text: '二' } });
  record(list, { path: 'x', key: 'a', base: v, mine: { ...v } });
  assert.equal(list.length, 0);
});

test('相互参照：きっかけの #id と、その逆引き', () => {
  // 今の triggers.tsv には #id の行がないので、一行足して試す
  const tp = Object.keys(files).find(p => p.endsWith('text/ja/triggers.tsv'));
  const id = [...new Model(files).tx.keys()].find(k => k.startsWith('ui.'));
  const m = new Model({ ...files, [tp]: files[tp] + `t_test\tevent\tweather\tplace.town\tevery\t#${id}\t\t仮\t\n` });
  assert.ok(m.tx.has(id));
  const used = m.usedBy.get(id) ?? [];
  assert.ok(used.some(u => u.path.endsWith('triggers.tsv')), JSON.stringify(used));
});

test('相互参照：データの表の英字のキー（items の作用 → acts など）', () => {
  const m = new Model(files);
  const tb = m.table('GuildSim/data/items.tsv');
  const l = m.line(tb.path, 'Sword_Long');
  const refs = l.cells.flatMap((c, i) => m.refsIn(tb, tb.t.header[i], c));
  assert.ok(refs.length > 0, 'items の行に参照が見つからない');
});

test('今の main の文の表に誤りがない', () => {
  const m = new Model(files);
  const all = checkAll(m);
  const errs = [];
  for (const [p, mm] of all) for (const [k, ps] of mm) for (const e of ps) if (e.level === 'err' && m.table(p).kind !== 'data') errs.push(`${p} ${k}: ${e.msg}`);
  assert.deepEqual(errs, []);
});

test('誤りを見つける：args にない差し込み・ない id', () => {
  const m = new Model({ 'GuildSim/data/text/ja/ui.tsv': 'id\ttext\tweight\tstate\targs\tmemo\nui.a\t{dest}へ{>ui.zzz}\t\t仮\tdest_name=str\t\n' });
  const e = checkAll(m).get('GuildSim/data/text/ja/ui.tsv').get('ui.a').map(x => x.msg);
  assert.ok(e.some(s => s.includes('{dest} が args にない')));
  assert.ok(e.some(s => s.includes('ui.zzz')));
});

test('見本の文：{who:は} は主人公なら主語を出さない', () => {
  const s = samples('{who:は}念入りに調べたが、何もなかった。', 'who=person', { lookup: () => null, me: '自分' });
  const t = s.map(x => x.text);
  assert.ok(t.includes('ネリスは念入りに調べたが、何もなかった。'));
  assert.ok(t.includes('念入りに調べたが、何もなかった。'));
});

test('見本の文：samples.tsv の出どころ（街道・町）から本物の値を使う', async () => {
  const { sampleSource } = await import('../js/sample.js');
  const m = new Model(files);
  const f = sampleSource(m);
  const s = samples('{clock}　{road_name}を{dest_name}へ（あと{days_left}日）', 'clock=str road_name=str dest_name=str days_left=num', { lookup: () => null, me: '自分', sampleFor: f });
  assert.equal(s.missing.length, 0);
  assert.ok(s.every(x => !x.text.includes('剣')), s.map(x => x.text).join('\n'));
  assert.ok(s.some(x => x.text.includes('王国暦')));
});

test('欄の決まり：知らない語は誤り、候補にある語は通る', async () => {
  const { checkCell, candidates } = await import('../js/columns.js');
  const m = new Model(files);
  const tb = m.tableByName('drill');
  const spec = m.spec(tb, 'スキル');
  assert.ok(candidates(m, tb, 'スキル', spec).some(c => c.value === 'Bow' && c.label));
  assert.deepEqual(checkCell(m, tb, 'スキル', spec, 'Bow/Dagger'), []);
  assert.ok(checkCell(m, tb, 'スキル', spec, 'Bow/Dagger/test')[0].includes('test'));
});

test('二つ名のスキル：まだ行にないスキルも全部候補、コードの語 Infamy も通る', async () => {
  const { checkCell, candidates } = await import('../js/columns.js');
  const m = new Model(files);
  const tb = m.tableByName('epithets');
  const spec = m.spec(tb, 'スキル');
  const cs = candidates(m, tb, 'スキル', spec).map(c => c.value);
  assert.ok(cs.includes('Swimming') && cs.includes('Infamy'));
  assert.deepEqual(checkCell(m, tb, 'スキル', spec, 'Infamy'), []);
  assert.ok(checkCell(m, tb, 'スキル', spec, 'Swim')[0].includes('Swim'));
});

test('特殊な欄：役割の印・天気の頭・依頼主の住人:生業・日数の幅・結果の頭', async () => {
  const { checkCell, candidates } = await import('../js/columns.js');
  const m = new Model(files);
  const ck = (t, c, v) => { const tb = m.tableByName(t); return checkCell(m, tb, c, m.spec(tb, c), v); };
  assert.deepEqual(ck('skills', '役割', 'Melee◎/Block○'), []);
  assert.ok(ck('skills', '役割', 'Melee')[0].includes('印'));
  assert.ok(ck('skills', '役割', 'Melle◎').length);
  const w = candidates(m, m.tableByName('legs'), '天気', m.spec(m.tableByName('legs'), '天気')).map(c => c.value);   // 天気は名前（雨）かキー（Rain）
  assert.deepEqual(ck('legs', '天気', `${w[0]}:足0.7/${w[1]}:通れない`), []);
  assert.ok(ck('legs', '天気', '霰:足0.7').length);
  assert.deepEqual(ck('requests', '依頼主', '住人:Farmer|役所'), []);
  assert.ok(ck('requests', '依頼主', '住人:魔王').length);
  assert.deepEqual(ck('requests', '日数', '3-5'), []);
  assert.deepEqual(ck('requests', '日数', '往復'), []);
  assert.ok(ck('requests', '日数', 'そのうち').length);
  assert.deepEqual(ck('reactions', '結果', '傷+1;付ける:Wet:1;怯む'), []);
  assert.ok(ck('wishes', '結果', '燃やす:3').length);
  const tb = m.tableByName('requests');
  assert.ok(candidates(m, tb, '依頼主', m.spec(tb, '依頼主')).some(c => c.value === '住人:Farmer'));
});

test('判定の欄（判定1）：式の語は役割かスキルのキー（表の語も）、加点はスキル:数、表の今の値は全部通る', async () => {
  const { checkCell, candidates } = await import('../js/columns.js');
  const m = new Model(files);
  const ck = (t, c, v) => { const tb = m.tableByName(t); return checkCell(m, tb, c, m.spec(tb, c), v); };
  assert.deepEqual(ck('checks', '判定', 'Search|ReadPerson'), []);
  assert.deepEqual(ck('checks', '判定', 'Nature|Lore+Travel'), []);
  assert.ok(ck('checks', '判定', 'Search|Serch')[0].includes('Serch'));
  assert.deepEqual(ck('requests', '判定', '戦い+Cover'), []);
  assert.ok(ck('camp', '判定', '戦い').length);
  assert.deepEqual(ck('quest_moves', '判定', '依頼'), []);
  assert.deepEqual(ck('checks', '加点', 'Nature:2/Lore'), []);
  assert.ok(ck('checks', '加点', 'Search').length);   // 役割は加点に書けない
  const tb = m.tableByName('checks');
  const cs = candidates(m, tb, '判定', m.spec(tb, '判定')).map(c => c.value);
  assert.ok(cs.includes('Search') && cs.includes('Lore'));
  for (const [t, cols] of [['checks', ['判定', '加点', '能力', '難しさ', '伸び']], ['requests', ['判定', '加点']], ['quest_moves', ['判定', '加点']], ['camp', ['判定', '加点']], ['basicjobs', ['判定', '加点']]]) {
    const tbl = m.tableByName(t);
    for (const r of rows(tbl.t)) for (const c of cols) {
      const v = cellsByName(tbl.t, r)[c] ?? '';
      assert.deepEqual(checkCell(m, tbl, c, m.spec(tbl, c), v), [], `${t} ${r.cells[0]} ${c}=${v}`);
    }
  }
});

test('宿題：todo.tsv の行が、その欄の宿題として引ける', () => {
  const p = 'GuildSim/data/editor/todo.tsv';
  if (!files[p]) return;   // まだ main にない
  const t = parseTsv(files[p]);
  const mine = Object.fromEntries(t.header.map(h => [h, '']));
  Object.assign(mine, { キー: 'goals|Wander|若い', 表: 'goals', 行: 'Wander', 欄: '若い', 値: '訪れた場所:30' });
  applyEdits(t, [{ path: p, key: mine.キー, base: null, mine }]);
  const m = new Model({ ...files, [p]: serializeTsv(t) });
  const goals = m.tableByName('goals');
  assert.equal(m.todo(goals, 'Wander', '若い')?.value, '訪れた場所:30');
  assert.ok(m.todoCount(goals, 'Wander') >= 1);
  assert.equal(m.todo(goals, 'Wander', '生まれ'), null);
});

test('行列表：TipJar は油壺・油樽の reactions に、OilJar×Push には TipJar が出る', async () => {
  const { effectsOf, sourcesOf } = await import('../js/acts.js');
  const m = new Model(files);
  const as = m.tableByName('act_sources');
  const fx = effectsOf(m, as, m.line(as.path, 'TipJar'));
  assert.deepEqual(fx.map(e => e.tag).sort(), ['OilBarrel', 'OilJar']);
  const rt = m.tableByName('reactions');
  assert.ok(sourcesOf(m, m.line(rt.path, 'OilJar_Push_0')).some(s => s.l.key === 'TipJar'));
});
