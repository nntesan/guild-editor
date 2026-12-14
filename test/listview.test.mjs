import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTsv, rows } from '../js/tsv.js';
import { viewFields, applyView, valueCounts } from '../js/listview.js';

const tb = { name: 'names', path: 'x/names.tsv', t: parseTsv('# 注\n種類\tキー\nSpecial\tA\nTreasure\tB\nTreasure\tC\nSpecial\tD\nTreasure\tE\nGoal\tF\n') };
const lines = rows(tb.t);

test('並べる：種類でまとめ、同じ値の中はファイルの順。見出しに数', () => {
  const f = viewFields(null, tb);
  assert.deepEqual(f.map(x => [x.name, x.group]), [['種類', true]]);
  const r = applyView(null, tb, lines, { sort: '種類' });
  assert.deepEqual(r.map(x => x.line.cells[1]), ['F', 'A', 'D', 'B', 'C', 'E']);
  assert.deepEqual(r.filter(x => x.head).map(x => [x.head.value, x.head.n]), [['Goal', 1], ['Special', 2], ['Treasure', 3]]);
  assert.deepEqual(applyView(null, tb, lines, { sort: '種類', desc: true }).map(x => x.line.cells[1]), ['B', 'C', 'E', 'A', 'D', 'F']);
});

test('絞る：選んだ値だけ（いくつでも）。ファイルの中身は変えない', () => {
  assert.deepEqual(applyView(null, tb, lines, { filter: '種類', values: ['Special', 'Goal'] }).map(x => x.line.cells[1]), ['A', 'D', 'F']);
  assert.deepEqual(valueCounts(null, tb, viewFields(null, tb)[0]), [{ value: 'Special', n: 2 }, { value: 'Treasure', n: 3 }, { value: 'Goal', n: 1 }]);
  assert.deepEqual(rows(tb.t).map(l => l.cells[1]), ['A', 'B', 'C', 'D', 'E', 'F']);
});

test('数の欄は数として並べ、空は後ろ。「A|B」は語ごとに絞る。id の頭でまとめる', () => {
  const t2 = { name: 'x', path: 'x.tsv', t: parseTsv('id\t難しさ\t神\nq.a.1\t10\tSun|Moon\nq.a.2\t9\tMoon\nq.b.1\t\tSun\nr.c.1\t100\tSun\nr.c.2\t9\tMoon\nr.c.3\t9\tSun\n') };
  const ls = rows(t2.t);
  assert.deepEqual(applyView(null, t2, ls, { sort: '難しさ' }).map(x => x.line.key), ['q.a.2', 'r.c.2', 'r.c.3', 'q.a.1', 'r.c.1', 'q.b.1']);
  assert.deepEqual(applyView(null, t2, ls, { filter: '神', values: ['Moon'] }).map(x => x.line.key), ['q.a.1', 'q.a.2', 'r.c.2']);
  assert.deepEqual(applyView(null, t2, ls, { sort: 'id の頭' }).filter(x => x.head).map(x => [x.head.value, x.head.n]), [['q.a', 2], ['q.b', 1], ['r.c', 3]]);
});
