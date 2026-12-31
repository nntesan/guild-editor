// 画面のファイルをしまい、電波がなくても開けるようにする。版を上げたら VERSION を変える。
const VERSION = 'guild-editor-33';
const FILES = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'icon.svg',
  'js/app.js', 'js/tsv.js', 'js/edits.js', 'js/model.js', 'js/check.js', 'js/sample.js', 'js/github.js', 'js/store.js', 'js/workspace.js', 'js/columns.js', 'js/acts.js', 'js/listview.js', 'js/localfs.js',
  'saga.html', 'saga.css', 'js/saga/app.js', 'js/saga/event.js', 'js/saga/model.js', 'js/saga/work.js', 'js/saga/people.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 画面のファイル：まず網から（新しい版を取る）、だめならしまったもの。GitHub の API はしまわない。
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {   // no-cache：ブラウザの10分のしまいを飛ばして、新しい版を確かめる
    const copy = r.clone();
    caches.open(VERSION).then(c => c.put(e.request, copy));
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
