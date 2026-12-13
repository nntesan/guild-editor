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
  }

  async load() {
    this.snapshot = (await this.store.get('snapshot')) ?? null;
    this.edits = (await this.store.get('edits')) ?? [];
    this.rebuild();
  }

  async save() {
    await this.store.set('snapshot', this.snapshot);
    await this.store.set('edits', this.edits);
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
    record(this.edits, e);
    this.rebuild();
    await this.save();
  }

  /** 食い違いに答える（'mine'・'theirs'）。 */
  async settle(conflict, choice) {
    const i = this.edits.indexOf(conflict.edit);
    if (i < 0) return;
    const r = resolve(conflict.edit, conflict.theirs, choice);
    if (r === null) this.edits.splice(i, 1); else this.edits[i] = r;
    this.rebuild();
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
    const head = await gh.head();
    if (this.snapshot && this.snapshot.head === head) { this.snapshot.at = Date.now(); await this.save(); return { head, changed: 0 }; }
    const list = await gh.listFiles(head);
    const old = this.snapshot ?? { files: {}, shas: {} };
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
    this.snapshot = { head, files, shas, at: Date.now() };
    this.rebuild();
    await this.save();
    return { head, changed };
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
