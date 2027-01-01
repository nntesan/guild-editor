# 表のエディタ（道具1）

Guild の表（`GuildSim/data` の .tsv と Unity の演出表）を、ブラウザで直して GitHub の main へ送る道具。旅先の Android タブレットでも、家の PC でも同じものを使う。設計は `GuildSim/docs/design-table-editor.md`。

- 素の HTML・CSS・JS（ビルドなし）。`index.html` を https の場所に置けば動く（GitHub Pages を予定）。
- 表はこのリポジトリに入れない。開いた後に、設定で貼ったトークンで GitHub から読む。
- しまい場所はブラウザの IndexedDB（取ってきた表・送っていない直し・設定）。電波がなくても開ける（Service Worker）。

## ファイル

| ファイル | 中身 |
|---|---|
| `js/tsv.js` | 表の読み書き。直していない行は一字も変えない |
| `js/edits.js` | 直しの記録と、行の鍵ごとの当てはめ（混ぜ・食い違い） |
| `js/model.js` | 表の全体と相互参照の索引（`#id`・`{>id}`・英字のキー・日本語の名前） |
| `js/check.js` | 誤り（`--text-check` の、表だけで分かる部分） |
| `js/sample.js` | 見本の文（`{who:は}` など、`Tx.Fill` と同じ決まり） |
| `js/workspace.js` | 取ってくる・直す・送る（画面から切り離してある） |
| `js/github.js` | GitHub の Git Data API |
| `js/app.js` | 画面 |

## 大河の年表（`saga.html`）

縦に年、横に立場と人を並べ、出来事を読み書きするページ。設計は `GuildSim/docs/design-saga-timeline.md`。中身は guild の `GuildSim/docs/saga/` から読む（**このリポジトリは公開なので、筋書きの中身は試験にも入れない**）。

| ファイル | 中身 |
|---|---|
| `js/saga/event.js` | 出来事のファイルの読み書きと、項目ごとの混ぜ |
| `js/saga/people.js` | 人の表の一行の読み書き（下書きと混ぜは出来事と同じ仕組み） |
| `js/saga/work.js` | 取ってくる・下書き・食い違い・送る |
| `js/saga/model.js` | 列・人（年ごとの年齢と立場）・貴族の表の重ね |
| `js/saga/app.js` | 画面 |

トークンは表のエディタと同じものを使う。写しと下書きは `saga.` で始まる名前で別にしまう。下書きは出来事ごとに `saga.draft:` ＋パスでしまい、別のタブが同じ下書きを書いていたら項目ごとに混ぜる（文がぶつかった分は「（別のタブの分）」の出来事として残す）。端末にしまえないときは一度つなぎ直し、だめなら赤い帯を出してしまえるまで試す。
- 「終わりの年」のある出来事は、始まりから終わりまで縦の帯で出る。帯の上の端は同じ出来事の札にそろう。帯を押しても開く。
- 始まりと終わりに、それぞれ季節を付けられる。期間の終わりも「この年の順」に「（終わり）」として並び、↑↓ で動かすと帯の下の端がその高さになる（動かすまでは、終わりの年の下の端まで）。
- 主な列と町は、いくつでも選べる（ファイルには「, 」で並べて書く）。主な列がいくつかある出来事は、そのどの列にも札が出る。
- 同じ年の出来事は「順」の番号で並び、先のものほど（別の列でも）上に出る。詳細の「この年の順」の ↑↓ で入れ替える。
- 詳細で人を押し「この人を直す」で、名前・生まれ年・没年・立場・人となりを直せる。新しい人は「人を並べる」の「＋ 新しい人」から。貴族（ゲームの表の人）は直せない。
- 貴族は、家ごとにも並べられる（「人を並べる」の「貴族の家」か、詳細で貴族を押して「家ごと並べる」）。家の列には、その家の出来事と、その年に家の人である人が関わる出来事が入る。縁組や継承で家を移った人は、その年から移った先の列に入る。生まれの札は両親ごとに分かれ、両親も「関わる人」に入る。
- 「大きな出来事だけ」を押すと、「大筋の柱」の印があるものだけになる（送っていない直しは、いつも出る）。

## 試験

```
GUILD_REPO=../guild node --test test/*.test.mjs
```

`guild` のリポジトリ（`GUILD_REPO`、なければ隣の `../guild`）の今の表を全部読んで書き戻し、一字も変わらないことも確かめる。

## 手元で開く

https でなくても `localhost` なら動く：`npx serve .` などで開き、設定にトークンを貼る。

## 使い始め（esan）

1. **Pages**：このリポジトリの Settings → Pages → Build and deployment → Source「Deploy from a branch」、Branch `claude/project-thread-nd17qz`・`/ (root)` → Save。1〜2 分で `https://nntesan.github.io/guild-editor/` が開ける。
2. **トークン**：GitHub 右上のアイコン → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token。
   - Token name：`guild-editor-tablet`、Expiration：30 日ほど
   - Repository access：Only select repositories → `nntesan/guild`
   - Permissions → Repository permissions → **Contents：Read and write**（Metadata は自動で Read）
   - Generate token → 出た `github_pat_…` を写す（この画面でしか見えない）
3. **タブレット**：Chrome で URL を開く → ⚙ にトークンを貼って「しまう」→「取ってくる」。Chrome のメニューの「ホーム画面に追加」でアプリのように置ける。
4. なくした・漏れたと思ったら、同じ画面でトークンを Delete すれば効かなくなる。
