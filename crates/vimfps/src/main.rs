//! vimfps — CLI host of vim-fps.
//!
//!   vimfps host [--port 7777] [--tunnel] [--bots N] [--password PW]
//!   vimfps mcp [URL]
//!   vimfps bench [--json FILE]
//!   vimfps config [--init]
//!   vimfps update [--check] [--yes]
//!   vimfps uninstall [--yes]

/// (See Cargo.toml.)
#[cfg(target_env = "musl")]
#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

mod admin;
mod ai;
mod bench;
mod clock;
mod codespace;
mod firewall;
mod flow;
mod guard;
mod post;
mod provenance;
mod rc;
mod replay;
mod server;
mod shared;
mod tunnel;
mod uninstall;
mod update;
mod webclient;
mod wire;

use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(
    name = "vimfps",
    version,
    about = "vim-fps: Vimのキーで遊ぶ、マウス禁止のブラウザFPS — マルチプレイのホスト",
    long_about = None
)]
struct Cli {
    #[command(subcommand)]
    cmd: Option<Cmd>,
}

#[derive(Subcommand)]
enum Cmd {
    /// サーバーを立てる (LAN、--tunnel で Cloudflare Quick Tunnel も)。
    /// ~/.vimfpsrc の host の行も読みます (コマンドラインのほうが優先)
    #[command(args_override_self = true)]
    Host(Box<server::HostArgs>),
    /// 設定ファイル (~/.vimfpsrc) の場所と、host が読む内容を表示する (--init でひな形を作る)
    Config(rc::ConfigArgs),
    /// AI に遊ばせる: Claude Code などの AI のプログラムが起動して使う MCP サーバー
    /// (登録: claude mcp add vimfps -- vimfps mcp)。AI に URL を渡すだけなら、これは要りません
    Mcp(ai::stdio::McpArgs),
    /// ベンチマーク: このパソコンが bot 何体の試合まで耐えられるかを、bot を増やしながら測る
    /// (グラフと総合スコア。1〜2 分)
    Bench(bench::BenchArgs),
    /// 最新版に更新する (GitHub Releases から)
    Update(update::UpdateArgs),
    /// アンインストールする (この実行ファイルを削除。Windows ではインストール先のフォルダと PATH も)
    Uninstall(uninstall::UninstallArgs),
}

fn main() {
    // The `host` lines of ~/.vimfpsrc go in front of the command line.
    let argv = match rc::expand_args(std::env::args_os().collect()) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("error: {e}");
            std::process::exit(2);
        }
    };
    let cli = Cli::parse_from(argv);
    let code = match cli.cmd {
        Some(Cmd::Config(a)) => rc::run(&a),
        Some(Cmd::Bench(a)) => bench::run(&a),
        Some(Cmd::Update(a)) => update::run(&a),
        Some(Cmd::Uninstall(a)) => uninstall::run(&a),
        Some(Cmd::Mcp(a)) => ai::stdio::run(&a),
        Some(Cmd::Host(a)) => server::run(*a),
        // No subcommand (e.g. double-clicked): host with the defaults.
        None => server::run(server::HostArgs::default()),
    };
    std::process::exit(code);
}
