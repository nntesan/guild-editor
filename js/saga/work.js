// 年表のページの仕事場：main の写しと、まだ送っていない下書き。画面から切り離してあり、Node の試験でも動く。
import { fetchSnapshot } from '../workspace.js';
import { BODY, VIEW, parseEvent, serializeEvent, merge3 } from './event.js';
import { WHO, applyPeople, personText, serializePerson } from './people.js';

export const DIR = 'GuildSim/docs/saga/';
export const EVENTS = DIR + 'events/';
export const PEOPLE = DIR + 'people.tsv';
const TABLES = ['GuildSim/data/named.tsv', 'GuildSim/data/named_events.tsv', 'GuildSim/data/houses.tsv',
  'GuildSim/data/text/ja/name.tsv', 'GuildSim/data/text/ja/event.tsv'];
/** 読み込むファイル：筋書きのファイルと、重ねて見せる貴族の表。 */
export const wantedSaga = p => p.startsWith(DIR) && /\.(md|tsv)$/.test(p) || TABLES.includes(p);

const parse = t => (t === null || t === undefined ? null : parseEvent(t));
/** 下書きの鍵が「人」なら人の一行、そうでなければ出来事として書き出す。 */
const write = (key, f) => (f === null ? null : key.startsWith(WHO) ? serializePerson(f) : serializeEvent(f));

const DRAFT = 'saga.draft:';   // 下書きは一件ずつ、この名前＋パスでしまう。別のタブが書いた下書きを、丸ごと上書きしないため
const key = d => (d ? JSON.stringify([d.base, d.mine]) : undefined);
const isProse = k => k === '*' || k === '表題' || k === BODY || k.startsWith(VIEW);

export class SagaWork {
  /** store：{ get, set, update, entries }（store.js）。 */
  constructor(store) {
    this.store = store;
    this.snapshot = null;    // { head, files, shas, at }
    this.drafts = {};        // パス（人なら WHO + 名）→ { base, mine }（どちらも文字列。null＝ない・消す）
    this.conflicts = [];     // [{ path, clash, theirs }]
    this.saved = {};         // パス → このタブが最後に見た、端末の中の下書き（文字列）
    this.dirty = false;      // main の写しを、まだ端末にしまっていない
    this.failed = null;      // 端末にしまえなかったときの理由。しまえたら null
    this.onsave = null;      // しまい終わる・しくじるたびに呼ぶ
    this.busy = 0;           // 取ってくる・送るの途中
    this.chain = Promise.resolve();
  }

  async load() {
    this.snapshot = (await this.store.get('saga.snapshot')) ?? null;
    const old = await this.store.get('saga.drafts');   // 前の版は、全部の下書きを一つにまとめてしまっていた
    if (old) {
      for (const [p, d] of Object.entries(old)) await this.store.update(DRAFT + p, cur => cur ?? d);
      await this.store.update('saga.drafts', () => undefined);
    }
    this.drafts = {};
    this.saved = {};
    for (const [k, d] of await this.store.entries(DRAFT)) { const p = k.slice(DRAFT.length); this.drafts[p] = d; this.saved[p] = key(d); }
  }

  /** main の写しにある中身。なければ null。 */
  main(path) { return path.startsWith(WHO) ? personText(this.snapshot?.files[PEOPLE], path.slice(WHO.length)) : this.snapshot?.files[path] ?? null; }
  /** 送っていない下書きを含めた、いまの中身。なければ null。 */
  text(path) { return path in this.drafts ? this.drafts[path].mine : this.main(path); }
  /** 写しのファイル。人の下書きがあれば、人の表に入れて返す。 */
  files() {
    const ps = Object.keys(this.drafts).filter(p => p.startsWith(WHO)), f = this.snapshot?.files;
    return !f || !ps.length ? f : { ...f, [PEOPLE]: applyPeople(f[PEOPLE], ps.map(p => [p.slice(WHO.length), parse(this.drafts[p].mine)])) };
  }

  paths() {
    const all = new Set([...Object.keys(this.snapshot?.files ?? {}).filter(p => p.startsWith(EVENTS)), ...Object.keys(this.drafts).filter(p => p.startsWith(EVENTS))]);
    return [...all].filter(p => this.text(p) !== null).sort();
  }

  events() { return this.paths().map(path => ({ path, f: parseEvent(this.text(path)), draft: path in this.drafts })); }
  get count() { return Object.keys(this.drafts).length; }

  /** 直した中身を下書きにしまう（f が null なら消す）。元と同じに戻ったら下書きを消す。 */
  async edit(path, f) {
    const base = path in this.drafts ? this.drafts[path].base : this.main(path);
    const mine = write(path, f);
    if (mine === base || mine !== null && base !== null && mine === write(path, parse(base))) delete this.drafts[path];
    else this.drafts[path] = { base, mine };
    await this.saveDrafts();
  }

  async revert(path) {
    delete this.drafts[path];
    this.conflicts = this.conflicts.filter(c => c.path !== path);
    await this.saveDrafts();
  }

  /** 直した分を端末にしまう。しくじっても投げず、failed に理由を残す（直しはメモリにあり、次に呼ばれたときにまた試す）。 */
  saveDrafts() { return this.chain = this.chain.then(() => this.save()); }

  async save() {
    try {
      for (;;) {
        const path = Object.keys({ ...this.saved, ...this.drafts }).find(p => key(this.drafts[p]) !== this.saved[p]);
        if (!path) break;
        await this.saveOne(path);
      }
      if (this.dirty) { const s = this.snapshot; await this.store.set('saga.snapshot', s); if (s === this.snapshot) this.dirty = false; }
      this.failed = null;
    } catch (e) { this.failed = e ?? new Error('端末にしまえなかった'); }
    this.onsave?.();
  }

  /** 一件しまう。このタブが知らないあいだに別のタブが同じ下書きを書いていたら、項目ごとに混ぜ、文がぶつかった分は別の出来事として残す。 */
  async saveOne(path) {
    const d = this.drafts[path] && { ...this.drafts[path] }, known = this.saved[path];
    let out, extra;
    await this.store.update(DRAFT + path, cur => {
      out = d; extra = null;
      if (cur && key(cur) !== known && key(cur) !== key(d)) {
        if (!d) out = cur;
        else {
          const from = known ? JSON.parse(known)[1] : d.base;
          const { merged, clash } = merge3(parse(from), parse(d.mine), parse(cur.mine));
          out = { base: d.base, mine: write(path, merged) };
          if (clash.some(isProse) && cur.mine !== null && path.startsWith(EVENTS)) extra = parse(cur.mine);
        }
      }
      return out;
    });
    this.saved[path] = key(out);
    if (extra) this.drafts[`${path.slice(0, -3)}-x${Date.now().toString(36)}.md`] = { base: null, mine: serializeEvent({ ...extra, 表題: `${extra['表題'] || '無題'}（別のタブの分）` }) };
    if (key(out) === key(d)) return;
    const now = this.drafts[path];
    if (key(now) === key(d)) this.drafts[path] = out;
    else if (now && d && out) now.mine = write(path, merge3(parse(d.mine), parse(now.mine), parse(out.mine)).merged);   // しまうあいだに、さらに書き足されていた
  }

  /** 別のタブがしまった下書きと写しを読み直す（画面に戻ったとき）。変わった下書きのパスを返す。 */
  async sync() {
    await this.saveDrafts();
    if (this.failed || this.busy) return [];
    const at = this.snapshot, [stored, snap] = [await this.store.entries(DRAFT), await this.store.get('saga.snapshot')];
    if (this.busy || this.snapshot !== at) return [];
    const now = Object.fromEntries(stored.map(([k, d]) => [k.slice(DRAFT.length), d])), changed = [];
    for (const p of Object.keys({ ...this.saved, ...now })) {
      if (key(now[p]) === this.saved[p] || key(this.drafts[p]) !== this.saved[p]) continue;   // このタブで書きかけの分は、しまうときに混ぜる
      changed.push(p);
      if (now[p]) { this.drafts[p] = now[p]; this.saved[p] = key(now[p]); } else { delete this.drafts[p]; delete this.saved[p]; }
    }
    if (snap && snap.head !== at?.head) {
      this.snapshot = snap;
      for (const p of Object.keys(snap.files)) if (snap.files[p] !== at?.files[p]) changed.push(p);
      this.rebase();
      await this.saveDrafts();
    }
    return changed;
  }

  /** main を取ってきて、下書きを重ね直す。 */
  async pull(gh, progress) {
    this.busy++;
    try { return await this.fetch(gh, progress); } finally { this.busy--; }
  }

  async fetch(gh, progress) {
    const prev = this.snapshot;
    this.snapshot = await fetchSnapshot(gh, prev, progress, wantedSaga);
    this.dirty = true;
    this.rebase();
    await this.saveDrafts();
    return { changed: this.snapshot.changed };
  }

  /** 下書きを、いまの写しの上に項目ごとに重ねる。同じ項目がぶつかったものは conflicts に残し、下書きは変えない。 */
  rebase() {
    this.conflicts = [];
    for (const [path, d] of Object.entries(this.drafts)) {
      const now = this.main(path);
      if (now === d.base) continue;
      const { merged, clash } = merge3(parse(d.base), parse(d.mine), parse(now));
      if (clash.length) { this.conflicts.push({ path, clash, theirs: now }); continue; }
      const mine = write(path, merged);
      if (mine === now) delete this.drafts[path];
      else this.drafts[path] = { base: now, mine };
    }
  }

  /** ぶつかった項目に答える。choice＝'mine'・'theirs'。ぶつかっていない項目は、両方の直しを残す。 */
  async settle(c, choice) {
    const d = this.drafts[c.path];
    if (!d) return;
    const mine = parse(d.mine), theirs = parse(c.theirs);
    let out;
    if (c.clash[0] === '*') out = choice === 'mine' ? mine : theirs;
    else {
      out = merge3(parse(d.base), mine, theirs).merged;
      if (choice === 'theirs') for (const k of c.clash) out[k] = theirs[k] ?? '';
    }
    const text = write(c.path, out);
    if (text === c.theirs) delete this.drafts[c.path];
    else this.drafts[c.path] = { base: c.theirs, mine: text };
    this.conflicts = this.conflicts.filter(x => x !== c);
    await this.saveDrafts();
  }

  /** 送れない下書き（表題か年がない）。 */
  incomplete() {
    return Object.keys(this.drafts).filter(p => p.startsWith(EVENTS)).filter(p => {
      const f = parse(this.drafts[p].mine);
      return f && (!f['表題'] || !/^-?\d+$/.test(f['年'] ?? ''));
    });
  }

  /** 下書きを一つのコミットにして main へ送る。送っているあいだに書き足した分は、下書きに残す。 */
  async send(gh, message, progress) {
    this.busy++;
    try { return await this.commit(gh, message, progress); } finally { this.busy--; }
  }

  async commit(gh, message, progress) {
    if (!this.count) return { ok: true, nothing: true };
    const bad = this.incomplete();
    if (bad.length) return { ok: false, incomplete: bad };
    for (let i = 0; i < 3; i++) {
      await this.pull(gh, progress);
      if (this.conflicts.length) return { ok: false, conflicts: this.conflicts };
      const sent = Object.entries(this.drafts).map(([p, d]) => [p, d.mine, d.base]);
      const out = Object.fromEntries(sent.filter(([p]) => !p.startsWith(WHO)));
      if (sent.some(([p]) => p.startsWith(WHO))) out[PEOPLE] = this.files()[PEOPLE];
      if (!sent.length) return { ok: true, nothing: true };
      let sha;
      try { sha = await gh.commit(this.snapshot.head, out, message); }
      catch (e) { if (e.status === 422 || e.status === 409) continue; throw e; }
      for (const [p, text] of Object.entries(out)) {
        if (text === null) { delete this.snapshot.files[p]; delete this.snapshot.shas[p]; }
        else { this.snapshot.files[p] = text; this.snapshot.shas[p] = null; }
      }
      for (const [p, text, was] of sent) {
        const d = this.drafts[p];
        if (!d) { if (text !== was) this.drafts[p] = { base: text, mine: was }; }   // 送る間に元へ戻された
        else if (d.mine === text) delete this.drafts[p];
        else d.base = text;
      }
      this.snapshot.head = sha;
      this.dirty = true;
      await this.saveDrafts();
      return { ok: true, sha, n: sent.length };
    }
    throw new Error('main が何度も先に進んだので送れなかった。少し待ってもう一度');
  }
}
