//! HTTP + WebSocket host. Serves the embedded web client at `/`, the game at
//! `/ws`, the admin page's connection at `/admin/ws` (with a key; on its own
//! port with `--admin-port`), the host's skin (`--skin DIR`) at `/skin/`,
//! AI players' tools at `/mcp` (ai/), and runs one `Room` in a task at 60 Hz.
//! Lines typed into the terminal are admin commands (`help`).

use crate::guard::{Guard, No, Visitor, Waiting};
use crate::post::{AdminConn, Admins, Clients, Letter, Line, Post};
use crate::shared::Catalog;
use crate::tunnel::Sure;
use crate::wire::{Out, json};
use axum::Router;
use axum::extract::ws::{Message, Utf8Bytes, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use std::collections::HashMap;
use std::io::BufRead;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};
use vimfps_core::protocol::{AdminMsg, AdminOut, JoinUrl, Reach};
use vimfps_core::quality::{self, Pace};
use vimfps_core::{ClientId, ClientMsg, Config, Room, ServerMsg, Target};

/// `--tunnel`: by which way people come in from the internet.
#[derive(clap::ValueEnum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Via {
    /// 場所に合うほう: GitHub Codespaces の中では codespaces (だめなら cloudflare)、ほかでは cloudflare
    Auto,
    /// Cloudflare Quick Tunnel (cloudflared が必要)
    Cloudflare,
    /// GitHub Codespaces のポート (Codespaces の中だけ)
    Codespaces,
}

/// How many may play unless the host says otherwise.
const MAX_PLAYERS: usize = 1000;

#[derive(clap::Args, Clone)]
pub struct HostArgs {
    /// 待ち受けポート
    #[arg(short, long, default_value_t = 7777)]
    pub port: u16,
    /// 待ち受けアドレス (LAN に公開しないなら 127.0.0.1)
    #[arg(long, default_value = "0.0.0.0")]
    pub bind: IpAddr,
    /// インターネットに公開する (--tunnel だけなら auto)
    #[arg(long, value_enum, value_name = "方法", num_args = 0..=1, default_missing_value = "auto")]
    pub tunnel: Option<Via>,
    /// 合言葉 (招待 URL の #pw=... に入る)
    #[arg(long)]
    pub password: Option<String>,
    /// bot の数 (0〜2000。何体まで遅れないかは vimfps bench で測れます)
    #[arg(long, default_value_t = 0, value_parser = clap::value_parser!(u32).range(0..=vimfps_core::sim::MAX_BOTS as i64))]
    pub bots: u32,
    /// bot の強さ: 1 とても弱い / 2 弱い / 3 普通 / 4 強い (偏差撃ち) / 5 とても強い
    #[arg(long, default_value_t = 3, value_parser = clap::value_parser!(u8).range(1..=5))]
    pub bot_skill: u8,
    /// 最大人数 (bot・観戦を除く)
    #[arg(long, default_value_t = MAX_PLAYERS)]
    pub max_players: usize,
    /// 1 試合の長さ (分。0.5 以上)
    #[arg(long, default_value_t = 10.0, value_parser = minutes)]
    pub time_limit: f32,
    /// このキル数で試合終了 (1 以上)
    #[arg(long, default_value_t = 25, value_parser = clap::value_parser!(u32).range(1..))]
    pub frag_limit: u32,
    /// マップのシード (省略時はランダム)
    #[arg(long)]
    pub seed: Option<u64>,
    /// サーバー名
    #[arg(long, default_value = "vim-fps")]
    pub name: String,
    /// 復活なし: 最後の 1 人が勝つラウンド制。倒された人は倒した相手の視点で観戦
    #[arg(long)]
    pub no_respawn: bool,
    /// リングなし (既定: 段階的に縮む円の外にいるとダメージ)
    #[arg(long)]
    pub no_ring: bool,
    /// 戦車なし (既定: マップに 3 両)
    #[arg(long)]
    pub no_tanks: bool,
    /// AI の参加者 (MCP でつなぐ Claude Code や Muse など) を入れない
    #[arg(long)]
    pub no_ai: bool,
    /// AI の参加者は何体まで (--max-players には人と同じように数えます)
    #[arg(long, value_name = "N", default_value_t = crate::ai::MAX_AI, value_parser = clap::value_parser!(u32).range(1..=crate::ai::MAX_AI as i64))]
    pub max_ai: u32,
    /// AI の参加者の腕前 (反応・照準の速さと正確さ): 1 とても弱い 〜 5 とても強い。
    /// 作戦は AI が考えます。起動した後は管理コマンドの ai で変えられます
    #[arg(long, default_value_t = crate::ai::DEFAULT_SKILL, value_parser = clap::value_parser!(u8).range(1..=5))]
    pub ai_skill: u8,
    /// AI の参加者に、敵の手がかり (文字・赤い ▼・地図・銃声の方角) を出す距離 (m)。
    /// この中の敵とは、体が自動で戦います。もっと遠い敵は、AI が画像の中から自分で見つけます。
    /// 0: 手がかりなし、250: 見える敵すべて。管理コマンドの ai range で変えられます
    #[arg(long, value_name = "M", default_value_t = crate::ai::DEFAULT_RANGE, value_parser = clap::value_parser!(u32).range(0..=250))]
    pub ai_range: u32,
    /// AI の参加者に渡すもの: both 画像と文字、picture 画像だけ、text 文字だけ。
    /// 管理コマンドの ai see で変えられます
    #[arg(long, value_name = "both|picture|text", default_value = "both", value_parser = ["both", "picture", "text"])]
    pub ai_see: String,
    /// 試合の細かさ: low / medium (軽い、回線が細い) / high (ふつう) / xhigh (計算 120 回・送信 60 回) /
    /// max (計算はこのパソコンのできるかぎり、送信は参加者の画面に合わせて)。
    /// 細かいほど動きが新しくなめらかで、そのぶん CPU と通信量を使います。武器や bot の強さは同じです
    #[arg(long, value_name = "段階", default_value = quality::HIGH, value_parser = quality::LEVELS)]
    pub quality: String,
    /// 1 秒に試合を計算する回数 (--quality の値の代わりに)
    #[arg(long, value_name = "回", value_parser = clap::value_parser!(u32).range(30..=1000))]
    pub tick: Option<u32>,
    /// 1 秒に全員の位置を送る回数 (--quality の値の代わりに。計算の回数まで)
    #[arg(long, value_name = "回", value_parser = clap::value_parser!(u32).range(5..=1000))]
    pub send: Option<u32>,
    /// 起動時に新しいバージョンを確認しない
    #[arg(long)]
    pub no_update_check: bool,
    /// macOS: 起動時にファイアウォールが接続を通すか確認しない
    #[arg(long, env = "VIMFPS_NO_NETWORK_CHECK")]
    pub no_network_check: bool,
    /// 配信する Web クライアント: 公開版の URL (起動時と 10 分ごとに最新を取得)
    /// か、`embedded` (この CLI に埋め込まれた版)
    #[arg(long, env = "VIMFPS_WEB", default_value = crate::webclient::DEFAULT_WEB)]
    pub web: String,
    /// 参加者全員に配るスキン: skin.json のあるフォルダー (テクスチャ・効果音・UI の色)
    #[arg(long, value_name = "DIR")]
    pub skin: Option<std::path::PathBuf>,
    /// 参加者全員の設定をそろえる: ゲームの :set と同じ書き方で、
    /// --set theme=95 fov=90 nocompass のようにいくつでも。このホストのページか試合に
    /// いる間だけで、各自の設定は変わりません。起動した後は管理コマンドの set で変えられます
    #[arg(long, value_name = "設定", num_args = 1..)]
    pub set: Vec<String>,
    /// 設定ファイル (既定: ~/.vimfpsrc)。host の行をオプションとして読む
    #[arg(long, value_name = "PATH")]
    pub config: Option<std::path::PathBuf>,
    /// 設定ファイルを読まない
    #[arg(long)]
    pub no_config: bool,
    /// 管理者 (試合を開始・終了できる人。参加はせず観戦と管理だけ): 名前:鍵 (8 文字以上)。
    /// 複数回指定できます。省略すると鍵を 1 つ作って表示します
    #[arg(
        long = "admin",
        value_name = "名前:鍵",
        env = "VIMFPS_ADMIN",
        value_delimiter = ','
    )]
    pub admin: Vec<String>,
    /// 管理ページを別のポートで配信する (参加者用のポートでは管理できなくなります)
    #[arg(long, value_name = "PORT")]
    pub admin_port: Option<u16>,
    /// 管理ページのポートの待ち受けアドレス (--admin-port のとき)
    #[arg(long, default_value = "127.0.0.1")]
    pub admin_bind: IpAddr,
    /// 管理ページを別の Cloudflare Quick Tunnel で公開する (--admin-port の指定がなければ PORT+1)
    #[arg(long)]
    pub admin_tunnel: bool,
    /// 管理者を待たずに試合を始め、結果のあとも自動で次の試合へ進む
    #[arg(long)]
    pub autostart: bool,
    /// 試合ごとにリプレイのファイルを保存する (ブラウザーのページに落とすと再生できます。
    /// フォルダーを書かなければ、いまの場所の vimfps-replays)
    #[arg(long, value_name = "フォルダー", num_args = 0..=1, default_missing_value = crate::replay::FOLDER)]
    pub replay: Option<std::path::PathBuf>,
}

/// The length of a match in minutes: half a minute at least.
fn minutes(text: &str) -> Result<f32, String> {
    match text.parse::<f32>() {
        Ok(m) if m.is_finite() && m >= 0.5 => Ok(m),
        Ok(_) => Err("0.5 分以上で指定してください".into()),
        Err(_) => Err("分の数で指定してください".into()),
    }
}

impl Default for HostArgs {
    fn default() -> Self {
        HostArgs {
            port: 7777,
            bind: IpAddr::from([0, 0, 0, 0]),
            tunnel: None,
            password: None,
            bots: 0,
            bot_skill: 3,
            max_players: MAX_PLAYERS,
            time_limit: 10.0,
            frag_limit: 25,
            seed: None,
            name: "vim-fps".into(),
            no_respawn: false,
            no_ring: false,
            no_tanks: false,
            no_ai: false,
            max_ai: crate::ai::MAX_AI,
            ai_skill: crate::ai::DEFAULT_SKILL,
            ai_range: crate::ai::DEFAULT_RANGE,
            ai_see: "both".into(),
            quality: quality::HIGH.into(),
            tick: None,
            send: None,
            no_update_check: false,
            no_network_check: false,
            web: crate::webclient::DEFAULT_WEB.into(),
            skin: None,
            set: Vec::new(),
            config: None,
            no_config: false,
            admin: Vec::new(),
            admin_port: None,
            admin_bind: IpAddr::from([127, 0, 0, 1]),
            admin_tunnel: false,
            autostart: false,
            replay: None,
        }
    }
}

pub enum Event {
    Join {
        name: String,
        password: Option<String>,
        protocol: u32,
        spectate: bool,
        /// Played by an AI (ai/), which everyone is told.
        ai: bool,
        /// How often their screen shows a picture (0: not known).
        hz: f32,
        tx: Line,
        /// Who they are now, and what they are called: names are cleaned, and
        /// no two are alike.
        reply: oneshot::Sender<Result<(ClientId, String), String>>,
    },
    Msg(ClientId, ClientMsg),
    Leave(ClientId),
    /// An admin page signed in (its key checked).
    AdminJoin {
        name: String,
        /// The short form it can read (wire.rs).
        wire: u32,
        tx: mpsc::Sender<Out>,
        reply: oneshot::Sender<u32>,
    },
    AdminMsg(u32, AdminMsg),
    AdminLeave(u32),
    /// Where players join has changed: the open admin pages are told.
    Addresses,
    /// A line typed into the host's terminal.
    Terminal {
        line: String,
        reply: oneshot::Sender<String>,
    },
}

#[derive(Clone)]
struct AppState {
    events: mpsc::Sender<Event>,
    info: Arc<serde_json::Value>,
    /// Behind cloudflared: who calls is in a header of its.
    tunnel: Arc<AtomicBool>,
    web: crate::webclient::Shared,
    /// `--skin DIR`, resolved (files are read from disk on each request, so
    /// edits show on the next reload).
    skin: Option<Arc<std::path::PathBuf>>,
    gate: Arc<crate::admin::Gate>,
    guard: Arc<Guard>,
    /// Serves the admin page's connection (the players' port does unless
    /// --admin-port is given).
    admin: bool,
    /// The admin port's listener: `/` is the admin page.
    admin_root: bool,
    /// `/match.json`: the match's phase (kept up to date by the game loop).
    status: Status,
    /// So many messages a second one may send: two for each tick.
    words: f32,
}

pub type Status = Arc<std::sync::RwLock<Arc<str>>>;

/// Where players join, for the admin page and for AI players: the addresses,
/// the one that gets farthest first, and what to add to the admin page's own
/// (see `AdminWelcome`). The one on the internet comes later, or goes.
#[derive(Clone, Default)]
pub struct Join {
    all: Arc<std::sync::RwLock<(Vec<JoinUrl>, Option<String>)>>,
    /// Where this port is found from outside even if nobody asked for that
    /// (a codespace forwards it by itself).
    pub relay: Option<String>,
}

impl Join {
    pub fn relayed(relay: Option<String>) -> Join {
        Join {
            relay,
            ..Join::default()
        }
    }

    pub fn now(&self) -> (Vec<JoinUrl>, Option<String>) {
        let v = self.all.read();
        v.unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }

    fn change(&self, how: impl FnOnce(&mut (Vec<JoinUrl>, Option<String>))) {
        let v = self.all.write();
        how(&mut v.unwrap_or_else(std::sync::PoisonError::into_inner));
    }

    /// The address on the internet from now on (None: there is none).
    pub fn internet(&self, url: Option<String>) {
        self.change(|(urls, _)| {
            urls.retain(|j| j.reach != Reach::Internet);
            if let Some(url) = url {
                urls.insert(0, join_url(Reach::Internet, url));
            }
        });
    }
}

fn join_url(reach: Reach, url: String) -> JoinUrl {
    let qr = crate::tunnel::qr_rows(&url);
    JoinUrl { reach, url, qr }
}

/// The skin folder: resolved, with a readable skin.json. Returns (folder,
/// the skin's name).
fn open_skin(dir: &std::path::Path) -> Result<(std::path::PathBuf, String), String> {
    let root = std::fs::canonicalize(dir)
        .map_err(|e| format!("スキンのフォルダーがありません: {} ({e})", dir.display()))?;
    let manifest = root.join("skin.json");
    let text = std::fs::read_to_string(&manifest).map_err(|e| {
        format!(
            "{} を読めません ({e})。スキンのフォルダーには skin.json が要ります",
            manifest.display()
        )
    })?;
    let json: serde_json::Value = serde_json::from_str(&text)
        .map_err(|e| format!("{} が JSON として正しくありません: {e}", manifest.display()))?;
    let name = json
        .get("name")
        .and_then(|n| n.as_str())
        .filter(|n| !n.trim().is_empty())
        .map(|n| n.trim().chars().take(40).collect())
        .unwrap_or_else(|| {
            root.file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "host".into())
        });
    Ok((root, name))
}

pub fn run(args: HostArgs) -> i32 {
    // Before the socket is opened: a firewall that turns players away tells
    // neither side, so see to it before anyone waits.
    if !args.no_network_check
        && !args.bind.is_loopback()
        && let Some((state, program)) = crate::firewall::incoming()
    {
        crate::firewall::settle(state, &program);
    }
    #[cfg(unix)]
    more_files();
    let rt = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("error: {e}");
            return 1;
        }
    };
    rt.block_on(host(args))
}

/// Everybody connected is an open file, and a program may have only so many
/// (often 256, until it asks for more): then nobody else gets in.
#[cfg(unix)]
fn more_files() {
    use rustix::process::{Resource, Rlimit, getrlimit, setrlimit};
    /// macOS gives no more than this.
    const WANTED: u64 = 10_240;
    let now = getrlimit(Resource::Nofile);
    let most = now.maximum.map_or(WANTED, |m| m.min(WANTED));
    if now.current.is_some_and(|n| n < most) {
        let more = Rlimit {
            current: Some(most),
            ..now
        };
        let _ = setrlimit(Resource::Nofile, more);
    }
}

impl HostArgs {
    /// How finely the match is worked out and told.
    fn pace(&self) -> Pace {
        let mut pace = Pace::of(&self.quality).unwrap_or_default();
        if let Some(n) = self.tick {
            pace.tick = n as f32;
        }
        if let Some(n) = self.send {
            pace.send = Some(n as f32);
        }
        pace
    }
}

async fn host(args: HostArgs) -> i32 {
    let seed = args.seed.unwrap_or_else(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(1)
            % 100_000
    });
    let mut cfg = Config {
        seed,
        time_limit: (args.time_limit * 60.0).max(30.0),
        frag_limit: args.frag_limit.max(1),
        max_players: args.max_players.max(1),
        password: args.password.clone().filter(|p| !p.is_empty()),
        practice: false,
        bots: args.bots,
        respawn: !args.no_respawn,
        range: false,
        bot_skill: args.bot_skill,
        ring: !args.no_ring,
        tanks: !args.no_tanks,
        managed: !args.autostart,
        shared: Vec::new(),
        pace: args.pace(),
    };
    let admins = match crate::admin::parse_admins(&args.admin) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("error: {e}");
            return 1;
        }
    };
    let admin_port = args
        .admin_port
        .or(args.admin_tunnel.then(|| args.port.wrapping_add(1)));
    if admin_port == Some(args.port) {
        eprintln!(
            "error: --admin-port は参加者用のポート ({}) と別にしてください",
            args.port
        );
        return 1;
    }
    let space = crate::codespace::Codespace::here();
    if args.tunnel == Some(Via::Codespaces) && space.is_none() {
        eprintln!(
            "error: --tunnel codespaces は GitHub Codespaces の中でだけ使えます (ほかでは --tunnel cloudflare)"
        );
        return 1;
    }
    let skin = match args.skin.as_deref().map(open_skin).transpose() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("error: {e}");
            return 1;
        }
    };
    let addr = SocketAddr::new(args.bind, args.port);
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("error: {addr} で待ち受けできません: {e}");
            return 1;
        }
    };
    let admin_listener = match admin_port {
        Some(port) => {
            let addr = SocketAddr::new(args.admin_bind, port);
            match tokio::net::TcpListener::bind(addr).await {
                Ok(l) => Some(l),
                Err(e) => {
                    eprintln!("error: 管理ページ用の {addr} で待ち受けできません: {e}");
                    return 1;
                }
            }
        }
        None => None,
    };

    let (ev_tx, ev_rx) = mpsc::channel::<Event>(8192);
    let info = serde_json::json!({
        "name": args.name,
        "version": vimfps_core::VERSION,
        "protocol": vimfps_core::PROTOCOL,
        "password": cfg.password.is_some(),
        "respawn": cfg.respawn,
        "bots": cfg.bots,
        "bot_skill": cfg.bot_skill,
        "ring": cfg.ring,
        "tanks": cfg.tanks,
        "skin": skin.as_ref().map(|(_, name)| name.clone()),
        "managed": cfg.managed,
    });
    let source = args.web.clone();
    let files = tokio::task::spawn_blocking(move || crate::webclient::initial(&source))
        .await
        .unwrap_or_else(|_| crate::webclient::Files::embedded());
    let web_label = files.label.clone();
    let web: crate::webclient::Shared = Arc::new(std::sync::RwLock::new(Arc::new(files)));
    cfg.shared = match Catalog::of(&web).apply(&[], &args.set.join(" ")) {
        Ok(set) => set,
        Err(e) => {
            eprintln!("error: --set {e}");
            return 1;
        }
    };
    crate::webclient::spawn_refresh(args.web.clone(), web.clone());
    let gate = Arc::new(crate::admin::Gate::new(admins));
    let guard = Arc::new(Guard::new(cfg.password.clone()));
    let status: Status = Arc::new(std::sync::RwLock::new(Arc::from("{}")));
    let tunnel = Arc::new(AtomicBool::new(false));
    let state = AppState {
        web: web.clone(),
        events: ev_tx.clone(),
        info: Arc::new(info),
        tunnel: tunnel.clone(),
        skin: skin.as_ref().map(|(root, _)| Arc::new(root.clone())),
        gate: gate.clone(),
        guard: guard.clone(),
        admin: admin_listener.is_none(),
        admin_root: false,
        status: status.clone(),
        words: cfg.pace.tick.max(60.0) * 2.0,
    };
    let server_name = args.name.clone();
    let join = Join::relayed(space.as_ref().map(|s| s.url(args.port)));
    let replay = crate::replay::Switch::new(args.replay.as_deref());
    let ai = Arc::new(crate::ai::Terms::new(
        if args.no_ai { 0 } else { args.ai_skill },
        args.max_ai,
        args.ai_range,
        crate::ai::See::parse(&args.ai_see).unwrap_or(crate::ai::See::Both),
    ));
    let game = Game::start(game_loop(
        cfg.clone(),
        ev_rx,
        server_name,
        status,
        Around {
            web,
            ai: ai.clone(),
            join: join.clone(),
            replay: replay.clone(),
        },
    ));
    let _game = match game {
        Ok(game) => game,
        Err(e) => {
            eprintln!("error: {e}");
            return 1;
        }
    };
    let door = crate::ai::mcp::Door {
        hub: Arc::new(crate::ai::Hub::new(ev_tx.clone(), ai, guard)),
        join: join.clone(),
        tunnel: tunnel.clone(),
    };
    let mcp = Router::new()
        .route(
            "/mcp",
            axum::routing::post(crate::ai::mcp::post)
                .get(crate::ai::mcp::get)
                .options(crate::ai::mcp::options)
                .fallback(crate::ai::mcp::no_method),
        )
        .route("/clip/{name}", get(crate::ai::mcp::clip))
        .layer(axum::extract::DefaultBodyLimit::max(
            crate::ai::mcp::MAX_BODY,
        ))
        .with_state(door);

    let app = Router::new()
        .route("/ws", get(ws_handler))
        .route("/admin/ws", get(admin_ws_handler))
        .route("/server-info.json", get(server_info))
        .route("/match.json", get(match_status))
        .route("/skin/{*path}", get(skin_file))
        .fallback(static_file)
        .with_state(state.clone())
        .merge(mcp);
    let admin_app = admin_listener.as_ref().map(|_| {
        Router::new()
            .route("/admin/ws", get(admin_ws_handler))
            .route("/server-info.json", get(server_info))
            .fallback(static_file)
            .with_state(AppState {
                tunnel: Arc::new(AtomicBool::new(args.admin_tunnel)),
                admin: true,
                admin_root: true,
                ..state.clone()
            })
    });

    println!("vim-fps v{} — マップ seed {seed}", vimfps_core::VERSION);
    if cfg.pace != Pace::default() {
        println!("  細かさ:   {}", fineness(&args.quality, &cfg.pace));
    }
    let pw_frag = cfg
        .password
        .as_ref()
        .map(|p| format!("#pw={}", url_encode(p)))
        .unwrap_or_default();
    println!("  このPC:   http://localhost:{}/{pw_frag}", args.port);
    let lan = match args.bind {
        ip if ip.is_unspecified() => lan_ip(),
        ip => (!ip.is_loopback()).then_some(ip),
    }
    .map(|ip| format!("http://{}/{pw_frag}", SocketAddr::new(ip, args.port)));
    if let Some(url) = &lan {
        println!("  LAN:      {url}");
    }
    if args.tunnel.is_some() {
        println!("  インターネット: 準備中… (開けるようになったら、下に URL を出します)");
    } else if space.is_some() {
        println!(
            "  インターネット: まだ入れません (GitHub Codespaces の中です。--tunnel を付けると公開します)"
        );
    }
    let local = format!("http://localhost:{}/{pw_frag}", args.port);
    let nearby = lan.map(|u| join_url(Reach::Lan, u));
    let addresses = nearby.into_iter().chain([join_url(Reach::Local, local)]);
    let here = admin_port.is_none().then(|| format!("/{pw_frag}"));
    join.change(|j| *j = (addresses.collect(), here));
    if !args.no_ai && args.tunnel.is_none() {
        tell_ai(&join);
    }
    // Where the admin page is.
    let bases = match admin_port {
        Some(p) => {
            let host = if args.admin_bind.is_unspecified() || args.admin_bind.is_loopback() {
                "localhost".to_string()
            } else {
                args.admin_bind.to_string()
            };
            // (A forwarded port that only the codespace's owner can open.)
            let mine = space.as_ref().filter(|_| args.admin_bind.is_loopback());
            let mine = mine.map(|s| format!("{}/admin.html", s.url(p)));
            let first = format!("http://{host}:{p}/admin.html");
            [Some(first), mine].into_iter().flatten().collect()
        }
        None => vec![format!("http://localhost:{}/admin.html", args.port)],
    };
    for line in admin_lines(&bases, gate.admins(), false) {
        println!("{line}");
    }
    let bases = Arc::new(std::sync::RwLock::new(bases));
    if args.replay.is_some()
        && let Ok(text) = replay.command("")
    {
        println!("{text}");
    }
    if !args.no_update_check && std::env::var_os("VIMFPS_NO_UPDATE_CHECK").is_none() {
        tokio::task::spawn_blocking(crate::update::notify_if_newer);
    }
    println!("  Web クライアント: {web_label}");
    if let Some((root, name)) = &skin {
        println!("  スキン:   {name} ({})", root.display());
    }
    if !cfg.shared.is_empty() {
        println!(
            "  全員の設定: {} (参加者がこのホストのページか試合にいる間だけ。set で変えられます)",
            crate::shared::text(&cfg.shared)
        );
    }
    if cfg.managed {
        println!(
            "試合は管理者が開始します (管理ページ、またはこの端末で start)。参加者はそれまで待機中です"
        );
    } else {
        println!("--autostart: 試合は自動で始まり、続けて次の試合へ進みます");
    }
    println!("この端末で help と入力すると管理コマンドの一覧が出ます。Ctrl+C で終了します");
    let way = Way {
        port: args.port,
        frag: pw_frag,
        join,
        events: ev_tx.clone(),
        ai: !args.no_ai,
        admin: admin_port.is_none(),
        gate: gate.clone(),
        bases: bases.clone(),
    };
    spawn_terminal(ev_tx, bases, gate);
    // (The port of the codespace that is to be closed at the end.)
    let opened = Arc::new(AtomicBool::new(false));
    if let Some(via) = args.tunnel {
        let space = space.clone().filter(|_| via != Via::Cloudflare);
        let (way, opened) = (way.clone(), opened.clone());
        tokio::spawn(internet(way, via, space, opened, tunnel));
    }
    if let (Some(p), true) = (admin_port, args.admin_tunnel) {
        tokio::spawn(admin_internet(way, p));
    }
    if let (Some(listener), Some(app)) = (admin_listener, admin_app) {
        tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await;
        });
    }

    let server = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    });
    if let Err(e) = server.await {
        eprintln!("error: {e}");
        return 1;
    }
    if let Some(space) = space.filter(|_| opened.load(Relaxed)) {
        space.close(args.port).await;
    }
    println!("終了しました");
    0
}

/// What the ways in from the internet need to tell of themselves.
#[derive(Clone)]
struct Way {
    port: u16,
    /// `#pw=...`
    frag: String,
    join: Join,
    events: mpsc::Sender<Event>,
    ai: bool,
    /// The players' port has the admin page, too.
    admin: bool,
    gate: Arc<crate::admin::Gate>,
    /// Where the admin page is.
    bases: Bases,
}

type Bases = Arc<std::sync::RwLock<Vec<String>>>;

impl Way {
    /// The admin page is at `url`, too.
    fn admin_at(&self, url: &str) {
        let base = format!("{url}/admin.html");
        for line in admin_lines(std::slice::from_ref(&base), self.gate.admins(), false) {
            println!("{line}");
        }
        if let Ok(mut b) = self.bases.write() {
            b.push(base);
        }
    }

    /// People can join at `url` now. `note`: what else there is to know.
    async fn open(&self, url: &str, sure: Sure, note: &str) {
        let full = format!("{url}/{}", self.frag);
        println!(
            "  インターネット: {full} ({})",
            match sure {
                Sure::Yes => "開けます",
                Sure::No => "開けるかを確かめられませんでした。開けないときは、少し待ってください",
            }
        );
        if let Some(qr) = crate::tunnel::qr_text(&full) {
            println!("{qr}");
        }
        println!("  ({note})");
        self.join.internet(Some(full));
        if self.ai {
            tell_ai(&self.join);
        }
        if self.admin {
            self.admin_at(url);
        }
        let _ = self.events.send(Event::Addresses).await;
    }

    /// That address is gone.
    async fn gone(&self, url: &str) {
        self.join.internet(None);
        if let Ok(mut b) = self.bases.write() {
            b.retain(|b| !b.starts_with(url));
        }
        let _ = self.events.send(Event::Addresses).await;
    }
}

/// Where AI players connect, by the address that gets farthest.
fn tell_ai(join: &Join) {
    if let Some(url) = join.now().0.first().and_then(|j| mcp_url(&j.url)) {
        println!("  AI:       {url} (MCP。AI に渡すと試合に参加できます)");
    }
}

/// `--tunnel`: lets people in from the internet, and says where: by the port
/// of `space`, if there is one, else by cloudflared. `opened`: that port was
/// closed before. `tunnel`: it is by cloudflared.
async fn internet(
    way: Way,
    via: Via,
    space: Option<crate::codespace::Codespace>,
    opened: Arc<AtomicBool>,
    tunnel: Arc<AtomicBool>,
) {
    if let Some(space) = space {
        match space.open(way.port).await {
            Ok(new) => {
                opened.store(new, Relaxed);
                let note = "GitHub Codespaces のポートを公開しました。ブラウザーで初めて開くと出る確認画面は Continue で進めます";
                way.open(&space.url(way.port), Sure::Yes, note).await;
                return;
            }
            Err(e) => {
                eprintln!("  インターネット: Codespaces のポートを公開できませんでした: {e}");
                eprintln!(
                    "  (「ポート」タブで {} を右クリックし、「ポートの表示範囲」を Public にすると、{} で入れます)",
                    way.port,
                    space.url(way.port)
                );
                if via == Via::Codespaces {
                    eprintln!("  (Cloudflare で公開するには --tunnel cloudflare)");
                    if way.ai {
                        tell_ai(&way.join);
                    }
                    return;
                }
                eprintln!("  インターネット: 代わりに cloudflared で試します");
            }
        }
    }
    tunnel.store(true, Relaxed);
    let (tx, mut news) = mpsc::channel::<crate::tunnel::News>(4);
    let told = async {
        let mut last: Option<String> = None;
        while let Some(n) = news.recv().await {
            match n {
                Some((url, sure)) => {
                    let note = "Quick Tunnel の URL は起動のたびに変わります";
                    way.open(&url, sure, note).await;
                    last = Some(url);
                }
                None => {
                    if let Some(url) = last.take() {
                        way.gone(&url).await;
                    }
                }
            }
        }
    };
    tokio::join!(crate::tunnel::keep(way.port, "インターネット", tx), told);
    if way.ai {
        tell_ai(&way.join);
    }
}

/// `--admin-tunnel`: the same for the admin page on a port of its own.
async fn admin_internet(way: Way, port: u16) {
    let (tx, mut news) = mpsc::channel::<crate::tunnel::News>(4);
    let told = async {
        let mut last: Option<String> = None;
        while let Some(n) = news.recv().await {
            if let (Some(url), Ok(mut b)) = (last.take(), way.bases.write()) {
                b.retain(|b| !b.starts_with(&url));
            }
            if let Some((url, _)) = n {
                way.admin_at(&url);
                last = Some(url);
            }
        }
    };
    tokio::join!(crate::tunnel::keep(port, "管理ページのトンネル", tx), told);
}

/// The address other machines on the LAN reach this one at (no packet is
/// sent: connecting a UDP socket only picks the outgoing interface).
fn lan_ip() -> Option<IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:80").ok()?;
    let ip = s.local_addr().ok()?.ip();
    (!ip.is_loopback() && !ip.is_unspecified()).then_some(ip)
}

/// Where AI players connect, by an address people join at (the password is
/// left out: it is an argument there).
pub fn mcp_url(join: &str) -> Option<String> {
    let base = join.split('#').next()?.trim_end_matches('/');
    Some(format!("{base}/mcp"))
}

/// The admin page's addresses, with each admin's key (for `admins`).
fn admin_urls(bases: &[String], admins: &[crate::admin::Admin]) -> Vec<String> {
    admin_lines(bases, admins, true)
}

/// What is printed about the admin page. Keys given with --admin are left
/// out unless `with_keys` (the terminal may be on a stream); a made-up key
/// is always shown (there is no other way to learn it).
fn admin_lines(bases: &[String], admins: &[crate::admin::Admin], with_keys: bool) -> Vec<String> {
    let mut out = Vec::new();
    for a in admins {
        if a.generated || with_keys {
            for b in bases {
                out.push(format!(
                    "  管理:     {b}#key={} ({})",
                    url_encode(&a.key),
                    a.name
                ));
            }
        }
    }
    let named: Vec<&str> = admins
        .iter()
        .filter(|a| !a.generated && !with_keys)
        .map(|a| a.name.as_str())
        .collect();
    if !named.is_empty() {
        out.push(format!(
            "  管理:     {} の末尾に #key=鍵 を付けて開く ({}。鍵ごとの URL は admins で表示)",
            bases.first().map(String::as_str).unwrap_or(""),
            named.join(", ")
        ));
    }
    out
}

/// Lines typed into the terminal, read on a thread of their own (a read
/// that never ends must not hold up the exit).
fn spawn_terminal(events: mpsc::Sender<Event>, bases: Bases, gate: Arc<crate::admin::Gate>) {
    let (tx, mut rx) = mpsc::channel::<String>(16);
    let _ = std::thread::Builder::new()
        .name("terminal".into())
        .spawn(move || {
            while let Some(line) = read_line() {
                if tx.blocking_send(line.trim().to_string()).is_err() {
                    break;
                }
            }
        });
    tokio::spawn(async move {
        while let Some(line) = rx.recv().await {
            match line.as_str() {
                "" => continue,
                "help" | "h" | "?" => println!("{}", crate::admin::HELP),
                "admins" | "keys" => {
                    let at = bases.read().map(|b| b.clone()).unwrap_or_default();
                    for u in admin_urls(&at, gate.admins()) {
                        println!("{u}");
                    }
                }
                _ => {
                    let (reply, answer) = oneshot::channel();
                    if events.send(Event::Terminal { line, reply }).await.is_err() {
                        break;
                    }
                    if let Ok(text) = answer.await {
                        println!("{text}");
                    }
                }
            }
        }
    });
}

/// The next line of standard input; None: there are no more. (One that is not
/// UTF-8 is a line, too, and not the end.)
pub fn read_line() -> Option<String> {
    let mut line = Vec::new();
    match std::io::stdin().lock().read_until(b'\n', &mut line) {
        Ok(0) | Err(_) => None,
        Ok(_) => Some(String::from_utf8_lossy(&line).into_owned()),
    }
}

pub fn url_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// What the host is. This and the skin may be read by other pages too: from
/// there (`:connect`) players find the host's skin.
async fn server_info(State(st): State<AppState>) -> Response {
    // The rules as they are now: the admin changes them while it runs.
    let mut info = (*st.info).clone();
    let now = st.status.read().ok().map(|s| s.clone());
    let now = now.and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
    if let Some(rules) = now.as_ref().and_then(|v| v.get("rules")) {
        for k in ["bots", "bot_skill", "respawn", "ring", "tanks"] {
            if let Some(v) = rules.get(k) {
                info[k] = v.clone();
            }
        }
    }
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_TYPE, "application/json"),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        ],
        info.to_string(),
    )
        .into_response()
}

/// The match's phase, and what is set for everyone, for the host's own page
/// when it is not in the match: on the title or practising offline.
async fn match_status(State(st): State<AppState>) -> Response {
    let body = st.status.read().map(|s| s.to_string()).unwrap_or_default();
    (
        [(header::CACHE_CONTROL, "no-store")],
        [(header::CONTENT_TYPE, "application/json")],
        body,
    )
        .into_response()
}

/// Largest file served from the skin folder.
const MAX_SKIN_FILE: u64 = 32 * 1024 * 1024;

/// A file of the host's skin. Only plain relative paths, nothing hidden, and
/// nothing outside the folder (symbolic links included).
async fn skin_file(
    State(st): State<AppState>,
    axum::extract::Path(path): axum::extract::Path<String>,
) -> Response {
    let not_found = || (StatusCode::NOT_FOUND, "not found").into_response();
    let Some(root) = st.skin.as_ref() else {
        return not_found();
    };
    if !crate::webclient::safe_path(&path) || path.split('/').any(|seg| seg.starts_with('.')) {
        return not_found();
    }
    let root = root.clone();
    let file = path.clone();
    let read = tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        let real = std::fs::canonicalize(root.join(&file)).ok()?;
        let meta = std::fs::metadata(&real).ok()?;
        (real.starts_with(root.as_path()) && meta.is_file() && meta.len() <= MAX_SKIN_FILE)
            .then(|| std::fs::read(&real).ok())
            .flatten()
    })
    .await;
    let Ok(Some(data)) = read else {
        return not_found();
    };
    let mime = mime_guess::from_path(&path)
        .first_or_octet_stream()
        .to_string();
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "no-cache".into()),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".into()),
        ],
        data,
    )
        .into_response()
}

async fn static_file(State(st): State<AppState>, uri: Uri) -> Response {
    let mut path = uri.path().trim_start_matches('/').to_string();
    if st.admin_root && path.is_empty() {
        path.push_str("admin.html");
    } else if path.is_empty() || path.ends_with('/') {
        path.push_str("index.html");
    }
    let files = st.web.read().map(|f| f.clone()).ok();
    match files.and_then(|f| f.get(&path)) {
        Some(data) => {
            let mime = if path.ends_with(".wasm") {
                "application/wasm".to_string()
            } else {
                mime_guess::from_path(&path)
                    .first_or_octet_stream()
                    .to_string()
            };
            (
                [
                    (header::CONTENT_TYPE, mime),
                    (header::CACHE_CONTROL, "no-cache".into()),
                ],
                data,
            )
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "not found").into_response(),
    }
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(st): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let who = Visitor::new(peer.ip(), &headers, st.tunnel.load(Relaxed));
    let waiting = st.guard.enter(who);
    ws.max_message_size(8 * 1024)
        .max_frame_size(8 * 1024)
        .on_upgrade(move |socket| client(socket, st, who, waiting))
}

/// What a new connection says first: within 10 seconds, or as long as nobody
/// else needs its place.
async fn first_word(socket: &mut WebSocket, mut waiting: Waiting) -> Option<Utf8Bytes> {
    tokio::select! {
        // (What has been said counts, even if it is time to go.)
        biased;
        said = socket.recv() => match said {
            Some(Ok(Message::Text(text))) => Some(text),
            _ => None,
        },
        _ = tokio::time::sleep(Duration::from_secs(10)) => None,
        _ = waiting.sent_away() => None,
    }
}

async fn admin_ws_handler(
    ws: WebSocketUpgrade,
    State(st): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !st.admin {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    }
    let who = Visitor::new(peer.ip(), &headers, st.tunnel.load(Relaxed));
    let waiting = st.guard.enter(who);
    ws.max_message_size(8 * 1024)
        .max_frame_size(8 * 1024)
        .on_upgrade(move |socket| admin_client(socket, st, who, waiting))
}

/// An admin page: a key first, then commands; everything that happens
/// comes back.
async fn admin_client(mut socket: WebSocket, st: AppState, who: Visitor, waiting: Waiting) {
    let Some(text) = first_word(&mut socket, waiting).await else {
        return;
    };
    let Ok(AdminMsg::Hello { key, wire }) = serde_json::from_str::<AdminMsg>(&text) else {
        return;
    };
    let name = match st.gate.check(who, &key) {
        Ok(name) => name,
        Err(text) => {
            let msg = serde_json::to_string(&AdminOut::AdminReply {
                ok: false,
                text: text.clone(),
            })
            .unwrap_or_default();
            let _ = socket.send(Message::Text(msg.into())).await;
            st.guard.turned_away(who, &format!("管理ページ: {text}"));
            return;
        }
    };
    let (tx, mut rx) = mpsc::channel::<Out>(8192);
    let (reply_tx, reply_rx) = oneshot::channel();
    if st
        .events
        .send(Event::AdminJoin {
            name: name.clone(),
            wire,
            tx,
            reply: reply_tx,
        })
        .await
        .is_err()
    {
        return;
    }
    let Ok(aid) = reply_rx.await else { return };
    println!("[管理] {name} が管理ページに入りました ({})", who.ip);
    let mut tokens = 20.0f32;
    let mut last = Instant::now();
    loop {
        tokio::select! {
            incoming = socket.recv() => {
                let Some(Ok(msg)) = incoming else { break };
                let text = match msg {
                    Message::Text(t) => t,
                    Message::Close(_) => break,
                    _ => continue,
                };
                let now = Instant::now();
                tokens = (tokens + now.duration_since(last).as_secs_f32() * 10.0).min(20.0);
                last = now;
                if tokens < 1.0 {
                    continue;
                }
                tokens -= 1.0;
                if let Ok(m) = serde_json::from_str::<AdminMsg>(&text)
                    && st.events.send(Event::AdminMsg(aid, m)).await.is_err()
                {
                    break;
                }
            }
            out = rx.recv() => {
                let Some(out) = out else { break };
                if socket.send(out.into()).await.is_err() {
                    break;
                }
            }
        }
    }
    let _ = st.events.send(Event::AdminLeave(aid)).await;
    println!("[管理] {name} が管理ページを閉じました");
}

async fn client(mut socket: WebSocket, st: AppState, who: Visitor, waiting: Waiting) {
    let Some(text) = first_word(&mut socket, waiting).await else {
        return;
    };
    let Ok(ClientMsg::Join {
        name,
        password,
        protocol,
        spectate,
        wire,
        hz,
    }) = serde_json::from_str::<ClientMsg>(&text)
    else {
        return;
    };
    let no = match st.guard.password(who, password.as_deref()) {
        Ok(()) => None,
        Err(No::Wrong) => Some("合言葉が違います".to_string()),
        Err(No::Wait(secs)) => Some(format!(
            "合言葉の間違いが続いたため、あと {secs} 秒は入れません"
        )),
    };
    if let Some(text) = no {
        return turn_away(socket, &st, who, text).await;
    }
    // Roomy: a crowded match sends many messages a tick (a client is
    // dropped only when this fills).
    let (tx, mut rx) = mpsc::channel::<Out>(4096);
    let (reply_tx, reply_rx) = oneshot::channel();
    if st
        .events
        .send(Event::Join {
            name,
            password,
            protocol,
            spectate,
            ai: false,
            hz,
            tx: Line::far(tx, wire),
            reply: reply_tx,
        })
        .await
        .is_err()
    {
        return;
    }
    let (id, name) = match reply_rx.await {
        Ok(Ok(is)) => is,
        Ok(Err(text)) => return turn_away(socket, &st, who, text).await,
        Err(_) => return,
    };
    println!(
        "[{}] #{id} {name} ({})",
        if spectate { "観戦" } else { "参加" },
        who.ip
    );

    // Token bucket: 120 messages per second (more when the match is finer),
    // bursts of twice as many.
    let mut tokens = st.words * 2.0;
    let mut last = Instant::now();
    loop {
        tokio::select! {
            incoming = socket.recv() => {
                let Some(Ok(msg)) = incoming else { break };
                let text = match msg {
                    Message::Text(t) => t,
                    Message::Close(_) => break,
                    _ => continue,
                };
                let now = Instant::now();
                tokens = (tokens + now.duration_since(last).as_secs_f32() * st.words).min(st.words * 2.0);
                last = now;
                if tokens < 1.0 {
                    continue;
                }
                tokens -= 1.0;
                match serde_json::from_str::<ClientMsg>(&text) {
                    Ok(m) => {
                        if st.events.send(Event::Msg(id, m)).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => continue,
                }
            }
            out = rx.recv() => {
                let Some(out) = out else { break };
                if socket.send(out.into()).await.is_err() {
                    break;
                }
            }
        }
    }
    let _ = st.events.send(Event::Leave(id)).await;
    println!("[退出] #{id} {name}");
}

/// Tells somebody why they do not get in, and the host.
async fn turn_away(mut socket: WebSocket, st: &AppState, who: Visitor, text: String) {
    st.guard.turned_away(who, &text);
    let msg = serde_json::to_string(&ServerMsg::Error { text }).unwrap_or_default();
    let _ = socket.send(Message::Text(msg.into())).await;
}

/// The room's state for admins, with each player's ping.
fn admin_state(room: &Room, pings: &HashMap<ClientId, f32>) -> vimfps_core::protocol::AdminState {
    let mut st = room.admin_state();
    for p in &mut st.players {
        p.ping = pings.get(&p.id).map(|ms| ms.round());
    }
    st
}

/// Disconnects a player (the admin's kick): a last word, then the socket
/// closes once its queue is sent.
fn kick(room: &mut Room, clients: &mut Clients, pings: &mut HashMap<ClientId, f32>, id: ClientId) {
    if let Some(line) = clients.remove(&id) {
        let text = "管理者によって退出させられました".into();
        line.send(&mut Letter::new(ServerMsg::Sys { text }));
    }
    pings.remove(&id);
    room.leave(id);
}

/// What admin commands may need besides the room.
pub struct Around {
    pub web: crate::webclient::Shared,
    /// What goes for AI players.
    pub ai: Arc<crate::ai::Terms>,
    pub join: Join,
    pub replay: crate::replay::Switch,
}

/// One admin command line (the terminal's, or `:` on the admin page).
fn run_line(
    room: &mut Room,
    clients: &mut Clients,
    pings: &mut HashMap<ClientId, f32>,
    around: &Around,
    who: &str,
    line: &str,
) -> Result<String, String> {
    match line.split_whitespace().next() {
        Some("status" | "s") => return Ok(crate::admin::status(&admin_state(room, pings))),
        Some("ai") => {
            let (urls, _) = around.join.now();
            let urls: Vec<String> = urls.iter().filter_map(|j| mcp_url(&j.url)).collect();
            let word = line.trim().trim_start_matches("ai").trim();
            return crate::admin::ai(room, &around.ai, &urls, word);
        }
        Some("replay") => {
            let word = line.trim().trim_start_matches("replay").trim();
            return around.replay.command(word);
        }
        Some(set @ ("set" | "se")) => {
            let words = line.trim_start().trim_start_matches(set);
            return crate::admin::set(room, &Catalog::of(&around.web), words);
        }
        _ => {}
    }
    match crate::admin::parse_line(room, line)? {
        None => Ok(String::new()),
        Some(AdminMsg::Command { .. }) => Err("入れ子のコマンドです".into()),
        Some(msg) => {
            let (r, effect) = crate::admin::apply(room, who, msg);
            if let crate::admin::Effect::Kick(id) = effect {
                kick(room, clients, pings, id);
            }
            r
        }
    }
}

/// The match has a thread of its own: among hundreds of AI players and
/// connections, who take turns on the others, it would have to wait for its
/// own. It is over when this is dropped.
struct Game {
    end: Option<oneshot::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Game {
    fn start(game: impl Future<Output = ()> + Send + 'static) -> std::io::Result<Game> {
        // (With io, which it has no use for: macOS wakes who only waits for a
        // time some 30 ms late, but not who waits for connections, too.)
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let (end, ended) = oneshot::channel();
        let thread = std::thread::Builder::new()
            .name("match".into())
            .spawn(move || {
                rt.block_on(async {
                    tokio::select! {
                        () = game => {}
                        _ = ended => {}
                    }
                });
            })?;
        Ok(Game {
            end: Some(end),
            thread: Some(thread),
        })
    }
}

impl Drop for Game {
    /// (What it records is written to the end first.)
    fn drop(&mut self) {
        drop(self.end.take());
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

/// The ticks of the match. One that is late does not put off the next ones
/// (the clock of Windows alone would make 42 a second of 60).
enum Clock {
    Timer(tokio::time::Interval),
    /// More than 60 a second: the timers here are too coarse for that on some
    /// systems, so a thread of its own says when.
    Fine {
        bell: Arc<tokio::sync::Notify>,
        /// When the last one came, and when the next may.
        last: Instant,
        rested: Instant,
    },
}

impl Clock {
    fn new(rate: f32) -> Clock {
        let each = Duration::from_secs_f32(1.0 / rate);
        if rate <= 60.0 {
            let mut each = tokio::time::interval(each);
            each.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            return Clock::Timer(each);
        }
        let bell = Arc::new(tokio::sync::Notify::new());
        let to = Arc::downgrade(&bell);
        std::thread::spawn(move || {
            let mut next = Instant::now();
            while let Some(bell) = to.upgrade() {
                // (Nobody listens: this one is left out.)
                bell.notify_one();
                drop(bell);
                let now = Instant::now();
                next += each;
                if next < now {
                    next = now;
                }
                std::thread::sleep(next - now);
            }
        });
        let now = Instant::now();
        Clock::Fine {
            bell,
            last: now,
            rested: now,
        }
    }

    async fn tick(&mut self) {
        match self {
            Clock::Timer(each) => {
                each.tick().await;
            }
            Clock::Fine { bell, last, rested } => {
                loop {
                    bell.notified().await;
                    // As many as it can, but with a rest after each: the
                    // others here need some time, too. Never fewer than 60 a
                    // second for that.
                    let now = Instant::now();
                    if now >= *rested || now.duration_since(*last) >= Duration::from_millis(16) {
                        *last = now;
                        break;
                    }
                }
            }
        }
    }

    /// What the tick that came last was for is done.
    fn done(&mut self) {
        if let Clock::Fine { last, rested, .. } = self {
            let now = Instant::now();
            *rested = now + now.duration_since(*last) / 2;
        }
    }
}

/// What the host is told of it at the start.
fn fineness(level: &str, pace: &Pace) -> String {
    let tick = if pace.tick >= quality::MOST {
        "できるかぎり (1 秒に最大 1000 回)".into()
    } else {
        format!("1 秒に {} 回", pace.tick)
    };
    let send = match pace.send {
        Some(n) => format!("{} 回", n.min(pace.tick)),
        None => "いちばん速い参加者の画面に合わせて".into(),
    };
    let own = Pace::of(level) != Some(*pace);
    let level = if own { "個別の指定" } else { level };
    format!("{level} (計算: {tick}、送信: {send})")
}

/// Something done so often a second, at the end of a tick.
struct Every {
    each: f32,
    wait: f32,
}

impl Every {
    fn new(rate: f32) -> Every {
        Every {
            each: 1.0 / rate,
            wait: 0.0,
        }
    }

    /// After `dt` more seconds: the time since the last one, if it is time.
    /// (A little too soon is better than a tick too late.)
    fn due(&mut self, dt: f32) -> Option<f32> {
        self.wait += dt;
        (self.wait >= self.each * 0.9).then(|| std::mem::take(&mut self.wait))
    }
}

/// The fastest screen of all.
fn fastest(screens: &HashMap<ClientId, f32>) -> f32 {
    let all = screens.values().filter(|hz| hz.is_finite());
    all.fold(0.0f32, |a, b| a.max(*b)).min(quality::MOST)
}

pub async fn game_loop(
    cfg: Config,
    mut events: mpsc::Receiver<Event>,
    server_name: String,
    status: Status,
    around: Around,
) {
    let mut recorder = crate::replay::Recorder::new(around.replay.clone(), server_name.clone());
    let pace = cfg.pace;
    let mut room = Room::new(cfg);
    let mut clients = Clients::new();
    let mut admins = Admins::new();
    let mut post = Post::default();
    let mut next_admin = 1u32;
    let mut pings: HashMap<ClientId, f32> = HashMap::new();
    // How often their screens show a picture.
    let mut screens: HashMap<ClientId, f32> = HashMap::new();
    let mut clock = Clock::new(pace.tick);
    let mut last = Instant::now();
    // What is done only so often, however many ticks there are: writing down
    // the match, the status, the admins' state.
    let mut recorded = Every::new(if pace.tick > 60.0 {
        60.0
    } else {
        f32::INFINITY
    });
    let mut news_of_it = Vec::new();
    let mut status_due = Every::new(6.0);
    let mut admins_due = Every::new(20.0);
    loop {
        tokio::select! {
            ev = events.recv() => {
                let Some(ev) = ev else { break };
                match ev {
                    Event::Join { name, password, protocol, spectate, ai, hz, tx, reply } => {
                        // (Before: they are told how often they will hear.)
                        room.screens = fastest(&screens).max(hz.clamp(0.0, quality::MOST));
                        let r = room.join_as(&name, password.as_deref(), protocol, spectate, ai);
                        if let Ok(id) = r {
                            clients.insert(id, tx);
                            screens.insert(id, hz);
                            if recorder.runs() {
                                room.news(Target::One(id), crate::replay::RECORDED);
                            }
                        }
                        room.screens = fastest(&screens);
                        let called = |id| room.name_of(id).unwrap_or_default().to_string();
                        let _ = reply.send(r.map(|id| (id, called(id))));
                    }
                    Event::Msg(id, m) => {
                        if let ClientMsg::Ping { rtt: Some(ms), .. } = &m
                            && ms.is_finite()
                        {
                            pings.insert(id, ms.clamp(0.0, 9999.0));
                        }
                        // Bots are the admin's (practice mode only otherwise).
                        if !matches!(m, ClientMsg::Join { .. } | ClientMsg::Bots { .. } | ClientMsg::BotSkill { .. }) {
                            room.handle(id, m);
                        }
                    }
                    Event::Leave(id) => {
                        clients.remove(&id);
                        pings.remove(&id);
                        room.leave(id);
                        screens.remove(&id);
                        room.screens = fastest(&screens);
                    }
                    Event::AdminJoin { name, wire, tx, reply } => {
                        let aid = next_admin;
                        next_admin += 1;
                        let (addresses, here) = around.join.now();
                        let welcome = AdminOut::AdminWelcome {
                            name: name.clone(),
                            server: server_name.clone(),
                            version: vimfps_core::VERSION.into(),
                            map: Box::new((*room.map).clone()),
                            specs: Box::new(room.specs()),
                            max_bots: vimfps_core::sim::MAX_BOTS,
                            join: addresses,
                            join_here: here,
                        };
                        if let Some(m) = json(&welcome) {
                            let _ = tx.try_send(Out::Text(m));
                        }
                        admins.insert(aid, AdminConn::new(name, tx, wire));
                        room.refresh();
                        let _ = reply.send(aid);
                    }
                    Event::AdminLeave(aid) => {
                        admins.remove(&aid);
                    }
                    Event::Addresses => {
                        let (addresses, here) = around.join.now();
                        if let Some(m) = json(&AdminOut::AdminJoin { join: addresses, join_here: here }) {
                            for a in admins.values() {
                                let _ = a.tx.try_send(Out::Text(m.clone()));
                            }
                        }
                    }
                    Event::AdminMsg(aid, msg) => {
                        let Some(name) = admins.get(&aid).map(|a| a.name.clone()) else { continue };
                        let r = match msg {
                            // A `:` line from the page: the terminal's commands.
                            AdminMsg::Command { line } => run_line(&mut room, &mut clients, &mut pings, &around, &name, &line),
                            msg => {
                                let (r, effect) = crate::admin::apply(&mut room, &name, msg);
                                if let crate::admin::Effect::Kick(id) = effect {
                                    kick(&mut room, &mut clients, &mut pings, id);
                                }
                                r
                            }
                        };
                        let (ok, text) = match r {
                            Ok(t) => (true, t),
                            Err(t) => (false, t),
                        };
                        // (It may hold words of the admin's: line by line.)
                        let shown: Vec<String> = text.lines().map(vimfps_core::sim::printable).collect();
                        println!("[管理] {name}: {}", shown.join("\n"));
                        if let (Some(a), Some(m)) = (admins.get(&aid), json(&AdminOut::AdminReply { ok, text })) {
                            let _ = a.tx.try_send(Out::Text(m));
                        }
                    }
                    Event::Terminal { line, reply } => {
                        let text = match run_line(&mut room, &mut clients, &mut pings, &around, "ホスト", &line) {
                            Ok(t) => t,
                            Err(t) => format!("できません: {t}"),
                        };
                        let _ = reply.send(text);
                    }
                }
            }
            () = clock.tick() => {
                let now = Instant::now();
                let dt = now.duration_since(last).as_secs_f32();
                last = now;
                room.hands = crate::ai::film::idle();
                room.tick(dt);
                let out = room.drain();
                news_of_it.extend(
                    out.iter()
                        .filter(|(to, _)| recorder.listens() && !matches!(to, Target::One(_)))
                        .map(|(_, m)| m.clone()),
                );
                post.deliver(&room, &mut clients, &mut admins, out);
                if let Some(dt) = recorded.due(dt)
                    && let Some(text) = recorder.tick(&room, dt, std::mem::take(&mut news_of_it))
                {
                    room.news(Target::All, text);
                }
                // The public status, a few times a second.
                if status_due.due(dt).is_some()
                    && let Some(s) = json(&room.match_status())
                    && let Ok(mut w) = status.write()
                {
                    *w = s.as_str().into();
                }
                // Admins: the whole state 20 times a second.
                if admins_due.due(dt).is_some() && !admins.is_empty() {
                    post.state(&admins, vimfps_core::protocol::AdminState {
                        ai_skill: Some(around.ai.skill.load(Ordering::Relaxed)),
                        ai_range: Some(around.ai.range.load(Ordering::Relaxed)),
                        ai_see: Some(around.ai.see().word().into()),
                        replay: Some(around.replay.on.load(Ordering::Relaxed)),
                        ..admin_state(&room, &pings)
                    });
                }
                let lost = post.lost();
                for aid in lost.admins {
                    admins.remove(&aid);
                }
                // A client that cannot keep up is dropped (its socket task
                // ends when the sender goes away).
                for id in lost.clients {
                    if clients.remove(&id).is_some() {
                        pings.remove(&id);
                        room.leave(id);
                    }
                }
                clock.done();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The match is over when the host is, and what it still had to do is done.
    #[test]
    fn the_match_ends_with_the_host() {
        struct Last(std::sync::mpsc::Sender<Option<String>>);
        impl Drop for Last {
            fn drop(&mut self) {
                std::thread::sleep(Duration::from_millis(50));
                let on = std::thread::current().name().map(String::from);
                let _ = self.0.send(on);
            }
        }
        let (tx, rx) = std::sync::mpsc::channel();
        let (going, goes) = std::sync::mpsc::channel();
        let game = Game::start(async move {
            let _last = Last(tx);
            loop {
                tokio::time::sleep(Duration::from_millis(1)).await;
                let _ = going.send(());
            }
        })
        .unwrap();
        goes.recv().unwrap();
        drop(game);
        assert_eq!(rx.try_recv().unwrap().as_deref(), Some("match"));
    }

    /// On every system: macOS had 20 ticks a second of them once.
    #[test]
    fn the_match_keeps_its_pace() {
        let (tx, rx) = std::sync::mpsc::channel();
        let _game = Game::start(async move {
            let mut each = Clock::new(60.0);
            each.tick().await;
            let from = Instant::now();
            for _ in 0..90 {
                each.tick().await;
            }
            let _ = tx.send(from.elapsed());
        })
        .unwrap();
        let took = rx.recv().unwrap();
        // 1.5 s, and some more on a busy machine.
        let fine = Duration::from_millis(1400)..Duration::from_millis(2300);
        assert!(fine.contains(&took), "{took:?}");
    }

    /// Finer than the timers of some systems: still as many, and not one after
    /// the other for those that were missed.
    #[test]
    fn a_fine_match_keeps_its_pace_too() {
        for rate in [120.0, 240.0] {
            let (tx, rx) = std::sync::mpsc::channel();
            let _game = Game::start(async move {
                let mut each = Clock::new(rate);
                each.tick().await;
                let from = Instant::now();
                for _ in 0..rate as u32 {
                    each.tick().await;
                    each.done();
                }
                let _ = tx.send(from.elapsed());
            })
            .unwrap();
            let took = rx.recv().unwrap();
            let fine = Duration::from_millis(930)..Duration::from_millis(1400);
            assert!(fine.contains(&took), "{rate}: {took:?}");
        }
    }

    /// A tick that takes long is followed by a rest, half as long.
    #[test]
    fn there_is_time_for_others_however_fine_it_is() {
        let (tx, rx) = std::sync::mpsc::channel();
        let _game = Game::start(async move {
            let mut each = Clock::new(quality::MOST);
            let (from, mut n) = (Instant::now(), 0);
            while from.elapsed() < Duration::from_millis(600) {
                each.tick().await;
                std::thread::sleep(Duration::from_millis(4));
                each.done();
                n += 1;
            }
            let _ = tx.send(n);
        })
        .unwrap();
        // 4 ms and 2 ms each, at the very best.
        let n = rx.recv().unwrap();
        assert!((20..=101).contains(&n), "{n}");
    }

    #[test]
    fn what_is_done_every_now_and_then() {
        let times = |rate: f32, dt: f32| {
            let mut e = Every::new(rate);
            (0..(10.0 / dt).round() as u32)
                .filter(|_| e.due(dt).is_some())
                .count()
        };
        // Each tick, as ever, where there is no end to it.
        assert_eq!(times(f32::INFINITY, 1.0 / 60.0), 600);
        assert!((199..=201).contains(&times(20.0, 1.0 / 60.0)));
        assert!((590..=610).contains(&times(60.0, 1.0 / 120.0)));
        assert!((190..=225).contains(&times(20.0, 0.001)));
    }

    #[test]
    fn how_fine_the_host_wants_it() {
        let args = |q: &str, tick, send| HostArgs {
            quality: q.into(),
            tick,
            send,
            ..Default::default()
        };
        assert_eq!(HostArgs::default().pace(), Pace::default());
        let own = args("xhigh", None, Some(30)).pace();
        assert_eq!((own.tick, own.send), (120.0, Some(30.0)));
        let said = |q: &str, tick, send| fineness(q, &args(q, tick, send).pace());
        assert_eq!(
            said("xhigh", None, None),
            "xhigh (計算: 1 秒に 120 回、送信: 60 回)"
        );
        assert!(said("max", None, None).contains("画面に合わせて"));
        // (No more than there are ticks.)
        assert!(said("high", None, Some(240)).ends_with("送信: 60 回)"));
        let screens = HashMap::from([(1, 60.0), (2, 144.0), (3, f32::NAN), (4, 1e9)]);
        assert_eq!(fastest(&screens), 1000.0);
        assert_eq!(fastest(&HashMap::new()), 0.0);
    }

    #[test]
    fn encodes() {
        assert_eq!(url_encode("a b&c"), "a%20b%26c");
    }

    #[test]
    fn skin_folder() {
        let dir = std::env::temp_dir().join(format!("vimfps-skin-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(open_skin(&dir).is_err(), "no skin.json");
        std::fs::write(dir.join("skin.json"), "{nope").unwrap();
        assert!(open_skin(&dir).is_err(), "bad JSON");
        std::fs::write(dir.join("skin.json"), r#"{"name": " neon "}"#).unwrap();
        let (root, name) = open_skin(&dir).unwrap();
        assert_eq!(name, "neon");
        assert!(root.is_absolute());
        std::fs::write(dir.join("skin.json"), "{}").unwrap();
        let (_, name) = open_skin(&dir).unwrap();
        assert!(name.starts_with("vimfps-skin-"));
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(open_skin(&dir).is_err(), "no folder");
    }
}
