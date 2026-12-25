// Themes (`:theme`): the look of the whole game at once. A theme is
//
//   - a part of its own in themes.css, for html[data-theme="…"]: windows,
//     task bar, HUD
//   - `words`: what the windows and messages say
//   - `world`: the colours, light, trees and surfaces of the 3D world
//     (render.js, worldart.js), and `post`: what is done to the finished
//     picture (post.js: dithering, four shades, letters, cells)
//   - `map`: the colours of the map window (mapview.js), and `minimap`,
//     whether a small one is on the screen unless `:set minimap` says
//   - `tunes`: the event sounds, as notes (audio.js)
//   - `hud`: read-outs of its own (themehud.js)
//
// Every part but the name can be left out. `xp` leaves out all of it: that
// is style.css and the game as it comes.
//
// Nothing here is a copy of anybody's artwork, font, logo or sound: the
// themes are drawn, worded and composed for this game, in the manner of
// what they are named after.
//
// Themes change how things look, never what can be known: whatever one
// shows (the minimap of gta6), `:set` gives to all of them.
//
// Pure data and functions: no DOM, testable with node --test.

/// What `words` get about a kill: { killer, victim, mine (you did it), self,
/// ring, how ("AR · ヘッドショット · 45 m") }; about a death: { name (you),
/// killer (or null), ring, how, count (seconds left, or null), kills };
/// about a result: { name, rank, tied (others share the place), total,
/// kills, deaths, won }.
/// Lines come back as [class, text, more text …] (themes.css styles the
/// classes; with `px` among them the text is set in big dots: capitals and
/// digits only, themedeco.js). `logo` is markup, or { px: 'IN BIG DOTS' }.

/// "2 位 / 8 人"; shared with others, "2 位タイ / 8 人".
const placed = (r) => `${r.rank} 位${r.tied ? 'タイ' : ''} / ${r.total} 人`;

// The word in letters made of letters.
const VIM_BANNER = [
  '       _                 __           ',
  '__   _(_)_ __ ___       / _|_ __  ___ ',
  "\\ \\ / / | '_ ` _ \\ ____| |_| '_ \\/ __|",
  ' \\ V /| | | | | | |____|  _| |_) \\__ \\',
  '  \\_/ |_|_| |_| |_|    |_| | .__/|___/',
  '                           |_|        ',
].join('\n');

const byWhom = (d) => (d.killer ? `${d.killer} に倒されました` : d.ring ? 'リングの外で力尽きました' : '自分の爆発で倒れました');
const secs = (d) => (d.count == null ? '' : String(d.count));

export const THEMES = [
  {
    name: 'xp',
    alias: ['winxp', 'windowsxp', 'luna', 'default'],
    title: 'Windows XP 風',
    desc: '青いタイトルバーと緑のスタートボタン (初期値)',
    chips: ['#3a6ea5', '#0a5ee8', '#ece9d8', '#3f9b3f'],
  },

  {
    name: '95',
    alias: ['win95', 'windows95', 'w95'],
    title: 'Windows 95 風',
    desc: '灰色の立体的な窓、青緑のデスクトップ、256 色の 3D',
    chips: ['#008080', '#c0c0c0', '#000080', '#ffffff'],
    words: {
      windows: {
        inventory: 'マイ ブリーフケース',
        cmdwin: 'ファイル名を指定して実行',
        customwin: 'カスタムマッチのプロパティ',
        themewin: '画面のプロパティ',
      },
      tag: 'マウス禁止。Vim のキーだけで戦う FPS',
      kill: (k) =>
        k.mine
          ? [`${k.victim} は不正な処理を行ったので強制終了しました`, k.how]
          : k.ring
            ? [`${k.victim} は応答しなくなりました`, k.how]
            : k.self
              ? [`${k.victim} は自分自身を強制終了しました`, k.how]
              : [`${k.killer} が ${k.victim} を強制終了しました`, k.how],
      death: (d) => [
        ['hl', ' vim-fps '],
        ['', ''],
        ['', '例外 0E が 0028:C0011E36 の VXD VIMFPS(01) + 00000E36 で発生しました。'],
        ['', '現在のプレイヤーは終了します。'],
        ['', ''],
        ['li', `*  ${byWhom(d)}`],
        ['li', `*  ${d.how}`],
        ['li', d.ring ? '*  マップ (m) で円を確かめ、早めに中へ入ってください。' : '*  遮蔽物に隠れるか、先に撃つと、このエラーは起きにくくなります。'],
        ['li', `*  あと ${secs(d) || '…'} 秒で再起動します。保存していない弾は失われます。`],
        ['', ''],
        ['key', '何かキーを押しても、待ち時間は変わりません _'],
      ],
      boot: () => [['', 'vim-fps 95 を起動しています...']],
    },
    world: {
      low: 0x2f8f2f,
      mid: 0x55aa44,
      high: 0xa8a850,
      outer: 0x3a9038,
      checker: 0.88,
      fog: 0xa9d4f0,
      wall: 0xb0b0b0,
      roof: 0x8a1f1f,
      rock: 0x8c8c94,
      cover: 0xa8a8a8,
      crate: 0xa06a30,
      trunk: 0x6b4226,
      fence: 0x70787c,
      leaves: 0x0e6b22,
      tank: 0x4d5c2c,
      ring: 0xff00ff,
      ringOpacity: 0.2,
      textures: {
        sky: { paint: 'clouds' },
        wall: { paint: 'brick', opts: { brick: '#a4402c', dark: '#7d2c1e', mortar: '#c9bfae' }, size: 3.2 },
        cover: { paint: 'blocks', opts: { a: '#a9a9a9', b: '#8b8b8b' }, size: 2 },
        crate: { paint: 'planks', opts: { a: '#b98142', b: '#8f5d28' }, size: 2 },
      },
      labels: { font: '"MS UI Gothic", "MS PGothic", IPAPGothic, Osaka, Arial, sans-serif', text: '#000', paper: '#ffffe1', edge: '#000', bar: { back: '#808080', empty: '#fff', high: '#000080', mid: '#808000', low: '#ff0000' }, damageEdge: '#000' },
      // 640 × 480 in 240 colours: 6 reds, 8 greens, 5 blues.
      post: { mode: 'dither', px: 2, levels: [6, 8, 5], crisp: true },
    },
    map: { ground: '#3f9a3a', wall: '#a4402c', roof: 'rgba(128,0,0,0.45)', cover: '#a9a9a9', crate: '#b98142', trunk: '#0b5a1a', ring: '#ff00ff', out: 'rgba(255,0,255,0.16)' },
    tunes: {
      startup: [
        [0, 392, 1.1, 'triangle', 0.1],
        [0.1, 587.33, 1.1, 'triangle', 0.09],
        [0.2, 783.99, 1.1, 'sine', 0.1],
        [0.32, 1174.66, 1.2, 'sine', 0.07],
        [0.46, 987.77, 1.4, 'sine', 0.07],
      ],
      error: [
        [0, 233.08, 0.5, 'triangle', 0.2],
        [0, 293.66, 0.5, 'triangle', 0.16],
        [0, 349.23, 0.5, 'triangle', 0.14],
        [0, 116.54, 0.5, 'sine', 0.2],
      ],
      error2: [[0, 1046.5, 0.3, 'triangle', 0.16], [0, 1567.98, 0.16, 'sine', 0.06]],
      shutdown: [
        [0, 783.99, 0.7, 'triangle', 0.1],
        [0.16, 587.33, 0.8, 'triangle', 0.1],
        [0.32, 440, 0.9, 'triangle', 0.1],
        [0.5, 293.66, 1.3, 'triangle', 0.12],
      ],
    },
  },

  {
    name: '7',
    alias: ['win7', 'windows7', 'aero', 'vista'],
    title: 'Windows 7 風',
    desc: 'すりガラスの窓と丸いスタートボタン',
    chips: ['#1b6fb8', '#cfe6f7', '#ffffff', '#5fb336'],
    words: {
      windows: { cmdwin: 'プログラムとファイルの検索', themewin: '個人設定' },
      death: (d) => [
        ['head', 'vim-fps は動作を停止しました'],
        ['sub', `問題が発生したため、プレイヤーが正しく動作しなくなりました。${byWhom(d)}。`],
        ['how', d.how],
        ['btn', `プレイヤーを再起動します${d.count == null ? '' : ` (${d.count})`}`],
      ],
    },
    world: {
      hemi: [0xe8f6ff, 0x7fae5a, 1.75],
      sun: [0xfffbe8, 1.75, 60, 100, 30],
      low: 0x4fae34,
      mid: 0x86c93f,
      high: 0xc4d66a,
      outer: 0x5cb03a,
      checker: 0.975,
      fog: 0xd6effb,
      wall: 0xf2f0ea,
      roof: 0x3f7fb0,
      rock: 0x9aa4ac,
      cover: 0xd8e2e8,
      crate: 0xc08a4a,
      trunk: 0x7a5636,
      fence: 0x9fb4c0,
      leaves: 0x3f9a35,
      crown: 'ball',
      textures: { sky: { paint: 'aero' } },
    },
    map: { ground: '#86c25a', wall: '#f7f5ef', roof: 'rgba(63,127,176,0.55)', trunk: '#3f9a35' },
    tunes: {
      startup: [
        [0, 440, 1.4, 'sine', 0.1],
        [0.14, 659.25, 1.4, 'sine', 0.1],
        [0.3, 739.99, 1.5, 'sine', 0.09],
        [0.5, 987.77, 1.9, 'sine', 0.08],
        [0.5, 1975.53, 1.2, 'sine', 0.02],
      ],
      error: [[0, 329.63, 0.35, 'sine', 0.18], [0.02, 164.81, 0.45, 'triangle', 0.16], [0.14, 246.94, 0.5, 'sine', 0.14]],
      error2: [[0, 698.46, 0.22, 'sine', 0.16], [0.03, 1396.91, 0.14, 'sine', 0.05]],
      shutdown: [[0, 987.77, 0.9, 'sine', 0.09], [0.16, 739.99, 0.9, 'sine', 0.09], [0.34, 659.25, 1, 'sine', 0.09], [0.54, 440, 1.5, 'sine', 0.1]],
    },
  },

  {
    name: 'gta6',
    alias: ['gta', 'gtavi', 'vice', 'グラセフ', 'グラセフ6'],
    title: 'GTA 6 風',
    desc: '夕焼けの街とヤシの木、手配度の星とミニマップ、WASTED',
    chips: ['#4a1d6b', '#ff4f9a', '#ff9d5c', '#2fd0c6'],
    hud: 'gta',
    minimap: true,
    words: {
      logo: '<span class="vi">VI</span><span class="m">M</span><span class="f">FPS</span>',
      tag: 'マウス禁止の無法地帯',
      windows: { inventory: '武器', mapwin: 'マップ', chatwin: 'メッセージ', cmdwin: 'チートコード', customwin: 'ジョブを作成', themewin: 'スタイル', resultwin: 'リザルト' },
      kill: (k) =>
        k.mine
          ? [`${k.victim} を始末した`, `+$1,000 · ${k.how}`]
          : k.ring
            ? [`${k.victim} は街の外で消えた`, k.how]
            : k.self
              ? [`${k.victim} は自分を吹き飛ばした`, k.how]
              : [`${k.killer} が ${k.victim} を始末した`, k.how],
      death: (d) => [
        ['big', 'WASTED'],
        ['sub', d.killer ? `${d.killer} にやられた` : d.ring ? '街の外に出すぎた' : '自分の爆弾にやられた'],
        ['how', d.how],
        ['count', d.count == null ? '病院へ搬送中…' : `病院へ搬送中… ${d.count}`],
      ],
      boot: () => [
        ['load', ''],
        ['sub', '治療費 −$250'],
      ],
      result: (r) => (r.won ? [['big', 'MISSION PASSED'], ['sub', 'リスペクト +']] : [['big fail', 'MISSION FAILED'], ['sub', placed(r)]]),
      ringwarn: (m, dps) => `街を出ようとしている — 円の中へ ${m} m (毎秒 −${dps})`,
    },
    world: {
      hemi: [0xffe0e6, 0xb887b0, 2.3],
      sun: [0xffbe86, 2.4, -90, 42, -60],
      low: 0x5fae68,
      mid: 0xa4c274,
      high: 0xf0d29c,
      outer: 0x86a868,
      checker: 0.97,
      fog: 0xffae86,
      wall: 0xf3e4d2,
      roof: 0x2f8f93,
      rock: 0xa88a90,
      cover: 0xf0d9c8,
      crate: 0xb0764a,
      trunk: 0xa98a66,
      fence: 0xd07aa0,
      leaves: 0x3f8a4c,
      tank: 0x6a5a4a,
      ring: 0xff3fa4,
      ringOpacity: 0.3,
      tracer: 0xfff0c0,
      crown: 'palm',
      // Each house in a colour of its own (its walls, its roof).
      tints: [0xff9fb8, 0x9fe3d6, 0xffd9a0, 0xb8a6f0, 0xfff0dc, 0x8fd0f2, 0xffb59a],
      roofTints: [0x2f9f9a, 0xd8567f, 0x3c7fb4, 0xe07a4a],
      labels: { paper: 'rgba(20,10,36,0.72)', bar: { back: 'rgba(20,10,36,0.8)', empty: '#4a3a58', high: '#ffffff', mid: '#ffc266', low: '#ff3b3b' }, damage: '#ffffff', head: '#ff3b6b', damageEdge: 'rgba(20,10,36,0.9)' },
      textures: {
        sky: { paint: 'sunset' },
        wall: { paint: 'deco', size: 4.4, tint: true },
        ground: { paint: 'grain', opts: { from: 0.86 }, size: 7, tint: true },
        trunk: { paint: 'palmbark', size: 1.2 },
        roof: { paint: 'slats', size: 2.4, tint: true },
      },
    },
    map: {
      ground: '#4b4a63',
      wall: '#e9d7e6',
      roof: 'rgba(214,170,214,0.55)',
      rock: '#6d6784',
      cover: '#8a83a3',
      crate: '#8f7f86',
      trunk: '#4f7d6a',
      fence: '#ff7ab8',
      ring: '#ff3fa4',
      next: '#ffd9ec',
      out: 'rgba(255,63,164,0.2)',
    },
    tunes: {
      startup: [[0, 55, 1.1, 'sawtooth', 0.09], [0, 110, 1.1, 'triangle', 0.16], [0.02, 659.25, 0.5, 'triangle', 0.07], [0.22, 987.77, 0.8, 'triangle', 0.06]],
      error: [
        [0, 98, 1.6, 'sine', 0.5, 32],
        [0, 146.83, 1.3, 'triangle', 0.18, 73],
        [0.02, 220, 1.2, 'sawtooth', 0.05, 104],
      ],
      error2: [[0, 180, 0.14, 'triangle', 0.3, 60], [0, 900, 0.05, 'square', 0.05]],
      shutdown: [
        [0, 110, 0.5, 'triangle', 0.16],
        [0, 554.37, 0.3, 'triangle', 0.12],
        [0.2, 659.25, 0.3, 'triangle', 0.12],
        [0.4, 880, 0.3, 'triangle', 0.12],
        [0.6, 82.41, 0.9, 'triangle', 0.18],
        [0.6, 830.61, 1.1, 'triangle', 0.12],
        [0.6, 1318.51, 1.1, 'sine', 0.05],
      ],
    },
  },

  {
    name: 'vim',
    alias: ['terminal', 'term', 'tty', 'cui', 'ascii', '端末'],
    title: 'Vim (端末) 風',
    desc: '3D の世界も文字で描く。ステータスラインと -- NORMAL --',
    chips: ['#16181d', '#a6e22e', '#66d9ef', '#f92672'],
    words: {
      logo: `<pre>${VIM_BANNER}</pre>`,
      windows: { title: '[無名]', inventory: ':registers', mapwin: ':map', chatwin: '-- 挿入 --', cmdwin: ':', customwin: 'custom.vim [+]', themewin: ':colorscheme', resultwin: 'results.log [RO]' },
      tag: 'VIM - Vi IMproved, First Person Shooter',
      mode: (label) => `-- ${label} --`,
      kill: (k) =>
        k.mine
          ? [`:bwipeout ${k.victim}`, k.how]
          : k.ring
            ? [`E37: ${k.victim}: no write since last ring`, k.how]
            : k.self
              ? [`${k.victim} :qa!`, k.how]
              : [`${k.killer} :bwipeout ${k.victim}`, k.how],
      death: (d) => [
        ['', 'Vim: Caught deadly signal SEGV'],
        ['', 'Vim: preserving files...'],
        ['', 'Vim: Finished.'],
        ['', ''],
        ['', `[1]    ${4096 + (d.kills || 0)} segmentation fault (core dumped)  vim-fps ${d.name}`],
        ['ps', `${d.name}@vim-fps:~$ `, 'dmesg | tail -1'],
        ['err', `vim-fps: killed by ${d.killer || (d.ring ? 'ring' : 'itself')} (${d.how}) error 4 in head.so`],
        ['ps', `${d.name}@vim-fps:~$ `, `sleep ${secs(d) || 1} && vim -r ${d.name}`],
      ],
      boot: (d) => [
        ['err', 'E325: ATTENTION'],
        ['', `Found a swap file by the name ".${d.name}.swp"`],
        ['', `          owned by: ${d.killer || 'root'}   host name: vim-fps`],
        ['', `While opening file "${d.name}"`],
        ['', ''],
        ['hi', `Swap file ".${d.name}.swp" already exists!`],
        ['hi', '[O]pen Read-Only, (E)dit anyway, (R)ecover, (D)elete it, (Q)uit, (A)bort: R'],
        ['', ''],
        ['', 'Recovery completed. You should check if everything is OK.'],
      ],
      result: (r) => [['line', `"results.log" ${r.total}L, ${r.won ? 'you are at the top' : `line ${r.rank} of ${r.total}`} --${r.total ? Math.round((r.rank / r.total) * 100) : 0}%--`]],
      ringwarn: (m, dps) => `W10: Warning: リングの外 — 円の中へ ${m} m (毎秒 −${dps} HP)`,
    },
    world: {
      hemi: [0xffffff, 0x88a070, 1.9],
      sun: [0xffffff, 1.9, 60, 100, 30],
      sky: 0x07090c,
      fog: 0x07090c,
      low: 0x3f8f3a,
      mid: 0x5fb04a,
      high: 0xb0ae62,
      outer: 0x3a7a38,
      checker: 0.72,
      wall: 0xe0c890,
      roof: 0xd06a50,
      rock: 0x8fa0b0,
      cover: 0xc9a86a,
      crate: 0xd08a3c,
      trunk: 0x9a6a3c,
      fence: 0x5f8fa8,
      leaves: 0x2faf5a,
      tank: 0x8aa040,
      ring: 0xf92672,
      ringOpacity: 0.14,
      marks: { seen: 0xf92672, spotted: 0xe6db74 },
      labels: { font: 'ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace', text: '#16181d', paper: '#e6db74', bar: { back: '#16181d', empty: '#3a3f4b', high: '#a6e22e', mid: '#fd971f', low: '#f92672' }, damage: '#ffffff', head: '#f92672', damageEdge: '#16181d' },
      textures: { sky: { paint: 'night' } },
      post: { mode: 'ascii', cell: [7, 13], crisp: true },
    },
    map: { ground: '#10151a', wall: '#e6db74', roof: 'rgba(230,219,116,0.28)', rock: '#75715e', cover: '#a59f85', crate: '#fd971f', trunk: '#2f7a35', fence: '#66d9ef', ring: '#f92672', out: 'rgba(249,38,114,0.2)', next: '#f8f8f2', pickup: { gun: '#66d9ef', medkit: '#f92672', grenade: '#a6e22e', ammo: '#e6db74' } },
    tunes: {
      startup: [[0, 760, 0.07, 'square', 0.05]],
      error: [[0, 760, 0.12, 'square', 0.08], [0.18, 760, 0.12, 'square', 0.08], [0.36, 380, 0.4, 'square', 0.08]],
      error2: [[0, 760, 0.05, 'square', 0.07]],
      shutdown: [[0, 760, 0.08, 'square', 0.06], [0.14, 1140, 0.16, 'square', 0.06]],
    },
  },

  {
    name: 'mac',
    alias: ['macintosh', 'classicmac', 'system6', '1bit'],
    title: '昔の Mac 風',
    desc: '白と黒だけ。網点の 3D と縞のタイトルバー、爆弾マーク',
    chips: ['#ffffff', '#000000', '#aaaaaa', '#555555'],
    words: {
      windows: { inventory: 'かばん', cmdwin: 'コマンドの入力', customwin: 'カスタムマッチ', themewin: 'コントロールパネル' },
      kill: (k) =>
        k.mine
          ? [`${k.victim} をゴミ箱に入れました`, k.how]
          : k.self
            ? [`${k.victim} は自分でゴミ箱に入りました`, k.how]
            : k.ring
              ? [`${k.victim} が見つかりません`, k.how]
              : [`${k.killer} が ${k.victim} をゴミ箱に入れました`, k.how],
      death: (d) => [
        ['bomb', ''],
        ['head', '申し訳ありません。プレイヤーエラーが起きました。'],
        ['sub', `${byWhom(d)} (${d.how})`],
        ['btn', '再起動'],
        ['id', `ID = 02${d.count == null ? '' : ` · あと ${d.count} 秒`}`],
      ],
    },
    world: {
      hemi: [0xffffff, 0x909090, 1.7],
      sun: [0xffffff, 1.9, 60, 100, 30],
      sky: 0xffffff,
      fog: 0xf4f4f4,
      low: 0x9a9a9a,
      mid: 0xb4b4b4,
      high: 0xd4d4d4,
      outer: 0xa4a4a4,
      checker: 0.9,
      wall: 0xe8e8e8,
      roof: 0x5a5a5a,
      rock: 0x8c8c8c,
      cover: 0xc0c0c0,
      crate: 0x7c7c7c,
      trunk: 0x3c3c3c,
      fence: 0x8a8a8a,
      leaves: 0x4a4a4a,
      tank: 0x3a3a3a,
      ring: 0x000000,
      ringOpacity: 0.35,
      player: 0x101010,
      textures: { sky: { paint: 'engraved' } },
      labels: { font: 'ChicagoFLF, Chicago, Charcoal, Unifont, Osaka, "MS PGothic", sans-serif', text: '#000', paper: '#fff', edge: '#000', bar: { back: '#000', empty: '#fff', high: '#000', mid: '#000', low: '#000' }, damage: '#fff', head: '#fff', damageEdge: '#000' },
      marks: { seen: ['#ffffff', '#000000'], spotted: ['#000000', '#ffffff'] },
      post: { mode: 'ink', px: 2, crisp: true },
    },
    map: {
      ground: '#ffffff',
      wall: '#000000',
      roof: 'rgba(0,0,0,0.3)',
      rock: '#606060',
      cover: '#404040',
      crate: '#404040',
      trunk: '#909090',
      fence: '#000000',
      ring: '#000000',
      out: 'rgba(0,0,0,0.14)',
      next: '#000000',
      shot: '#000000',
      tank: '#ffffff',
      driven: '#000000',
      view: '#ffffff',
      wedge: 'rgba(0,0,0,0.3)',
      player: '#000000',
      pickup: { gun: '#000000', medkit: '#000000', grenade: '#000000', ammo: '#000000' },
      signs: true,
      shades: ['#000000', '#ffffff'],
    },
    tunes: {
      startup: [[0, 196, 1.3, 'triangle', 0.16], [0, 293.66, 1.3, 'triangle', 0.12], [0, 392, 1.3, 'square', 0.03], [0, 493.88, 1.3, 'triangle', 0.09]],
      error: [[0, 311.13, 0.16, 'square', 0.1], [0.18, 233.08, 0.4, 'square', 0.1]],
      error2: [[0, 880, 0.09, 'square', 0.07]],
      shutdown: [[0, 587.33, 0.14, 'square', 0.06], [0.16, 493.88, 0.14, 'square', 0.06], [0.32, 392, 0.5, 'triangle', 0.16]],
    },
  },

  {
    name: 'gameboy',
    alias: ['gb', 'dmg', 'ゲームボーイ'],
    title: 'ゲームボーイ風',
    desc: '緑の 4 階調と大きなドット、GAME OVER',
    chips: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'],
    words: {
      logo: { px: 'VIM-FPS' },
      hand: 'E',
      windows: { title: 'VIM-FPS', inventory: 'ITEM', mapwin: 'MAP', chatwin: 'TALK', cmdwin: 'COMMAND', customwin: 'OPTION', themewin: 'PALETTE', resultwin: 'RESULT' },
      kill: (k) => (k.mine ? [`${k.victim} を たおした！ +100`, k.how] : k.self || k.ring ? [`${k.victim} は たおれた`, k.how] : [`${k.killer} ▶ ${k.victim}`, k.how]),
      death: (d) => [
        ['big px', 'GAME OVER'],
        ['sub', d.killer ? `${d.killer} に やられた` : d.ring ? 'リングの そとは あぶない！' : 'じばく してしまった'],
        ['how', d.how],
        ['count', `CONTINUE? ${secs(d)}`],
      ],
      boot: (d) => [['big px', 'READY?'], ['sub', `${d.name}  × ∞`]],
      result: (r) => [['big px', r.won ? 'YOU WIN!' : 'TRY AGAIN'], ['sub', `SCORE ${String(r.kills * 100).padStart(5, '0')}`]],
    },
    world: {
      hemi: [0xffffff, 0x909090, 1.7],
      sun: [0xffffff, 1.8, 60, 100, 30],
      sky: 0xffffff,
      fog: 0xf0f0f0,
      low: 0xa0a0a0,
      mid: 0xb4b4b4,
      high: 0xd2d2d2,
      outer: 0xa8a8a8,
      checker: 0.93,
      wall: 0xf0f0f0,
      roof: 0x505050,
      rock: 0x808080,
      cover: 0x9c9c9c,
      crate: 0x686868,
      trunk: 0x303030,
      fence: 0x787878,
      leaves: 0x444444,
      tank: 0x2c2c2c,
      ring: 0x202020,
      ringOpacity: 0.4,
      player: 0x080808,
      textures: { sky: { paint: 'pixelclouds', opts: { sky: '#ffffff', cloud: '#c8c8c8' } } },
      labels: { font: '"DotGothic16", "PixelMplus12", Unifont, "MS Gothic", "Osaka-Mono", monospace', text: '#9bbc0f', paper: '#0f380f', bar: { back: '#0f380f', empty: '#9bbc0f', high: '#306230', mid: '#306230', low: '#0f380f' }, damage: '#9bbc0f', head: '#9bbc0f', damageEdge: '#0f380f' },
      marks: { seen: ['#9bbc0f', '#0f380f'], spotted: ['#0f380f', '#9bbc0f'] },
      post: { mode: 'shades', px: 4, colors: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'], crisp: true },
    },
    map: {
      ground: '#9bbc0f',
      wall: '#0f380f',
      roof: 'rgba(48,98,48,0.8)',
      rock: '#306230',
      cover: '#306230',
      crate: '#306230',
      trunk: '#8bac0f',
      fence: '#0f380f',
      ring: '#0f380f',
      out: 'rgba(48,98,48,0.4)',
      next: '#0f380f',
      shot: '#0f380f',
      tank: '#8bac0f',
      driven: '#0f380f',
      you: '#9bbc0f',
      view: '#9bbc0f',
      wedge: 'rgba(15,56,15,0.35)',
      player: '#306230',
      pickup: { gun: '#0f380f', medkit: '#0f380f', grenade: '#0f380f', ammo: '#0f380f' },
      signs: true,
      shades: ['#0f380f', '#306230', '#8bac0f', '#9bbc0f'],
    },
    tunes: {
      startup: [[0, 987.77, 0.08, 'square', 0.08], [0.08, 1479.98, 0.5, 'square', 0.08]],
      error: [[0, 523.25, 0.12, 'square', 0.1], [0.13, 392, 0.12, 'square', 0.1], [0.26, 311.13, 0.12, 'square', 0.1], [0.39, 196, 0.5, 'square', 0.1]],
      error2: [[0, 330, 0.12, 'square', 0.12, 110]],
      shutdown: [[0, 659.25, 0.11, 'square', 0.08], [0.12, 783.99, 0.11, 'square', 0.08], [0.24, 1046.5, 0.11, 'square', 0.08], [0.36, 783.99, 0.11, 'square', 0.08], [0.48, 1318.51, 0.45, 'square', 0.08]],
    },
  },

  {
    name: 'minecraft',
    alias: ['mc', 'craft', 'マイクラ', 'マインクラフト'],
    title: 'マイクラ風',
    desc: 'ブロックの世界とハートの体力、ホットバー',
    chips: ['#79a6ff', '#5f9f35', '#866043', '#8b8b8b'],
    hud: 'craft',
    words: {
      logo: { px: 'VIM FPS', rough: true },
      // A different one each time.
      tag: ['マウス禁止！', 'hjkl で歩ける！', ':q で帰れる！', 'Esc は友だち！', '100% キーボード！', 'dd で爆発！', 'リングに注意！', ':wq では保存できない！'],
      windows: { cmdwin: 'コマンドを入力', customwin: '世界の新規作成', themewin: 'リソースパック' },
      kill: (k) =>
        k.ring
          ? [`${k.victim} は世界の外に落ちた`, k.how]
          : k.self
            ? [`${k.victim} は爆発に巻き込まれた`, k.how]
            : [`${k.victim} は ${k.killer} に射抜かれた`, k.how],
      death: (d) => [
        ['big', '死んでしまった！'],
        ['sub', d.killer ? `${d.name} は ${d.killer} に射抜かれた` : d.ring ? `${d.name} は世界の外に落ちた` : `${d.name} は爆発に巻き込まれた`],
        ['how', d.how],
        ['score', 'スコア: ', String((d.kills || 0) * 5)],
        ['btn', `リスポーン${d.count == null ? '' : ` (${d.count})`}`],
      ],
      boot: () => [['sub', '地形を読み込み中'], ['bar', '']],
      result: (r) => [['big', r.won ? '進捗を達成した！' : '試合終了'], ['sub', r.won ? '[いちばん撃った人]' : placed(r)]],
    },
    world: {
      hemi: [0xffffff, 0xa0a890, 1.9],
      sun: [0xffffff, 1.5, 40, 100, 70],
      low: 0xffffff,
      mid: 0xffffff,
      high: 0xf2f0dc,
      outer: 0x5f9a3c,
      checker: 0.965,
      sky: 0x79a6ff,
      fog: 0xb9d2ff,
      wall: 0x9b7a4a,
      roof: 0x6b5230,
      rock: 0x8b8b8b,
      cover: 0x8b8b8b,
      crate: 0xa8814c,
      trunk: 0x5f4a2b,
      fence: 0x8a6a3e,
      leaves: 0x3f7a26,
      tank: 0x4a7a3a,
      ring: 0x3fd8ff,
      crown: 'box',
      head: 'box',
      labels: { font: '"DotGothic16", "PixelMplus12", Unifont, "MS Gothic", "Osaka-Mono", monospace', paper: 'rgba(0,0,0,0.4)', bar: { back: '#000', empty: '#4a1616', high: '#ff4a3a', mid: '#ff4a3a', low: '#ff4a3a' }, damage: '#ffffff', head: '#ff5555', damageEdge: '#3f3f3f' },
      textures: {
        sky: { paint: 'blocksky' },
        ground: { paint: 'pixels', opts: { colors: ['#5d9b37', '#69a83f', '#568f33', '#74b34a', '#4f862e'] }, size: 4, pixel: true, tint: true },
        wall: { paint: 'pixelplanks', opts: { a: '#a88654', b: '#967444', gap: '#6e532f' }, size: 2, pixel: true },
        roof: { paint: 'pixelplanks', opts: { a: '#7a5c36', b: '#6a4f2d', gap: '#49351c' }, size: 2, pixel: true },
        rock: { paint: 'pixelcobble', opts: { a: '#8f8f8f', b: '#7a7a7a', gap: '#565656' }, size: 2, pixel: true },
        cover: { paint: 'pixelcobble', opts: { a: '#9a9a9a', b: '#868686', gap: '#5e5e5e' }, size: 2, pixel: true },
        crate: { paint: 'pixelcrate', size: 1.6, pixel: true },
        trunk: { paint: 'pixellog', size: 1, pixel: true },
        fence: { paint: 'pixelplanks', opts: { a: '#9a7a48', b: '#8a6a3c', gap: '#5e4626' }, size: 2, pixel: true },
        leaves: { paint: 'pixels', opts: { colors: ['#3f7a26', '#356a1f', '#4a8a2e', '#2c5a19', '#57983a'] }, size: 4, pixel: true },
      },
    },
    map: { ground: '#7fb238', wall: '#a88654', roof: '#6a4f2d', rock: '#707070', cover: '#a7a7a7', crate: '#8f7748', trunk: '#007c00', fence: '#6e532f', ring: '#3fd8ff', out: 'rgba(40,90,160,0.24)', pixel: 4 },
    tunes: {
      startup: [[0, 369.99, 0.35, 'triangle', 0.18], [0.16, 554.37, 0.35, 'triangle', 0.16], [0.32, 739.99, 0.6, 'triangle', 0.14]],
      error: [[0, 164.81, 0.18, 'square', 0.1, 82], [0.1, 110, 0.5, 'triangle', 0.28, 55]],
      error2: [[0, 240, 0.14, 'square', 0.09, 130]],
      shutdown: [
        [0, 659.25, 0.18, 'sine', 0.12],
        [0.09, 830.61, 0.18, 'sine', 0.12],
        [0.18, 987.77, 0.2, 'sine', 0.12],
        [0.27, 1318.51, 0.7, 'sine', 0.12],
        [0.27, 1975.53, 0.5, 'sine', 0.05],
      ],
    },
  },

  {
    name: 'rpg',
    alias: ['dq', 'famicom', 'fc', '8bit', 'ファミコン', 'ドラクエ'],
    title: 'ファミコン RPG 風',
    desc: '白い枠の黒い窓と、ひらがなのメッセージ',
    chips: ['#000000', '#ffffff', '#3cbcfc', '#c84c0c'],
    hud: 'rpg',
    words: {
      logo: { px: 'VIM QUEST' },
      tag: 'マウスを うしなった せかいの ものがたり',
      hand: 'E',
      windows: {
        title: 'ぼうけんのしょ',
        inventory: 'どうぐ',
        mapwin: 'せかいちず',
        chatwin: 'はなす',
        cmdwin: 'じゅもんを となえる',
        customwin: 'さくせん',
        themewin: 'きせかえ',
        resultwin: 'たたかいの きろく',
      },
      progress: { reload: 'たまを こめている…', heal: 'やくそうを つかった！', shell: 'ほうだんを こめている…' },
      kill: (k) =>
        k.ring
          ? [`${k.victim}は けっかいの そとで ちからつきた`, k.how]
          : k.self
            ? [`${k.victim}は じぶんを こうげきした！`, k.how]
            : [`${k.killer}の こうげき！`, `${k.victim}を たおした！ (${k.how})`],
      death: (d) => [
        ['', d.killer ? `${d.killer}の こうげき！` : d.ring ? 'けっかいの そとは どくの ぬまち だった！' : 'ばくだんは てもとで はじけた！'],
        ['', `つうこんの いちげき！ (${d.how})`],
        ['', `${d.name}は ちからつきた！`],
        ['more', d.count == null ? '▼' : `▼ ${d.count}`],
      ],
      boot: (d) => [
        ['', `おお ${d.name}よ！`],
        ['', 'たおれてしまうとは ふがいない…。'],
        ['', 'そなたに もういちど ちからを あたえよう！'],
      ],
      result: (r) =>
        r.won
          ? [['', `${r.name}は たたかいに かった！`], ['', `けいけんち ${r.kills * 12}ポイント かくとく！ ${r.kills * 35}ゴールドを てにいれた！`]]
          : [['', `${r.name}は ${r.rank}い${r.tied ? ' タイ' : ''} だった。`], ['', `それでも けいけんち ${r.kills * 12}ポイントを かくとくした！`]],
      ringwarn: (m, dps) => `けっかいの そとに いる！ なかへ ${m}m (まいびょう −${dps})`,
    },
    world: {
      hemi: [0xffffff, 0xb0b090, 1.8],
      sun: [0xffffff, 1.7, 60, 100, 30],
      sky: 0x5c94fc,
      fog: 0x9cc4fc,
      low: 0x00a800,
      mid: 0x4cc83c,
      high: 0xb8d048,
      outer: 0x00a000,
      checker: 0.86,
      wall: 0xe8b070,
      roof: 0xd02c1c,
      rock: 0xa8a8a8,
      cover: 0xd8a868,
      crate: 0xc87c2c,
      trunk: 0x885020,
      fence: 0xa86c38,
      leaves: 0x007800,
      tank: 0x586828,
      ring: 0xf83800,
      ringOpacity: 0.22,
      crown: 'ball',
      textures: {
        sky: { paint: 'pixelclouds', opts: { sky: '#5c94fc', cloud: '#ffffff' } },
        wall: { paint: 'brick', opts: { brick: '#e08850', dark: '#c86c34', mortar: '#7c3410' }, size: 2.6 },
        cover: { paint: 'blocks', opts: { a: '#c8b088', b: '#a08858' }, size: 1.8 },
      },
      labels: { font: '"DotGothic16", "PixelMplus12", Unifont, "MS Gothic", "Osaka-Mono", monospace', text: '#fcfcfc', paper: '#000', edge: '#fcfcfc', bar: { back: '#fcfcfc', empty: '#000', high: '#58d854', mid: '#fcd848', low: '#f83800' }, damage: '#fcfcfc', head: '#fcd848', damageEdge: '#000' },
      marks: { seen: 0xf83800, spotted: 0xfcd848 },
      post: { mode: 'dither', px: 4, levels: 5, spread: 0.35, crisp: true },
    },
    map: { ground: '#00a800', wall: '#fcfcfc', roof: '#d82800', rock: '#a8a8a8', cover: '#c8a068', crate: '#c87c2c', trunk: '#005800', fence: '#885020', ring: '#f83800', out: 'rgba(0,0,0,0.36)', pickup: { gun: '#3cbcfc', medkit: '#f83800', grenade: '#0058f8', ammo: '#fcd848' }, pixel: 4 },
    tunes: {
      startup: [[0, 523.25, 0.1, 'square', 0.07], [0.12, 523.25, 0.1, 'square', 0.07], [0.24, 783.99, 0.14, 'square', 0.07], [0.4, 698.46, 0.1, 'square', 0.07], [0.52, 1046.5, 0.4, 'square', 0.07], [0.52, 261.63, 0.4, 'triangle', 0.16]],
      error: [[0, 440, 0.2, 'square', 0.07], [0.22, 415.3, 0.2, 'square', 0.07], [0.44, 349.23, 0.2, 'square', 0.07], [0.66, 220, 0.7, 'triangle', 0.2]],
      error2: [[0, 420, 0.05, 'square', 0.1, 160], [0.06, 300, 0.08, 'square', 0.1, 100]],
      shutdown: [
        [0, 587.33, 0.1, 'square', 0.07],
        [0.12, 587.33, 0.1, 'square', 0.07],
        [0.24, 587.33, 0.1, 'square', 0.07],
        [0.36, 880, 0.3, 'square', 0.07],
        [0.7, 783.99, 0.1, 'square', 0.07],
        [0.82, 987.77, 0.1, 'square', 0.07],
        [0.94, 1174.66, 0.7, 'square', 0.07],
        [0.94, 293.66, 0.7, 'triangle', 0.16],
      ],
    },
  },

  {
    name: 'excel',
    alias: ['xls', 'xlsx', 'sheet', 'work', '表計算', '仕事'],
    title: '表計算 (仕事のふり)',
    desc: '3D の世界をセルの塗りつぶしで描く。上司が来ても安心',
    chips: ['#217346', '#ffffff', '#d4d4d4', '#ffc000'],
    hud: 'sheet',
    words: {
      logo: '<span class="v">vim-fps</span><span class="f">.xlsx</span>',
      tag: '第 4 四半期 射撃実績 (案)_最終_最終版2',
      windows: { title: 'ブックを開く', inventory: '名前の管理', mapwin: 'グラフ 1', chatwin: 'コメントの挿入', cmdwin: '関数の挿入', customwin: 'ページ設定', themewin: 'テーマの配色', resultwin: 'ピボットテーブル' },
      mode: (label) => `${{ NORMAL: '準備完了', VIEW: '参照', INSERT: '入力', COMMAND: '編集', SPECTATE: '閲覧専用' }[label] || 'ダイアログ'}  ${label}`,
      progress: { reload: '再計算しています (弾)', heal: '再計算しています (体力)', shell: '再計算しています (砲弾)' },
      kill: (k) =>
        k.mine
          ? [`${k.victim} の行を削除しました`, `${k.how} · この操作は元に戻せません`]
          : k.self || k.ring
            ? [`${k.victim} の行に #REF! があります`, k.how]
            : [`${k.killer} さんが ${k.victim} の行を削除しました`, k.how],
      death: (d) => [
        ['head', 'vim-fps.xlsx は応答していません'],
        ['sub', d.killer ? `${d.killer} さんがあなたの行を削除しました。` : d.ring ? '印刷範囲の外で作業していました。' : '循環参照が見つかりました (自分の爆発)。'],
        ['how', d.how],
        ['btn', `プログラムを再起動します${d.count == null ? '' : ` (${d.count})`}`],
        ['btn off', 'プログラムが応答するまで待ちます'],
      ],
      boot: () => [['sub', 'ブックを回復しています…'], ['bar', '']],
      ringwarn: (m, dps) => `印刷範囲の外です — ${m} 列 中へ (毎秒 −${dps} HP)`,
    },
    world: {
      hemi: [0xffffff, 0xd8e0d0, 2.1],
      sun: [0xffffff, 1.2, 60, 100, 30],
      sky: 0xffffff,
      fog: 0xffffff,
      low: 0xa9d08e,
      mid: 0xc6e0b4,
      high: 0xffe699,
      outer: 0xc6e0b4,
      checker: 0.93,
      wall: 0x5b9bd5,
      roof: 0xc55a11,
      rock: 0x8f8f8f,
      cover: 0xffc000,
      crate: 0xed7d31,
      trunk: 0x7f6000,
      fence: 0x7f7f7f,
      leaves: 0x548235,
      tank: 0x44546a,
      ring: 0xff5050,
      ringOpacity: 0.2,
      crown: 'ball',
      tints: [0x5b9bd5, 0xf4b183, 0xffd966, 0xbfbfbf, 0x9e8fd0, 0x9dc3e6],
      roofTints: [0x2f5597, 0xc55a11, 0xbf8f00, 0x7b7b7b],
      labels: { font: 'Calibri, "Yu Gothic", YuGothic, Meiryo, "Hiragino Sans", "Noto Sans JP", sans-serif', text: '#000', paper: '#fff', edge: '#217346', bar: { back: '#7f7f7f', empty: '#fff', high: '#63be7b', mid: '#ffeb84', low: '#f8696b' }, damage: '#c00000', head: '#c00000', damageEdge: '#fff' },
      marks: { seen: 0xff0000, spotted: 0xffc000 },
      post: { mode: 'cells', cell: [9, 6], crisp: true },
    },
    map: { ground: '#ffffff', wall: '#5b9bd5', roof: 'rgba(237,125,49,0.5)', rock: '#a5a5a5', cover: '#ffc000', crate: '#ed7d31', trunk: '#a9d18e', fence: '#7f7f7f', ring: '#c00000', out: 'rgba(192,0,0,0.1)', next: '#217346', you: '#217346', view: '#217346', wedge: 'rgba(33,115,70,0.2)' },
    tunes: {
      startup: [[0, 1318.51, 0.05, 'triangle', 0.06]],
      error: [[0, 349.23, 0.3, 'triangle', 0.16], [0, 440, 0.3, 'triangle', 0.1]],
      error2: [[0, 1200, 0.03, 'square', 0.05]],
      shutdown: [[0, 880, 0.14, 'sine', 0.1], [0.14, 1174.66, 0.3, 'sine', 0.1]],
    },
  },
];

export const DEFAULT_THEME = 'xp';
export const THEME_NAMES = THEMES.map((t) => t.name);

/// How names are compared: `Win95`, `win-95` and `win 95` are one.
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[\s_.-]+/g, '');

/// The theme of a name or one of its other names, or null.
export function findTheme(name) {
  const n = norm(name);
  if (!n) return null;
  return THEMES.find((t) => t.name === n) || THEMES.find((t) => (t.alias || []).some((a) => norm(a) === n)) || null;
}

/// Theme names that start like this (Tab in the command line): the names
/// themselves first; where none fits, the names their other names stand for.
export function completeTheme(prefix) {
  const p = norm(prefix);
  const own = THEME_NAMES.filter((n) => n.startsWith(p));
  if (own.length) return own;
  return THEMES.filter((t) => (t.alias || []).some((a) => norm(a).startsWith(p))).map((t) => t.name);
}
