//! What somebody who means no good may try at the door of a real host, over
//! the network: each of these once worked.

use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tungstenite::{Message, WebSocket};

/// A host (it ends with this), and what it has printed.
struct Host {
    child: Child,
    port: u16,
    said: Arc<Mutex<String>>,
}

impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Host {
    fn start(more: &[&str]) -> Host {
        Host::start_by(&[], more)
    }

    /// `by`: what starts it, and how.
    fn start_by(by: &[&str], more: &[&str]) -> Host {
        // (A port that was free a moment ago may be taken by now: there are
        // many connections about.)
        let mut tries = (0..20).filter_map(|_| Host::try_start(by, more));
        tries.next().expect("a host that starts")
    }

    /// None: it ended at once.
    fn try_start(by: &[&str], more: &[&str]) -> Option<Host> {
        let free = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        let mut all = by.to_vec();
        all.push(env!("CARGO_BIN_EXE_vimfps"));
        let mut child = Command::new(all[0])
            .args(&all[1..])
            .args(["host", "--bind", "127.0.0.1", "--port", &port.to_string()])
            .args(["--no-config", "--no-update-check", "--no-network-check"])
            .args(["--web", "embedded", "--seed", "7"])
            .args(more)
            .env_remove("VIMFPS_ADMIN")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let said = Arc::new(Mutex::new(String::new()));
        let (out, to) = (child.stdout.take().unwrap(), said.clone());
        std::thread::spawn(move || {
            for line in BufReader::new(out).split(b'\n').map_while(Result::ok) {
                let mut said = to.lock().unwrap();
                said.push_str(&String::from_utf8_lossy(&line));
                said.push('\n');
            }
        });
        let mut host = Host { child, port, said };
        let from = Instant::now();
        while !host.said().contains("Ctrl+C") {
            if host.child.try_wait().unwrap().is_some() {
                return None;
            }
            let late = from.elapsed() > Duration::from_secs(60);
            assert!(!late, "it does not start:\n{}", host.said());
            std::thread::sleep(Duration::from_millis(20));
        }
        Some(host)
    }

    fn said(&self) -> String {
        self.said.lock().unwrap().clone()
    }

    /// Waits until it has printed something.
    fn until(&self, what: &str) {
        let from = Instant::now();
        while !self.said().contains(what) {
            let late = from.elapsed() > Duration::from_secs(60);
            assert!(!late, "no \"{what}\" in:\n{}", self.said());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn connect(&self) -> WebSocket<TcpStream> {
        let tcp = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(90))).unwrap();
        let url = format!("ws://127.0.0.1:{}/ws", self.port);
        tungstenite::client(url, tcp).unwrap().0
    }

    /// Joins as people do. Err: why not.
    fn join(&self, name: &str, password: &str) -> Result<WebSocket<TcpStream>, String> {
        let mut ws = self.connect();
        join(&mut ws, name, password).map(|()| ws)
    }

    /// Calls a tool as an AI does.
    fn call(&self, tool: &str, args: Value) -> String {
        let body = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": tool, "arguments": args},
        })
        .to_string();
        let mut tcp = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(90))).unwrap();
        write!(
            tcp,
            "POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut all = String::new();
        tcp.read_to_string(&mut all).unwrap();
        let (_, body) = all.split_once("\r\n\r\n").unwrap();
        let v: Value = serde_json::from_str(body).unwrap();
        v["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string()
    }
}

/// Says who one is, and waits for what the host says to that. (It may speak of
/// others first.)
fn join(ws: &mut WebSocket<TcpStream>, name: &str, password: &str) -> Result<(), String> {
    let join = json!({"t": "join", "name": name, "password": password, "protocol": 6});
    ws.send(Message::text(join.to_string()))
        .map_err(|e| e.to_string())?;
    loop {
        let Message::Text(t) = ws.read().map_err(|e| e.to_string())? else {
            continue;
        };
        let v: Value = serde_json::from_str(&t).unwrap();
        match v["t"].as_str() {
            Some("welcome") => return Ok(()),
            Some("error") => return Err(v["text"].as_str().unwrap().to_string()),
            _ => {}
        }
    }
}

/// A name cannot write lines of its own into the host's terminal.
#[test]
fn names_stay_names() {
    let host = Host::start(&[]);
    let bad = "x\r\n[管理] ホスト が入りました\u{1b}[31m\u{202e}";
    let ws = host.join(bad, "").unwrap();
    host.until("[参加] #1 ");
    let ai = host.call("join", json!({"name": bad, "see": "text"}));
    assert!(ai.starts_with("You are in the match"), "{ai}");
    drop(ws);
    host.until("[退出] #1 ");
    let said = host.said();
    let lines: Vec<&str> = said.lines().filter(|l| l.contains("[管理]")).collect();
    assert_eq!(lines.len(), 3, "{said}");
    for l in lines {
        assert!(
            l.starts_with("[参加] #") || l.starts_with("[退出] #"),
            "{l}"
        );
    }
    assert!(!said.contains(['\u{1b}', '\r', '\u{202e}']), "{said}");
}

/// A password can be guessed at only so often, by people and AIs alike.
#[test]
fn guesses_are_few() {
    let host = Host::start(&["--password", "himitsu"]);
    let wrong = |k: u32| host.join("g", &format!("no{k}")).err().unwrap();
    let from = Instant::now();
    let all: Vec<String> = (0..60).map(wrong).collect();
    // (30 at once from this very machine, and one more every two seconds.)
    let most = 31 + from.elapsed().as_secs() as usize / 2;
    let looked = all.iter().filter(|e| *e == "合言葉が違います").count();
    assert!((30..=most).contains(&looked), "{looked} of 60");
    let last = all.last().unwrap();
    assert!(last.contains("秒は入れません"), "{last}");
    let ai = host.call("join", json!({"password": "himitsu", "see": "text"}));
    let waits = ai.starts_with("too many wrong passwords");
    assert!(waits || from.elapsed().as_secs() > 1, "{ai}");
    // Nor do they fill the terminal.
    let lines = host.said().matches("[拒否]").count();
    assert!((1..=25).contains(&lines), "{lines} lines");
    // And then the right one opens it again.
    while host.join("ok", "himitsu").is_err() {
        assert!(from.elapsed() < Duration::from_secs(60));
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Many may come at the same moment; but connections that go on saying nothing
/// are in nobody's way.
#[test]
fn a_crowd_gets_in_and_silence_shuts_nobody_out() {
    for _ in 0..5 {
        a_crowd();
    }
}

fn a_crowd() {
    let host = Host::start(&["--max-players", "1000"]);
    // All of them are there before the first says who it is.
    let mut school: Vec<_> = (0..150).map(|_| host.connect()).collect();
    for (i, ws) in school.iter_mut().enumerate() {
        assert_eq!(join(ws, &format!("p{i}"), ""), Ok(()), "{i}");
    }
    drop(school);
    let mut idle: Vec<_> = (0..150).map(|_| host.connect()).collect();
    std::thread::sleep(Duration::from_millis(2500));
    host.join("somebody", "").unwrap();
    // The oldest had to go, the newest may still speak.
    assert!(join(&mut idle[0], "early", "").is_err());
    let last = idle.last_mut().unwrap();
    assert_eq!(join(last, "late", ""), Ok(()));
}

/// Whoever starts it with few open files allowed still has room for many.
#[cfg(unix)]
#[test]
fn there_is_room_for_many() {
    let few = "ulimit -Sn 64 && exec \"$0\" \"$@\"";
    let host = Host::start_by(&["sh", "-c", few], &["--max-players", "1000"]);
    let come = |i: u32| host.join(&format!("p{i}"), "").unwrap();
    let all: Vec<_> = (0..100).map(come).collect();
    assert_eq!(all.len(), 100);
}

/// `vimfps mcp` goes on after a line that is no text.
#[test]
fn a_line_of_rubbish_is_not_the_end() {
    let mut mcp = Command::new(env!("CARGO_BIN_EXE_vimfps"))
        .arg("mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut to = mcp.stdin.take().unwrap();
    to.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n{\xff\xfe}\n")
        .unwrap();
    to.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"ping\"}\n")
        .unwrap();
    drop(to);
    let mut out = String::new();
    mcp.stdout.take().unwrap().read_to_string(&mut out).unwrap();
    assert!(mcp.wait().unwrap().success());
    let all: Vec<Value> = out
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    let answered = |id: Value| all.iter().any(|v| v["id"] == id);
    assert!(all.len() == 3 && answered(json!(1)) && answered(json!(2)));
    assert!(all.iter().any(|v| v["error"]["code"] == -32700), "{out}");
}
