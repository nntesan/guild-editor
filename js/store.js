// タブレットの中のしまい場所（IndexedDB の一つの箱に、名前つきで値を置く）。
// スマホのブラウザは、裏にいるあいだにつなぎを切ることがある。切れていたら一度つなぎ直してからやり直し、それでもだめなら必ず失敗を返す。
const DB = 'guild-editor';
const STORE = 'kv';
const WAIT = 8000;   // 返事のないまま止まったら、失敗とみなす
let dbp = null;

function open() {
  if (dbp) return dbp;
  const p = dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => {
      const db = r.result, drop = () => { if (dbp === p) dbp = null; };
      db.onclose = drop;
      db.onversionchange = () => { db.close(); drop(); };
      res(db);
    };
    r.onerror = () => rej(r.error);
  });
  return p;
}

/** 一つのトランザクションで f(箱, 返り値を置く関数) をする。書き終わる（complete）まで待つ。 */
async function run(mode, f) {
  for (let again = false; ; again = true) {
    let timer;
    try {
      return await Promise.race([
        open().then(db => new Promise((res, rej) => {
          const tx = db.transaction(STORE, mode);
          let out;
          tx.oncomplete = () => res(out);
          tx.onerror = tx.onabort = () => rej(tx.error ?? new Error('端末へのしまいが途中で止まった'));
          f(tx.objectStore(STORE), v => { out = v; });
        })),
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('端末のしまい場所から返事がない')), WAIT); }),
      ]);
    } catch (e) {
      dbp = null;
      if (again) throw e;
    } finally { clearTimeout(timer); }
  }
}

export const get = key => run('readonly', (s, out) => { const q = s.get(key); q.onsuccess = () => out(q.result); });
export const set = (key, value) => run('readwrite', s => { s.put(value, key); });

/** いまの値を読んで f(いまの値) に置き換える（undefined なら消す）。読みと書きのあいだに、ほかのタブは割り込めない。 */
export const update = (key, f) => run('readwrite', s => {
  const q = s.get(key);
  q.onsuccess = () => { const v = f(q.result); if (v === undefined) s.delete(key); else s.put(v, key); };
});

/** 名前が prefix で始まるものを全部、[名前, 値] で返す。 */
export const entries = prefix => run('readonly', (s, out) => {
  const xs = [], q = s.openCursor(IDBKeyRange.bound(prefix, prefix + '\uffff'));
  q.onsuccess = () => { const c = q.result; if (c) { xs.push([c.key, c.value]); c.continue(); } else out(xs); };
});
