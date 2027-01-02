# 設定ファイルとスキン

vim-fps で自分好みに変えられるものは、次の 2 つにまとまっています。

| | 中身 | 形 |
|---|---|---|
| **設定ファイル** (`.vimfpsrc`) | `:set` の設定 (テーマも)、使うスキン、カスタムマッチの値、ホスト (`vimfps host`) のオプション | テキストファイル 1 つ。Vim の `vimrc` と同じ書き方 |
| **スキン** | テクスチャ (地面・壁などの画像)、効果音、UI の色 | `skin.json` のあるフォルダー 1 つ (または、それを固めた zip) |

**全部まとめて持ち運ぶ**には、ゲーム内で `:mkvimrc!` を実行します。`.vimfpsrc` と今のスキンが入った zip が 1 つできます。
別のブラウザーやスマートフォンでは、その zip をページにドロップすれば (または `:source` で選べば) 全部入ります。

- [設定ファイル (.vimfpsrc)](#設定ファイル-vimfpsrc)
- [スキン](#スキン)
- [ブラウザーの中の保存場所](#ブラウザーの中の保存場所)

---

## 設定ファイル (.vimfpsrc)

### 書き方

```vim
" vim-fps の設定ファイル。" から行末まではコメント
set adssens=30 forward=j      " :set と同じ。1 行に何個でも
set nocompass
set theme=95                  " テーマ (:theme で一覧。win95 や gta のような別の呼び方でも)
set fov=150                   " 視野角 (40〜360。120 を超えると魚眼)
set reverb=60                 " 響きの大きさ (0〜200%。nospatial で空間オーディオごと切る)
set speakers=5.1              " サラウンド (headphones / stereo / quad / 5.1 / 7.1 / auto)
set eq=ls100:+6,pk3k:+3:1.4   " イコライザー (プリセット名でも: set eq=bass)
skin neon                     " このブラウザーに入れたスキンを使う
custom bots=8 skill=4 rule=last time=15

" vimfps host が読む行 (ブラウザーでは使いません)
host bots=5 bot-skill=4 time-limit=15
host tunnel password=合言葉
host name=週末\ サーバー        " 空白は前に \ を付ける
host set theme=95 fov=90       " 参加者全員の設定をそろえる
```

- 1 行に 1 つのコマンド。行の先頭の `:` は書いても書かなくてもかまいません (`:set sens=8` も可)
- `"` で始まる語から行末まではコメントです (`password=a"b` のように語の途中の `"` は文字として扱います)
- 値に空白を入れるときは `\ ` と書きます (`\` の次の文字はそのまま。`\\` で `\` 自体)
- 間違った行はエラーとして行番号つきで表示し、残りの行はそのまま実行します (Vim と同じ)

### コマンド

| コマンド | 意味 | 読むもの |
|---|---|---|
| `set …` | `:set` と同じ ([設定の一覧](https://github.com/igarinpiano/vim-fps#設定-set)、ゲーム内の `:options`)。`set all&` ですべて初期値に戻す | ブラウザー |
| `skin 名前` | このブラウザーに入れたスキンを使う。`skin off` で使わない | ブラウザー |
| `custom キー=値 …` | カスタムマッチのフォームの値 (下の表) | ブラウザー |
| `host キー=値 …` | `vimfps host` のオプション ([下の表](#host-の項目)) | `vimfps host` |

`custom` の項目:

| キー | 値 | 既定 |
|---|---|---|
| `bots` | bot の数 0〜100 | 5 |
| `skill` | bot の強さ 1〜5 | 3 |
| `rule` | `ffa` (復活あり) / `last` (復活なし: 最後の 1 人が勝ち) | `ffa` |
| `time` | 試合の長さ (分) 1〜60 | 10 |
| `frags` | 終了キル数 0〜100 (0 で時間まで) | 25 |
| `ring` | `on` / `off` | `on` |
| `tanks` | `on` / `off` | `on` |
| `seed` | マップのシード 0〜99999 (0 でランダム) | 0 |

### ブラウザーで使う

| コマンド | 動作 |
|---|---|
| `:mkvimrc` | 今の状態 (変えた設定・スキン・カスタムマッチ・覚えている `host` の行) を `.vimfpsrc` としてダウンロード |
| `:mkvimrc!` | `.vimfpsrc` と今のスキン (`:texture` で貼った画像も入れて) をまとめた `vimfps-profile.zip` をダウンロード |
| `:source` | `.vimfpsrc` (か、それの入った zip) を選んで読み込む |
| `:source URL` | URL の `.vimfpsrc` や zip を読み込む |
| `:custom bots=8 rule=last` | カスタムマッチの値を変える (`:custom` だけならフォームを開く) |
| `:host` | 覚えている `host` の行を表示 |
| `:help config` | この説明の短い版 |

- ファイルをページへ**ドラッグ & ドロップ**しても読み込めます。`.vimfpsrc` (`_vimfpsrc`、`vimfpsrc`、`*.vim` でも可) はそのまま読み込み、zip とフォルダーは中のスキンを入れてから中の `.vimfpsrc` を読みます
- `:mkvimrc` が書くファイルは `set all&` で始まるので、読み込むと書き出したときと同じ状態に戻ります
- ブラウザーは `host` の行を使いませんが、読み込んだ分を覚えておき、`:mkvimrc` で書き戻します。ブラウザーとホストで 1 つのファイルを使い回せます
- ダウンロードするときに、ブラウザーによってはファイル名の先頭の `.` が外れたり `.txt` が付いたりします (`vimfpsrc.txt` など)。どの名前でも読み込めます。`vimfps host` で使うときは名前を `.vimfpsrc` に直してください

### vimfps host で使う

`vimfps host` は起動するとき、次の順で設定ファイルを探して `host` の行を読みます (ほかの行は飛ばします)。

1. `--config パス` で指定したファイル (無ければエラー)
2. `~/.vimfpsrc` (Windows では `%USERPROFILE%\.vimfpsrc`)
3. `~/_vimfpsrc`

```bash
vimfps config           # どのファイルを読むか、host に足されるオプションを表示
vimfps config --init    # ~/.vimfpsrc のひな形を作る (すでにあれば何もしない)
vimfps host --no-config # 設定ファイルを読まずに起動
```

- `host bots=5` は `--bots 5` と同じです。**コマンドラインで指定したほうが優先**します (`host bots=5` があっても `vimfps host --bots 9` なら 9)
- `tunnel` のようなスイッチは名前だけ書きます。`tunnel=off` と書けばその行では付けません
- `skin=` の相対パスは、設定ファイルのある場所から数えます
- 知らない項目や値の無い項目は、行番号つきの警告を出して飛ばします
- `host password=…` と `host admin=…` は平文でファイルに残ります。人に渡すファイルには書かないでください
- 引数なしで起動 (ダブルクリック) したときも `~/.vimfpsrc` を読みます

### host の項目

コマンドラインのオプション ([README](https://github.com/igarinpiano/vim-fps#友だちと遊ぶ-ホスト)) から `--` を取ったものです。`_` は `-` と同じに扱います (`bot_skill` = `bot-skill`)。

| 項目 | 例 | 意味 |
|---|---|---|
| `port` | `port=7777` | 待ち受けポート |
| `bind` | `bind=127.0.0.1` | 待ち受けアドレス |
| `tunnel` | `tunnel`、`tunnel=cloudflare` | インターネットに公開。方法を選ぶなら `tunnel=cloudflare` か `tunnel=codespaces` |
| `password` | `password=合言葉` | 合言葉 |
| `bots` | `bots=5` | bot の数 (0〜2000) |
| `bot-skill` | `bot-skill=4` | bot の強さ (1〜5) |
| `max-players` | `max-players=100` | 最大人数 (bot・観戦を除く。既定 1000) |
| `time-limit` | `time-limit=15` | 1 試合の分数 |
| `frag-limit` | `frag-limit=25` | このキル数で試合終了 |
| `seed` | `seed=42` | マップのシード |
| `name` | `name=vim-fps` | サーバー名 |
| `no-respawn` | `no-respawn` | 復活なし (最後の 1 人が勝つラウンド制) |
| `no-ring` | `no-ring` | リングなし |
| `no-tanks` | `no-tanks` | 戦車なし |
| `quality` | `quality=xhigh` | 試合の細かさ (`low` `medium` `high` `xhigh` `max`、既定 `high`) |
| `tick` | `tick=120` | 1 秒に試合を計算する回数 (30〜1000。`quality` の値の代わりに) |
| `send` | `send=60` | 1 秒に全員の位置を送る回数 (5〜1000。`quality` の値の代わりに) |
| `max-ai` | `max-ai=50` | 参加できる AI (MCP) の数 (1〜1000、既定 1000) |
| `ai-skill` | `ai-skill=4` | AI の参加者 (MCP) の腕前 (1〜5、既定 3) |
| `ai-range` | `ai-range=25` | AI の参加者に、敵の手がかり (文字・赤い ▼・地図・銃声の方角など) を出す距離 (m、0〜250、既定 10) |
| `ai-see` | `ai-see=picture` | AI の参加者に渡すもの: `both` (画像とテキスト、既定)・`picture` (画像のみ)・`text` (テキストのみ) |
| `no-ai` | `no-ai` | AI を参加させない |
| `set` | `set theme=95 fov=90 nocompass` | 参加者全員の設定をそろえる ([下](#全員の設定をそろえる-host-set))。行の終わりまでが設定です |
| `skin` | `skin=./my-skin` | 参加者全員に配るスキン ([下](#全員に配る-ホストのスキン)) |
| `web` | `web=embedded` | 配信する Web クライアント |
| `no-update-check` | `no-update-check` | 起動時に新しい版を確認しない |
| `no-network-check` | `no-network-check` | macOS: ファイアウォールの確認をしない |
| `admin` | `admin=igarin:8文字以上の鍵` | 管理者 (試合を開始・終了する人)。何回でも書けます。書かなければ起動のたびに鍵を作って表示 |
| `admin-port` | `admin-port=7778` | 管理ページを別のポートで配信 |
| `admin-bind` | `admin-bind=0.0.0.0` | 管理ページのポートの待ち受けアドレス (既定 `127.0.0.1`) |
| `admin-tunnel` | `admin-tunnel` | 管理ページを別の Quick Tunnel で公開 |
| `autostart` | `autostart` | 管理者を待たずに試合を始め、自動で次の試合へ (以前の動き) |
| `replay` | `replay`、`replay=~/replays` | 試合ごとに[リプレイ](https://github.com/igarinpiano/vim-fps#リプレイ)のファイルを保存する。書かなければ保存しません。フォルダーの既定は、ホストを起動した場所の `vimfps-replays` |

### 全員の設定をそろえる (host set)

`host set` の後に [`:set` の設定](https://github.com/igarinpiano/vim-fps#設定-set)を書くと、そのホストに来た全員がその設定になります。コマンドラインの `vimfps host --set theme=95 fov=90` と同じです。

```vim
host set theme=95              " 全員 Windows 95 風
host set fov=90 nocompass      " 何行でも、1 行に何個でも
host set nouserskin            " 各自のスキンと :texture を使わせない
```

- `set` の行 (`host` の付かないもの) は自分のブラウザーの設定で、参加者には配りません
- **ホストのページを開いている間**ずっと、各自の設定より優先されます。参加する前のタイトル画面にも、練習や射撃訓練場にも効きます。ほかのページ (公開版など) から `:connect` で接続した人には、接続している間だけ効きます
- 各自の設定は書き換えません。その間に `:set` や `:theme` で変えた分は保存され、ホストがそろえるのをやめるか、そのサーバーを出たあとに使われます
- 起動した後は、管理ページの「全員の画面」か `:`、またはホストの端末で変えられます。`set theme=gta6` ですぐ全員に反映 (タイトルや練習中の人には 2 秒以内に)、`set theme&` で theme だけそれぞれの設定に戻す、`set all&` で全部戻す、`set` だけで一覧
- コマンドラインの `--set` はファイルの分に重ねます (同じ設定はコマンドラインが優先)。ファイルの分を使わないときは `--set 'all&'` を先に書きます
- 値が正しくないとき・そろえられない設定のときは、使える値を表示して起動しません

| そろえられるもの | 設定 |
|---|---|
| 見た目 | `theme` `worldtheme` `userskin` `minimap` `fov` `compass` `markers` `nameplates` `hpbars` `dmgnum` `cardboard` `showcmd` `showfps` `netstat` |
| 視点の速さ | `sensitivity` `accelafter` `accel` `maxspeed` `adssens` `step` `aimdelay` `fastlook` `zoomsens` `turnangle` |
| 動きの滑らかさ | `adsanim` `moveaccel` `turnanim` `interp` (まとめて `smooth` / `nosmooth`) |
| 観戦 | `killcam` `autocam` `autopip` `pips` |

人や端末によって違うものは、いつも各自のままです: `name` `forward` `invert` `timeoutlen` `touch` `autojoin`、細かさ (`quality`)、音 (`volume` `speakers` `spatial` `reverb` `eq`)、揺れとアニメーション (`bob` `uianim`)。

**スキンもそろえる**とき:

| 書き方 | 全員の見た目と効果音 |
|---|---|
| `host set theme=95` | テーマのもの。各自のスキンと `:texture` は、見た目も効果音も使いません |
| `host skin=./my-skin set theme=xp` | ホストのスキン。`theme=95` のようにほかのテーマと組み合わせると、テーマの上にスキンが重なります |
| `host set nouserskin` | テーマは各自で選べて、スキンと `:texture` だけ使えません |

`theme` だけでは、3D の世界をいつもの見た目にしている人 (`:set noworldtheme`) の世界はそのままです。そこまでそろえるなら `host set theme=95 worldtheme` と書きます。

---

## スキン

スキンは、テクスチャ・効果音・UI の色をまとめたフォルダーです。中に `skin.json` を置き、使うファイルをそこからの相対パスで書きます。

```
neon/
├── skin.json
├── textures/
│   ├── grass.png
│   └── brick.jpg
└── sounds/
    └── boot.wav
```

```json
{
  "name": "neon",
  "textures": {
    "ground": "textures/grass.png",
    "wall": { "file": "textures/brick.jpg", "size": 3 },
    "sky": "textures/sky.jpg"
  },
  "sounds": {
    "startup": "sounds/boot.wav",
    "error2": "sounds/hit.ogg"
  },
  "ui": {
    "window": "#1e1e2e",
    "text": "#e0e0ff",
    "title-a": "#7a3cff",
    "crosshair": "#00ff66"
  }
}
```

- どの項目も省略できます。書いていないものは、下の段 (ホストのスキンや同梱の素材) のものが使われます
- `name` は `skin 名前` で選ぶときの名前です (空白は `-` になります)。省略するとフォルダーや zip の名前です
- ファイル名は半角英数字と `.` `_` `-` だけで、`/` で区切ったフォルダーの中も指せます。`..` や `.` で始まる名前、URL は使えません

**`skin.json` が無いフォルダー**も、ファイル名で読みます: `ground.png`・`wall-brick.jpg` のように貼る場所の名前で始まる画像はテクスチャに、`startup.wav`・`error2.ogg` のような名前の音声は効果音になります。

### textures (テクスチャ)

地形 (形) はそのままで、面の色を画像に置き換えます。`"場所": "ファイル"` か `"場所": { "file": "ファイル", "size": メートル }`。`size` は画像 1 枚が覆う大きさ (0.1〜500) で、小さいほど細かく繰り返します。

| 場所 | 面 | 既定の size |
|---|---|---|
| `ground` | 地面 | 8 |
| `wall` | 建物の壁 | 4 |
| `roof` | 屋根 | 4 |
| `rock` | 岩 | 3 |
| `cover` | 低い壁 (遮蔽物) | 3 |
| `crate` | 木箱 | 2 |
| `trunk` | 木の幹 | 1 |
| `fence` | 外周のフェンス | 4 |
| `leaves` | 木の葉 | 2 |
| `tank` | 戦車 | 2 |
| `sky` | 空 (横長のパノラマ画像。繰り返さない) | — |

画像は png / jpg / webp / gif / avif / bmp。1 枚 24 MB まで。当たり判定は変わりません。

### sounds (効果音)

| 場面 | 鳴るとき |
|---|---|
| `startup` | スポーンした時 (起動音) |
| `error` | キルされた時 (エラー音) |
| `error2` | 被弾した時 (ダメージを受けるたび。リングの外のダメージも) |
| `shutdown` | 試合が終わった時 (システム終了音) |

音声は wav / mp3 / ogg。どのスキンにも無い場面では何も鳴りません (`error2` だけは合成音が鳴ります)。銃声や足音は合成音で、差し替えられません。

音の高さごとの大きさ (低音を強くするなど) はスキンではなく、各自の設定の `set eq=…` で変えます (ヘッドホンや好みは人それぞれなので)。書き方はゲーム内の `:eq` か [README のイコライザー](https://github.com/igarinpiano/vim-fps#イコライザー-eq)。

### ui (画面の色)

画面の色を変えます (既定の欄は XP 風のもの)。値は CSS の色 (`#rrggbb`、`rgb(…)`、`hsl(…)`、色の名前、`linear-gradient(…)` など)。`font` / `mono` はフォント名の並び (`"Comic Sans MS", sans-serif`)。`url(…)` や `;` を含む値は使えません。

| キー | 場所 | 既定 |
|---|---|---|
| `bg` | デスクトップ (背景) | `#3a6ea5` |
| `window` | ウィンドウの地 | `#ece9d8` |
| `window-edge` | ウィンドウの枠 | `#0b45b8` |
| `title-a` | タイトルバー (中央) | `#0a5ee8` |
| `title-b` | タイトルバー (上端) | `#3d95ff` |
| `title-c` | タイトルバー (下端) | `#0645c8` |
| `text` | 文字 | `#000` |
| `muted` | 薄い文字 (ヒント) | `#555` |
| `select` | 選択中の行 | `#316ac5` |
| `taskbar-a` | タスクバー (上) | `#2a62db` |
| `taskbar-b` | タスクバー (下) | `#1c4bbf` |
| `start-a` | スタートボタン (上) | `#3f9b3f` |
| `start-b` | スタートボタン (下) | `#2b7a2b` |
| `tray` | タスクバー右端 | `#0f8ae8` |
| `crosshair` | 照準 (腰撃ち・構えたときの十字) | `#fff` |
| `font` | 文字のフォント | system-ui ほか |
| `mono` | 等幅フォント | ui-monospace ほか |

### 重なる順

スキンは項目ごとに重なります。下ほど優先です。

1. **同梱**: ゲームと一緒に配信されるもの (`web/assets/skin.json`。公開版では XP 風の効果音)
2. **ホスト**: `vimfps host --skin フォルダー` で配られるもの (そのホストのページにいるとき・接続したとき)
3. **テーマ**: `:theme 名前` で選んだもの (初期値の `xp` では、この段はありません)
4. **自分のスキン**: このブラウザーに入れて `:skin 名前` で選んだもの
5. **`:texture`**: 1 枚ずつ貼った画像 (テクスチャだけ)

たとえばホストが地面の画像を配っていても、自分のスキンに `ground` があればそちらが見えます。自分のスキンに `ground` が無ければホストの地面が見えます。

[テーマ](https://github.com/igarinpiano/vim-fps#テーマ-theme)は見た目がひとそろいになっているので、`xp` 以外を選んでいるあいだは、同梱とホストのテクスチャと UI の色は使いません (混ざって別の見た目になるのを避けるためです)。`:set noworldtheme` で 3D の世界をいつもの見た目にしているときは、同梱とホストのテクスチャが見えます。
自分のスキンの色は、テーマの中でも窓の地や文字などに効きます。タイトルバーやタスクバーのように、テーマが独自に描いているところは変わりません。
ホストが[全員のテーマをそろえている](#全員の設定をそろえる-host-set)ときは、4 と 5 は使わず、2 が 3 の上に重なります。全員が同じ見た目と効果音になります。`:set nouserskin` (ホストが `host set nouserskin` でそろえたときも) では、4 と 5 だけ使いません。

### スキンを入れる・使う

| コマンド | 動作 |
|---|---|
| `:skin` | 重なっているスキンと、このブラウザーに入っているスキンの一覧 |
| `:skin load` | zip、または `skin.json` と素材のファイルを選んで入れる |
| `:skin 名前` | そのスキンを使う |
| `:skin off` | 自分のスキンを使わない (ホストと同梱の分だけ) |
| `:skin export [名前]` | スキンを zip で書き出す (省略すると使用中のもの) |
| `:skin rm 名前` | このブラウザーから消す |

- **フォルダーか zip をページへドラッグ & ドロップ**すると、そのスキンが入って使用中になります。同じ名前のスキンは入れ替わります
- 入れたスキンはそのブラウザーに保存され (IndexedDB)、次に開いたときも使われます。ほかの人の画面には影響しません
- スキン全体で 64 MB まで。zip は無圧縮と deflate (普通の zip) に対応しています (暗号化・zip64 は不可)

### 全員に配る (ホストのスキン)

`vimfps host` にスキンのフォルダーを渡すと、ホストのページを開いた人にも、ほかのページから `:connect` で接続した人にも配ります。

```bash
vimfps host --skin ./neon
```

各自のスキンがあれば、その上に重なります。全員にこのスキンだけを使わせるには `--set theme=xp` か `--set nouserskin` を付けます ([全員の設定をそろえる](#全員の設定をそろえる-host-set))。

`~/.vimfpsrc` に `host skin=./neon` と書いても同じです。フォルダーは `skin/` という URL で配信され、ファイルは毎回ディスクから読むので、書き換えたら参加者がページを読み直すだけで反映されます。
`skin.json` が無い・JSON として正しくないときは、起動せずにエラーを表示します。

### 公開版・自分のサイトの同梱スキン

ゲームと一緒に配る素材は [`web/assets/`](https://github.com/igarinpiano/vim-fps/tree/main/web/assets) にあり、`web/assets/skin.json` がその内容です (ここを書き換えると、そのサイトやホストで遊ぶ全員の既定になります)。
`skin.json` を置いていない古い構成 (`web/assets/textures/pack.json` と `web/assets/sounds/<場面>.wav`) も、これまでどおり読みます。

---

## ブラウザーの中の保存場所

| 中身 | 場所 |
|---|---|
| `:set` の設定 (テーマも)、カスタムマッチ、使うスキンの名前、`host` の行 | localStorage の `vimfps.profile.v2` (1 つのキー) |
| スキン (画像・音声) と `:texture` の画像 | IndexedDB の `vimfps` |

どれもそのブラウザーの中だけにあり、サーバーには送りません。前の版の `vimfps.settings.v1` / `vimfps.custom.v1` は、最初に開いたときに `vimfps.profile.v2` へ移します。
ブラウザーを変えるとき・消える前に取っておくときは `:mkvimrc!` で zip に書き出してください。
