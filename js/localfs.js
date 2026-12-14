// 手元モード：PC のフォルダ（D:\claude\guild）を File System Access API で直接読み書きする（Chrome・Edge）。
import { wanted } from './github.js';

const STAGE = 'GuildUnity/Assets/GuildScreen/Resources/stage.tsv';

export class LocalFs {
  constructor(dir) { this.dir = dir; }
  static supported() { return typeof window !== 'undefined' && 'showDirectoryPicker' in window; }
  get name() { return this.dir.name; }

  /** 読み書きの許し。ask は押したときだけ（ブラウザはボタンを押した時にしか聞けない）。 */
  async permitted(ask = false) {
    const o = { mode: 'readwrite' };
    let p = await this.dir.queryPermission(o);
    if (p !== 'granted' && ask) p = await this.dir.requestPermission(o);
    return p === 'granted';
  }

  /** guild のフォルダか（GuildSim/data がある）。 */
  async looksRight() {
    try { await this.handle('GuildSim/data', true); return true; } catch { return false; }
  }

  async handle(path, dir = false, create = false) {
    const parts = path.split('/');
    let h = this.dir;
    for (let i = 0; i < parts.length - 1; i++) h = await h.getDirectoryHandle(parts[i], { create });
    const last = parts.at(-1);
    return dir ? h.getDirectoryHandle(last, { create }) : h.getFileHandle(last, { create });
  }

  /** 読み込む表の一覧：[{ path, mtime }]。 */
  async list() {
    const out = [];
    const walk = async (h, base) => {
      for await (const [name, e] of h.entries()) {
        const p = base + '/' + name;
        if (e.kind === 'directory') await walk(e, p);
        else if (wanted(p)) out.push({ path: p, mtime: (await e.getFile()).lastModified });
      }
    };
    await walk(await this.handle('GuildSim/data', true), 'GuildSim/data');
    try { out.push({ path: STAGE, mtime: (await (await this.handle(STAGE)).getFile()).lastModified }); } catch { /* ない */ }
    return out;
  }

  async read(path) {
    const f = await (await this.handle(path)).getFile();
    const buf = new Uint8Array(await f.arrayBuffer());
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf);   // BOM も残す（書き戻しで一字も変えない）
  }

  /** 書いて、新しい日付を返す。 */
  async write(path, text) {
    const h = await this.handle(path, false, true);
    const w = await h.createWritable();
    await w.write(new TextEncoder().encode(text));
    await w.close();
    return (await h.getFile()).lastModified;
  }
}
