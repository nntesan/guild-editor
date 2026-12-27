// 取ってきた表（main の写し）と、まだ送っていない直しをまとめて持つ。
// 画面からは切り離してあり、Node の試験でも動く。
import { parseTsv, serializeTsv } from './tsv.js';
import { applyEdits, record, resolve } from './edits.js';
import { Model } from './model.js';
import { checkRow } from './check.js';

export class Workspace {
  /** store：{ get(key), set(key, value) }。gh：GitHub（取ってくる・送るときだけ要る）。 */
  constructor(store) {
    this.store = store;
    this.snapshot = null;   // { head, files: {path: text}, shas: {path: sha}, at }
    this.edits = [];
    this.model = null;
    this.conflicts = [];
    this.fs = null;         // 手元モード：手元のフォルダ（LocalFs か、試験の偽物）。null なら GitHub モード
    this.main = null;       // 手元モードで送るときの main の写し（{ head, files, shas }）
    this.savedAt = 0;       // 手元へ最後に書いた時
  }

  get local() { return !!this.snapshot?.local; }

  async load() {
    this.snapshot = (await this.store.get('snapshot')) ?? null;
    this.edits = (await this.store.get('edits')) ?? [];
    this.main = (await this.store.get('main')) ?? null;
    this.rebuild();
  }

  async save() {
    await this.store.set('snapshot', this.snapshot);
    await this.store.set('edits', this.edits);
    if (this.main) await this.store.set('main', this.main);
  }

  /** 写しに直しを当てた表から、画面の Model を作り直す。食い違いは this.conflicts に。 */
  rebuild() {
    if (!this.snapshot) { this.model = null; this.conflicts = []; return; }
    const usageText = Object.entries(this.snapshot.files).find(([p]) => p.endsWith('data/editor/index.json'))?.[1];
    let usage = null;
    try { usage = usageText ? JSON.parse(usageText) : null; } catch { usage = null; }
    const events = usage?.events ?? {};
    if (usage?.uses) usage = usage.uses;
    this.model = new Model(this.snapshot.files, usage);
    this.model.events = events;
    this.conflicts = [];
    for (const [path, list] of this.byPath()) {
      const tb = this.model.table(path);
      if (!tb) { this.conflicts.push(...list.map(edit => ({ edit, theirs: null, missingTable: true }))); continue; }
      const r = applyEdits(tb.t, list);
      this.conflicts.push(...r.conflicts);
    }
    this.model.reindex();
  }

  byPath() {
    const m = new Map();
    for (const e of this.edits) { if (!m.has(e.path)) m.set(e.path, []); m.get(e.path).push(e); }
    return m;
  }

  /** 画面で行を直した：記録して、その表だけ当て直す。 */
  async edit(e) {
    if (this.local) await this.writeEdit(e);
    record(this.edits, e);
    this.rebuild();
    await this.save();
  }

  /** 直しの記録を一つ取り消す（手元モードでは、ファイルの行も元に戻す）。 */
  async revert(edit) {
    const i = this.edits.indexOf(edit);
    if (i < 0) return;
    if (this.local) await this.writeEdit(reverse(edit));
    this.edits.splice(i, 1);
    this.rebuild();
    await this.save();
  }

  // ───────── 手元モード（PC のフォルダを直接読み書きする） ─────────

  /** 手元のフォルダから表を読む（日付が変わったファイルだけ読み直す）。まだ送っていない直しは重ね直して書く。 */
  async readLocal(fs = this.fs) {
    this.fs = fs;
    const old = this.local ? this.snapshot : { files: {}, mtimes: {} };
    const files = {}, mtimes = {};
    let changed = 0;
    for (const f of await fs.list()) {
      if (old.mtimes[f.path] === f.mtime && f.path in old.files) files[f.path] = old.files[f.path];
      else { files[f.path] = await fs.read(f.path); changed++; }
      mtimes[f.path] = f.mtime;
    }
    const gone = Object.keys(old.files).filter(p => !(p in files)).length;
    this.snapshot = { local: true, head: null, files, mtimes, at: Date.now() };
    this.rebuild();
    // 外でファイルが変わった（pull.bat など）：直しを行ごとに当て直したものを書く
    for (const path of this.byPath().keys()) {
      const tb = this.model?.table(path);
      if (!tb) continue;
      const text = serializeTsv(tb.t);
      if (text !== files[path]) await this.writeFile(path, text);
    }
    await this.save();
    return { changed: changed + gone, first: old.files && !Object.keys(old.files).length };
  }

  /** 手元のファイルに直しを一つ当てて書く。 */
  async writeEdit(e) {
    const text = this.snapshot.files[e.path];
    if (text === undefined) return;
    const t = parseTsv(text);
    const r = applyEdits(t, [e]);
    if (r.conflicts.length) return;
    const out = serializeTsv(t);
    if (out !== text) await this.writeFile(e.path, out);
  }

  async writeFile(path, text) {
    const mtime = await this.fs.write(path, text);
    this.snapshot.files[path] = text;
    this.snapshot.mtimes[path] = mtime;
    this.savedAt = Date.now();
  }

  /** 手元モードの送る：main の最新に直しを当てて一つのコミットにし、main に入った中身を手元にも書く。 */
  async sendLocal(gh, message, progress = () => {}) {
    if (this.edits.length === 0) return { ok: true, nothing: true };
    const errors = this.editErrors();
    if (errors.length) return { ok: false, errors };
    for (let attempt = 0; attempt < 3; attempt++) {
      this.main = await fetchSnapshot(gh, this.main, progress);
      const out = {}, conflicts = [];
      for (const [path, list] of this.byPath()) {
        const base = this.main.files[path];
        if (base === undefined) { conflicts.push(...list.map(edit => ({ edit, theirs: null, missingTable: true, vsMain: true }))); continue; }
        const t = parseTsv(base);
        const r = applyEdits(t, list);
        conflicts.push(...r.conflicts.map(c => ({ ...c, vsMain: true })));
        const text = serializeTsv(t);
        if (text !== base) out[path] = text;
      }
      if (conflicts.length) { this.conflicts = conflicts; return { ok: false, conflicts }; }
      if (Object.keys(out).length === 0) { this.edits = []; this.rebuild(); await this.save(); return { ok: true, nothing: true }; }
      try {
        const sha = await gh.commit(this.main.head, out, message);
        for (const [p, text] of Object.entries(out)) { this.main.files[p] = text; this.main.shas[p] = null; }
        this.main.head = sha;
        // main に入った中身を手元へ（行末は手元のファイルに合わせる）。pull.bat は「main と同じ」として通す
        for (const [p, text] of Object.entries(out)) await this.writeFile(p, withEol(text, this.snapshot.files[p]));
        this.edits = [];
        this.rebuild();
        await this.save();
        return { ok: true, sha, files: Object.keys(out) };
      } catch (e) {
        if (e.status === 422 || e.status === 409) continue;
        throw e;
      }
    }
    throw new Error('main が何度も先に進んだので送れなかった。少し待ってもう一度');
  }

  /** GitHub モードに戻す（手元の写しを捨てる。直しの記録は残す）。 */
  leaveLocal() { this.fs = null; if (this.local) { this.snapshot = null; this.rebuild(); } }

  /** 食い違いに答える（'mine'・'theirs'）。 */
  async settle(conflict, choice) {
    const i = this.edits.indexOf(conflict.edit);
    if (i < 0) return;
    const r = resolve(conflict.edit, conflict.theirs, choice);
    // 手元モードで main と食い違った行を「main の今」にする：手元の行も main の値に
    if (this.local && conflict.vsMain && r === null) await this.writeEdit({ ...reverse(conflict.edit), mine: conflict.theirs });
    if (r === null) this.edits.splice(i, 1); else this.edits[i] = r;
    const keep = this.conflicts.filter(c => c.vsMain && c !== conflict);
    this.rebuild();
    this.conflicts.push(...keep);
    if (this.local && !conflict.vsMain && r !== null) await this.writeEdit(r);
    await this.save();
  }

  /** 直しを全部捨てる。 */
  async discardAll() {
    this.edits = [];
    this.rebuild();
    await this.save();
  }

  /** main を取ってくる。変わっていないファイルは前の写しを使う。progress(済んだ数, 全部の数)。 */
  async pull(gh, progress = () => {}) {
    const prev = this.snapshot;
    const snap = await fetchSnapshot(gh, prev, progress);
    if (prev && prev.head === snap.head) { this.snapshot.at = Date.now(); await this.save(); return { head: snap.head, changed: 0 }; }
    this.snapshot = snap;
    this.rebuild();
    await this.save();
    return { head: snap.head, changed: snap.changed };
  }

  /** 直した行の誤り（送る前に止めるもの）。 */
  editErrors() {
    const out = [];
    for (const e of this.edits) {
      if (e.mine === null) continue;
      const tb = this.model?.table(e.path);
      const l = tb && this.model.line(e.path, e.key);
      if (!l) continue;
      for (const p of checkRow(this.model, tb, l)) if (p.level === 'err') out.push({ edit: e, msg: p.msg });
    }
    return out;
  }

  /**
   * 送る：main の最新に直しを当て、一つのコミットにして main を進める。
   * 返り値：{ ok: true, sha } ／ { ok: false, conflicts } ／ { ok: false, errors }。
   */
  async send(gh, message, progress = () => {}) {
    if (this.edits.length === 0) return { ok: true, sha: this.snapshot?.head, nothing: true };
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.pull(gh, progress);
      if (this.conflicts.length) return { ok: false, conflicts: this.conflicts };
      const errors = this.editErrors();
      if (errors.length) return { ok: false, errors };
      const out = {};
      for (const [path, list] of this.byPath()) {
        const t = parseTsv(this.snapshot.files[path]);
        const r = applyEdits(t, list);
        if (r.conflicts.length) return { ok: false, conflicts: r.conflicts };
        const text = serializeTsv(t);
        if (text !== this.snapshot.files[path]) out[path] = text;
      }
      if (Object.keys(out).length === 0) { await this.discardAll(); return { ok: true, sha: this.snapshot.head, nothing: true }; }
      try {
        const sha = await gh.commit(this.snapshot.head, out, message);
        // 送った中身を写しにし、直しを空にする（ファイルの sha は次に取ってくるときに合わせる）
        for (const [p, text] of Object.entries(out)) { this.snapshot.files[p] = text; this.snapshot.shas[p] = null; }
        this.snapshot.head = sha;
        this.edits = [];
        this.rebuild();
        await this.save();
        return { ok: true, sha, files: Object.keys(out) };
      } catch (e) {
        if (e.status === 422 || e.status === 409) continue;   // その間に main が進んだ：取り直してもう一度
        throw e;
      }
    }
    throw new Error('main が何度も先に進んだので送れなかった。少し待ってもう一度');
  }
}

/** main の写しを作る（前の写しと同じ sha のファイルは読み直さない）。want：読み込むパスか（年表のページが使う）。 */
export async function fetchSnapshot(gh, prev, progress = () => {}, want = undefined) {
  const head = await gh.head();
  if (prev && !prev.local && prev.head === head) return { ...prev, changed: 0 };
  const list = await gh.listFiles(head, want);
  const old = prev && !prev.local ? prev : { files: {}, shas: {} };
  const files = {}, shas = {};
  let done = 0, changed = 0;
  const queue = [...list];
  const worker = async () => {
    while (queue.length) {
      const f = queue.shift();
      if (old.shas[f.path] === f.sha && f.path in old.files) files[f.path] = old.files[f.path];
      else { files[f.path] = await gh.blobText(f.sha); changed++; }
      shas[f.path] = f.sha;
      progress(++done, list.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { head, files, shas, at: Date.now(), changed };
}

/** 直しの逆（取り消すときに手元のファイルへ当てる）。キーの欄を変えた直しは、変えた後のキーで探す。 */
function reverse(e) {
  const key = e.mine ? (Object.values(e.mine)[0] ?? '').trim() || e.key : e.key;
  return { path: e.path, key: e.mine ? sameKey(e, key) : e.key, base: e.mine, mine: e.base, after: e.after ?? null };
}
const sameKey = (e, key) => key === (Object.values(e.base ?? {})[0] ?? '').trim() ? e.key : key;

/** 行末を手元のファイルに合わせる（Windows の git は CRLF で置く）。 */
function withEol(text, like) {
  if (!like || !like.includes('\r\n')) return text;
  return text.replace(/\r?\n/g, '\r\n');
}
