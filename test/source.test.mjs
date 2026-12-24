import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Model } from '../js/model.js';
import { sourceOf, sourceRows, sampleSource } from '../js/sample.js';

const repo = process.env.GUILD_REPO ?? '../guild';
const files = {};
const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.tsv')) files[path.relative(repo, p).split(path.sep).join('/')] = fs.readFileSync(p, 'utf8'); } };
walk(path.join(repo, 'GuildSim/data'));
const m = new Model(files);

test('出どころ：文だけの行（id|名前）・頭（*）・名前だけの行の順', () => {
  const src = sourceOf(m);
  assert.equal(src('desc', 'ui.host.run.start_place'), '表:towns.説明');
  assert.equal(src('desc', 'choice.mark.spring.ask'), '表:marks.説明');
  assert.equal(src('s_name', 'choice.faith.road_shrine_event.ask'), '表:shrines.名前');
  assert.equal(src('s_name', 'ui.town.temple.spell'), '表:spells.名前');
  assert.equal(src('no_such_hole', 'ui.nothing'), null);
});

test('中身の行：文の表へ移した列は、その文の行（towns.<町>.desc）へ飛べる', () => {
  const rs = sourceRows(m, '表:towns.説明');
  assert.ok(rs.length >= 5);
  assert.ok(rs.every(r => r.path.endsWith('text/ja/name.tsv') && /^towns\..+\.desc$/.test(r.key)), JSON.stringify(rs[0]));
  assert.ok(rs.some(r => r.text.length > 10));
  // 見本の値も本物の町の説明
  const v = sampleSource(m)('desc', 'ui.host.run.start_place');
  assert.ok(v.includes(rs[0].text));
});

test('差し込みを使う文：{work} は基礎依頼の文に、表の行（basicjobs の名前）からも引ける', async () => {
  const { holeUsers, holeSources, usersFor } = await import('../js/sample.js');
  const users = holeUsers(m);
  const ids = usersFor(users, 'work').map(u => u.id);
  assert.ok(ids.includes('choice.job.line') && ids.includes('ui.term.fired'), ids.join(','));
  const src = holeSources(m).get('basicjobs') ?? [];
  assert.ok(src.some(s => s.name === 'work' && s.col === '名前'));
  // 文だけの行（id|名前）は、その文だけ
  const only = usersFor(users, 'desc', 'ui.travel.arrived');
  assert.ok(only.length >= 1 && only.every(u => u.id === 'ui.travel.arrived'));
});
