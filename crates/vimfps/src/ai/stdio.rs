//! `vimfps mcp`: the same tools for AI programs that start their MCP servers
//! themselves and talk to them over standard input and output (Claude Code,
//! Claude Desktop ...). It plays nothing: it hands the calls on to the host
//! of the match, which may be told by its address in the conversation (a
//! tunnel has a new one each time).

use super::mcp::{Backend, MODERN, handle};
use super::tools;
use super::{Answer, Picture};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(clap::Args)]
pub struct McpArgs {
    /// 試合の URL (参加者がブラウザーで開くもの。#pw=合言葉 も付けられます)。
    /// 省略すると、このコンピューターのホスト (http://localhost:7777)。AI に会話の中で伝えてもかまいません
    #[arg(value_name = "URL")]
    pub url: Option<String>,
}

/// Where a match is: the address of its MCP server, and its password.
#[derive(Debug, Clone, PartialEq)]
struct Addr {
    mcp: String,
    password: Option<String>,
}

/// From what people open in the browser, or copy from there.
fn address(s: &str) -> Result<Addr, String> {
    let s = s.trim();
    let bad = || format!("\"{s}\" is not the address of a match, like http://192.168.0.5:7777/");
    let (rest, password) = match s.split_once("#pw=") {
        Some((r, pw)) => (r, Some(pw)),
        None => match s.split_once("?pw=") {
            Some((r, pw)) => (r, Some(pw)),
            None => (s, None),
        },
    };
    let (scheme, rest) = match rest.split_once("://") {
        Some((p @ ("http" | "https"), r)) => (p, r),
        Some(_) => return Err(bad()),
        // "192.168.0.5:7777", "abc.trycloudflare.com"
        None if rest.contains(".trycloudflare.com") => ("https", rest),
        None => ("http", rest),
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let fine = |c: char| c.is_ascii_alphanumeric() || ".-:[]".contains(c);
    if host.is_empty() || !host.chars().all(fine) {
        return Err(bad());
    }
    Ok(Addr {
        mcp: format!("{scheme}://{host}/mcp"),
        password: password
            .map(|p| decode(p.split('&').next().unwrap_or(p)))
            .filter(|p| !p.is_empty()),
    })
}

/// %E5%90%88 -> 合
fn decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%')
            .then(|| b.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match hex {
            Some(v) => {
                out.push(v);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

struct Far {
    agent: ureq::Agent,
    /// The match when none is told.
    home: Addr,
    /// The players that joined through here, and where they play.
    seats: Mutex<HashMap<String, Addr>>,
}

impl Far {
    fn new(home: Addr) -> Far {
        Far {
            agent: crate::update::agent(tools::MAX_WAIT as u64 + 35),
            home,
            seats: Mutex::new(HashMap::new()),
        }
    }

    fn seats(&self) -> std::sync::MutexGuard<'_, HashMap<String, Addr>> {
        self.seats.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Which match a call is for (and what it leaves to say to it).
    fn route(&self, tool: &str, args: &mut Value) -> Result<Addr, String> {
        if tool == "join" {
            let told = tools::text(args, "host").filter(|h| !h.is_empty());
            let addr = match told {
                Some(h) => address(h)?,
                None => self.home.clone(),
            };
            if let Some(o) = args.as_object_mut() {
                o.remove("host");
                let has = o
                    .get("password")
                    .and_then(Value::as_str)
                    .is_some_and(|p| !p.is_empty());
                if !has && let Some(pw) = &addr.password {
                    o.insert("password".into(), json!(pw));
                }
            }
            return Ok(addr);
        }
        let seats = self.seats();
        let key = tools::text(args, "player").unwrap_or("").to_string();
        if let Some(a) = seats.get(&key) {
            return Ok(a.clone());
        }
        // Left out: there is only one it can be.
        if key.is_empty()
            && seats.len() == 1
            && let (Some((k, a)), Some(o)) = (seats.iter().next(), args.as_object_mut())
        {
            o.insert("player".into(), json!(k));
            return Ok(a.clone());
        }
        Ok(self.home.clone())
    }

    fn send(&self, addr: &Addr, tool: &str, args: &Value) -> Answer {
        let body = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {
                "name": tool, "arguments": args,
                "_meta": {
                    "io.modelcontextprotocol/protocolVersion": MODERN,
                    "io.modelcontextprotocol/clientInfo": {"name": "vimfps mcp", "version": vimfps_core::VERSION},
                    "io.modelcontextprotocol/clientCapabilities": {},
                },
            },
        });
        let sent = self
            .agent
            .post(&addr.mcp)
            .config()
            .http_status_as_error(false)
            .build()
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", MODERN)
            .header("Mcp-Method", "tools/call")
            .header("Mcp-Name", tool)
            .send_json(&body);
        let mut r = match sent {
            Ok(r) => r,
            Err(e) => {
                return Answer::err(format!(
                    "cannot reach the match at {} ({e}). Is `vimfps host` running there? If it is somewhere else, pass its address to join as host",
                    addr.mcp
                ));
            }
        };
        let status = r.status().as_u16();
        let Ok(v) = r.body_mut().read_json::<Value>() else {
            return Answer::err(if status == 404 || status == 405 {
                format!(
                    "the host at {} is too old for AI players, or no vim-fps host: it takes vimfps 1.10.0 or newer (vimfps update)",
                    addr.mcp
                )
            } else {
                format!("the host at {} answered with an error ({status})", addr.mcp)
            });
        };
        if let Some(e) = v.get("error") {
            let text = e.get("message").and_then(Value::as_str).unwrap_or("error");
            return Answer::err(text);
        }
        let res = &v["result"];
        let parts = res["content"].as_array().map_or(&[][..], |c| c);
        let kind = |k: &'static str| parts.iter().filter(move |c| c["type"] == k);
        let word = |c: &Value, k: &str| c[k].as_str().unwrap_or("").to_string();
        Answer {
            text: kind("text")
                .next()
                .map_or(String::new(), |c| word(c, "text")),
            data: res.get("structuredContent").cloned(),
            pictures: kind("image")
                .map(|c| Picture {
                    mime: word(c, "mimeType"),
                    data: word(c, "data"),
                })
                .collect(),
            // (Their addresses are in the text already.)
            links: Vec::new(),
            error: res["isError"].as_bool().unwrap_or(false),
        }
    }

    fn carry(&self, tool: &str, mut args: Value) -> Answer {
        let addr = match self.route(tool, &mut args) {
            Ok(a) => a,
            Err(e) => return Answer::err(e),
        };
        let a = self.send(&addr, tool, &args);
        if tool == "join"
            && !a.error
            && let Some(key) = super::key_in(&a.text)
        {
            self.seats().insert(key.to_string(), addr);
        } else if tool == "leave"
            && let Some(key) = tools::text(&args, "player")
        {
            self.seats().remove(key);
        }
        a
    }

    /// The AI program has closed: its players leave with it.
    fn close(&self) {
        let left: Vec<(String, Addr)> = self.seats().drain().collect();
        for (key, addr) in left {
            let _ = self.send(&addr, "leave", &json!({"player": key}));
        }
    }
}

struct Pipe(Arc<Far>);

impl Backend for Pipe {
    async fn call(&self, tool: String, args: Value) -> Answer {
        let far = self.0.clone();
        tokio::task::spawn_blocking(move || far.carry(&tool, args))
            .await
            .unwrap_or_else(|_| Answer::err("the call failed"))
    }

    fn remote(&self) -> bool {
        true
    }
}

pub fn run(args: &McpArgs) -> i32 {
    let home = match args.url.as_deref().map(address).transpose() {
        Ok(a) => a.unwrap_or(Addr {
            mcp: "http://localhost:7777/mcp".into(),
            password: None,
        }),
        Err(e) => {
            eprintln!("error: {e}");
            return 2;
        }
    };
    if std::io::IsTerminal::is_terminal(&std::io::stdin()) {
        eprintln!(
            "vimfps mcp は、AI のプログラム (Claude Code など) が起動して使うものです。登録のしかた:\n  claude mcp add vimfps -- vimfps mcp\n試合の相手: {} (AI に会話の中で別の URL を伝えることもできます)",
            home.mcp
        );
    }
    let rt = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("error: {e}");
            return 1;
        }
    };
    let far = Arc::new(Far::new(home));
    rt.block_on(serve(far.clone()));
    far.close();
    // (A call that still waits for its host must not hold up the exit.)
    rt.shutdown_background();
    0
}

/// Reads messages, a line each, until there are no more; answers each as
/// soon as it can (a call that waits does not hold up the next).
async fn serve(far: Arc<Far>) {
    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(64);
    let _ = std::thread::Builder::new()
        .name("stdin".into())
        .spawn(move || {
            for line in std::io::stdin().lock().lines() {
                let Ok(line) = line else { break };
                if tx.blocking_send(line).is_err() {
                    break;
                }
            }
        });
    // Requests the client has called off: no answer to these.
    let off: Arc<Mutex<HashSet<String>>> = Arc::default();
    let mut calls = tokio::task::JoinSet::new();
    while let Some(line) = rx.recv().await {
        while calls.try_join_next().is_some() {}
        let line = line.trim().trim_start_matches('\u{feff}').to_string();
        if line.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            say(
                &json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}}),
            );
            continue;
        };
        if msg["method"] == "notifications/cancelled" {
            let id = msg["params"]["requestId"].to_string();
            off.lock().unwrap_or_else(|e| e.into_inner()).insert(id);
            continue;
        }
        let pipe = Pipe(far.clone());
        let off = off.clone();
        calls.spawn(async move {
            let r = handle(&msg, None, &pipe).await;
            let id = msg["id"].to_string();
            let dropped = off.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            if let Some(body) = r.body
                && !dropped
            {
                say(&body);
            }
        });
    }
    // No more to come: what is about done may still be said.
    let _ = tokio::time::timeout(Duration::from_secs(2), async {
        while calls.join_next().await.is_some() {}
    })
    .await;
}

fn say(v: &Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        let a = |s: &str| address(s).map(|a| (a.mcp, a.password));
        let ok = |m: &str, p: Option<&str>| Ok((m.to_string(), p.map(String::from)));
        assert_eq!(
            a("http://192.168.0.5:7777/"),
            ok("http://192.168.0.5:7777/mcp", None)
        );
        assert_eq!(
            a("https://a-b.trycloudflare.com/#pw=%E5%90%88%E8%A8%80%E8%91%89"),
            ok("https://a-b.trycloudflare.com/mcp", Some("合言葉"))
        );
        assert_eq!(
            a("a-b.trycloudflare.com"),
            ok("https://a-b.trycloudflare.com/mcp", None)
        );
        assert_eq!(a("localhost:7777"), ok("http://localhost:7777/mcp", None));
        assert_eq!(
            a("http://localhost:7777/mcp?pw=x"),
            ok("http://localhost:7777/mcp", Some("x"))
        );
        assert_eq!(a("http://[::1]:7777"), ok("http://[::1]:7777/mcp", None));
        for bad in [
            "",
            "ftp://x/",
            "http://",
            "http://a b/",
            "http://user@evil/",
        ] {
            assert!(address(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn calls_find_their_match() {
        let far = Far::new(address("localhost:7777").unwrap());
        let mut args = json!({"name": "a", "host": "http://10.0.0.2:7777/#pw=x"});
        let there = far.route("join", &mut args).unwrap();
        assert_eq!(there.mcp, "http://10.0.0.2:7777/mcp");
        assert_eq!(args, json!({"name": "a", "password": "x"}));
        far.seats().insert("k1".into(), there.clone());
        let mut args = json!({"player": "k1"});
        assert_eq!(far.route("act", &mut args).unwrap(), there);
        // The only player there is need not be named.
        let mut args = json!({});
        assert_eq!(far.route("look", &mut args).unwrap(), there);
        assert_eq!(args["player"], "k1");
        let mut args = json!({"player": "other"});
        assert_eq!(far.route("look", &mut args).unwrap(), far.home);
    }
}
