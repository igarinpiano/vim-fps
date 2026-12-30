//! A way in from the internet (`--tunnel`): a Cloudflare Quick Tunnel, which
//! `cloudflared tunnel --url ...` opens as a child process; in a GitHub
//! Codespace its own forwarded port (codespace.rs). It is told as soon as it
//! can really be opened, however long that takes, and made anew when it
//! breaks.

use qrcode::QrCode;
use qrcode::render::unicode;
use serde_json::Value;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc;

/// The URL in a line of cloudflared's log, if any. (When it cannot get one,
/// it says so with the address it asked.)
pub fn find_url(line: &str) -> Option<&str> {
    let start = line.find("https://")?;
    let rest = &line[start..];
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '|' || c == '"')
        .unwrap_or(rest.len());
    let url = &rest[..end];
    (url.ends_with(".trycloudflare.com") && url != "https://api.trycloudflare.com").then_some(url)
}

/// The QR code of a text, a string of 0 and 1 (dark) for each row (empty
/// when it is too long for one).
pub fn qr_rows(text: &str) -> Vec<String> {
    let Ok(code) = QrCode::new(text.as_bytes()) else {
        return Vec::new();
    };
    code.to_colors()
        .chunks(code.width())
        .map(|row| row.iter().map(|c| c.select('1', '0')).collect())
        .collect()
}

/// The QR code of a text for the terminal.
pub fn qr_text(text: &str) -> Option<String> {
    let code = QrCode::new(text.as_bytes()).ok()?;
    Some(code.render::<unicode::Dense1x2>().quiet_zone(true).build())
}

/// "3 分", "40 秒"
fn lasting(t: Duration) -> String {
    match t.as_secs() {
        s @ 0..60 => format!("{s} 秒"),
        s => format!("{} 分", s / 60),
    }
}

/// Whom to ask whether a tunnel can be opened.
#[derive(Clone)]
pub struct Ask {
    /// Name servers that answer over HTTPS. (The system's own would remember
    /// for a while that there is no such name yet, for the players at this
    /// machine, too.)
    dns: Vec<String>,
}

impl Default for Ask {
    fn default() -> Ask {
        Ask {
            dns: vec![
                "https://cloudflare-dns.com/dns-query".into(),
                "https://dns.google/resolve".into(),
            ],
        }
    }
}

/// What came of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Seen {
    /// It can be opened: this host answers there.
    Open,
    /// Its name is not known in the world yet.
    NoName,
    /// It has a name, but nothing of ours answers.
    NoAnswer,
    /// No name server could be asked.
    Unknown,
}

impl Ask {
    /// Whether a name server knows `host`. (Each of them may remember for a
    /// minute that it did not: one that does will do.) None: none of them can
    /// be asked.
    fn named(&self, host: &str) -> Option<bool> {
        let ask = |dns: &String| {
            let v = crate::update::agent(10)
                .get(format!("{dns}?name={host}&type=A"))
                .header("Accept", "application/dns-json")
                .call()
                .ok()?
                .body_mut()
                .read_json::<Value>()
                .ok()?;
            let found = v["Answer"].as_array().is_some_and(|a| !a.is_empty());
            Some(v["Status"].as_i64()? == 0 && found)
        };
        let mut said = None;
        for dns in &self.dns {
            said = said.max(ask(dns));
            if said == Some(true) {
                break;
            }
        }
        said
    }

    fn look(&self, url: &str) -> Seen {
        let host = url.split_once("://").map_or(url, |(_, h)| h);
        match self.named(host.split([':', '/']).next().unwrap_or(host)) {
            None => Seen::Unknown,
            Some(false) => Seen::NoName,
            Some(true) if ours(url) => Seen::Open,
            Some(true) => Seen::NoAnswer,
        }
    }
}

/// Whether a host of vim-fps answers at `url`, open to everybody.
pub fn ours(url: &str) -> bool {
    let told = crate::update::agent(10)
        .get(format!("{url}/server-info.json"))
        .call()
        .and_then(|mut r| r.body_mut().read_json::<Value>());
    told.is_ok_and(|v| v["protocol"].is_u64())
}

/// How often to look, how often to say that it still takes, when to hand the
/// address out all the same, and for how long it may stay unanswered (or
/// nobody be there to ask) until then.
const LOOK: Duration = Duration::from_secs(5);
const SAY: Duration = Duration::from_secs(60);
const LONG: Duration = Duration::from_secs(25 * 60);
const SHORT: Duration = Duration::from_secs(60);

/// How sure it is that the address can be opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sure {
    Yes,
    /// It could not be made out.
    No,
}

/// Waits until `url` can be opened. `say`: how long it has taken so far.
async fn opened(ask: Ask, url: String, look: Duration, say: impl Fn(Duration)) -> Sure {
    let start = Instant::now();
    let mut said = start;
    let mut odd: Option<Instant> = None;
    // (Not at once: a name server asked too soon remembers that there is
    // nothing.)
    tokio::time::sleep(look / 2).await;
    loop {
        let (a, u) = (ask.clone(), url.clone());
        let seen = tokio::task::spawn_blocking(move || a.look(&u)).await;
        match seen.unwrap_or(Seen::Unknown) {
            Seen::Open => return Sure::Yes,
            Seen::NoName => odd = None,
            Seen::NoAnswer | Seen::Unknown => {
                if odd.get_or_insert_with(Instant::now).elapsed() >= SHORT {
                    return Sure::No;
                }
            }
        }
        if start.elapsed() >= LONG {
            return Sure::No;
        }
        if said.elapsed() >= SAY {
            said = Instant::now();
            say(start.elapsed());
        }
        tokio::time::sleep(look).await;
    }
}

/// What there is to tell of a tunnel: an address that can be opened now, or
/// None: the one there was is gone.
pub type News = Option<(String, Sure)>;

/// How one run of cloudflared ended.
enum End {
    /// There is no cloudflared, or it does not start.
    Never,
    /// It had no address to give; the last it said.
    Nothing(Vec<String>),
    /// It had one, which is gone now.
    Broken,
}

/// How long to wait before trying again, one after the other (s).
const AGAIN: [u64; 5] = [10, 30, 60, 120, 300];

/// Keeps a Quick Tunnel to `port` open for as long as this runs. `label`
/// names it in what is printed.
pub async fn keep(port: u16, label: &str, news: mpsc::Sender<News>) {
    let mut failed = 0;
    loop {
        match once(port, label, &news).await {
            End::Never => return,
            End::Broken => {
                failed = 0;
                eprintln!("  {label}: トンネルが切れました。作り直します (URL は変わります)");
                if news.send(None).await.is_err() {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
            End::Nothing(log) => {
                eprintln!("  {label}: リンクを作れませんでした。cloudflared の最後の表示:");
                for l in &log {
                    eprintln!("    {l}");
                }
                let Some(&wait) = AGAIN.get(failed) else {
                    eprintln!("  {label}: {} 回試しましたが、作れませんでした", failed + 1);
                    eprintln!(
                        "  (~/.cloudflared/config.yml があると、Quick Tunnel は起動しません。LAN ではこのまま遊べます)"
                    );
                    return;
                };
                failed += 1;
                // (Asked too often: only time helps.)
                let busy = log.iter().any(|l| l.contains("429"));
                let wait = Duration::from_secs(if busy { wait.max(60) } else { wait });
                eprintln!("  {label}: {}後にもう一度試します", lasting(wait));
                tokio::time::sleep(wait).await;
            }
        }
    }
}

async fn once(port: u16, label: &str, news: &mpsc::Sender<News>) -> End {
    let spawned = Command::new("cloudflared")
        .args([
            "tunnel",
            "--no-autoupdate",
            "--url",
            &format!("http://127.0.0.1:{port}"),
        ])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn();
    let mut child = match spawned {
        Ok(c) => c,
        Err(e) => {
            if e.kind() == std::io::ErrorKind::NotFound {
                eprintln!("  トンネル: cloudflared が見つかりません。インストールしてください:");
                eprintln!(
                    "    https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
                );
            } else {
                eprintln!("  トンネル: cloudflared を起動できません: {e}");
            }
            eprintln!("  (LAN ではこのまま遊べます)");
            return End::Never;
        }
    };
    let Some(stderr) = child.stderr.take() else {
        return End::Never;
    };
    let mut lines = BufReader::new(stderr).lines();
    let mut log = Vec::new();
    let url = loop {
        // (Whatever is no text is skipped.)
        match lines.next_line().await {
            Ok(Some(line)) => {
                if let Some(url) = find_url(&line) {
                    break url.to_string();
                }
                log.push(line);
            }
            Ok(None) => {
                let last = log.split_off(log.len().saturating_sub(6));
                return End::Nothing(last);
            }
            Err(_) => {}
        }
    };
    let say = |t: Duration| {
        println!(
            "  {label}: まだ開けません ({}たちました)。このまま待ってください",
            lasting(t)
        );
    };
    let waits = opened(Ask::default(), url.clone(), LOOK, say);
    tokio::pin!(waits);
    let hint = tokio::time::sleep(Duration::from_secs(12));
    tokio::pin!(hint);
    let (mut told, mut hinted) = (false, false);
    loop {
        tokio::select! {
            line = lines.next_line() => {
                if let Ok(None) = line {
                    return End::Broken;
                }
            }
            _ = &mut hint, if !told && !hinted => {
                hinted = true;
                println!("  {label}: リンクを作りました。開けるようになるのを待っています");
                println!("  (Cloudflare の側で数分、長いと 20 分以上かかることがあります。開けるようになったら、ここに URL を出します。止めると最初からやり直しです)");
            }
            sure = &mut waits, if !told => {
                told = true;
                if news.send(Some((url.clone(), sure))).await.is_err() {
                    return End::Never;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn qr_is_square_with_its_corners() {
        let rows = qr_rows("http://192.168.1.5:7777/#pw=abc");
        assert!(rows.len() >= 21);
        assert!(rows.iter().all(|r| r.len() == rows.len()));
        // The finder pattern at the top left: 7 dark, 1 light.
        assert!(rows[0].starts_with("11111110"), "{}", rows[0]);
        assert!(rows[1].starts_with("10000010"), "{}", rows[1]);
        assert!(qr_rows(&"x".repeat(5000)).is_empty(), "too long");
    }

    #[test]
    fn finds_the_url() {
        let line = "2026-11-04T07:00:00Z INF |  https://fancy-words-here.trycloudflare.com                            |";
        assert_eq!(
            find_url(line),
            Some("https://fancy-words-here.trycloudflare.com")
        );
        for other in [
            "INF see https://www.cloudflare.com/website-terms/",
            "failed to request quick Tunnel: Post \"https://api.trycloudflare.com/tunnel\": context deadline exceeded",
            "ERR lookup https://api.trycloudflare.com : no such host",
        ] {
            assert_eq!(find_url(other), None, "{other}");
        }
    }

    #[test]
    fn times_in_words() {
        assert_eq!(lasting(Duration::from_secs(40)), "40 秒");
        assert_eq!(lasting(Duration::from_secs(60)), "1 分");
        assert_eq!(lasting(Duration::from_secs(200)), "3 分");
    }

    /// A server on this machine that says each of `say` in turn, and the last
    /// one from then on: (path it is asked for, status, body). Its address.
    fn server(say: Vec<(&'static str, u16, &'static str)>) -> (String, Arc<AtomicUsize>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let at = format!("127.0.0.1:{}", l.local_addr().unwrap().port());
        let asked = Arc::new(AtomicUsize::new(0));
        let n = asked.clone();
        std::thread::spawn(move || {
            for mut s in l.incoming().flatten() {
                let mut buf = [0; 2048];
                let got = s.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..got]).into_owned();
                let i = n.load(Ordering::SeqCst).min(say.len() - 1);
                let (path, status, body) = say[i];
                n.fetch_add(1, Ordering::SeqCst);
                let ok = head.starts_with(&format!("GET {path}"));
                let (status, body) = if ok { (status, body) } else { (500, "?") };
                let _ = write!(
                    s,
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        (at, asked)
    }

    const NO_NAME: (&str, u16, &str) = ("/dns?name=127.0.0.1&type=A", 200, r#"{"Status":3}"#);
    const NAME: (&str, u16, &str) = (
        "/dns?name=127.0.0.1&type=A",
        200,
        r#"{"Status":0,"Answer":[{"data":"104.16.0.1"}]}"#,
    );

    #[tokio::test]
    async fn an_address_is_told_once_it_can_be_opened() {
        // No name yet; a name, but the tunnel is not there; then all of it.
        let (at, asked) = server(vec![
            NO_NAME,
            NO_NAME,
            NAME,
            ("/server-info.json", 530, "error code: 1033"),
            NAME,
            (
                "/server-info.json",
                200,
                r#"{"name":"vim-fps","protocol":6}"#,
            ),
        ]);
        let ask = Ask {
            dns: vec![format!("http://{at}/dns")],
        };
        let url = format!("http://{at}");
        let sure = opened(ask, url, Duration::from_millis(5), |_| {}).await;
        assert_eq!(sure, Sure::Yes);
        assert_eq!(asked.load(Ordering::SeqCst), 6);
    }

    #[test]
    fn who_can_be_asked() {
        let (at, _) = server(vec![NAME]);
        let gone = "http://127.0.0.1:1/dns".to_string();
        // The first name server is not to be reached: the next.
        let ask = Ask {
            dns: vec![gone.clone(), format!("http://{at}/dns")],
        };
        assert_eq!(ask.named("127.0.0.1"), Some(true));
        let ask = Ask {
            dns: vec![gone.clone()],
        };
        assert_eq!(ask.named("127.0.0.1"), None);
        // One still remembers that there was no such name; and none does.
        let (old, _) = server(vec![NO_NAME]);
        let (at, _) = server(vec![NAME]);
        let old = format!("http://{old}/dns");
        let both = Ask {
            dns: vec![old.clone(), format!("http://{at}/dns")],
        };
        assert_eq!(both.named("127.0.0.1"), Some(true));
        let only = Ask {
            dns: vec![gone, old],
        };
        assert_eq!(only.named("127.0.0.1"), Some(false));
        assert_eq!(ask.look("http://127.0.0.1:1"), Seen::Unknown);
        // Somebody else's page is not ours.
        let (at, _) = server(vec![("/server-info.json", 200, "{}")]);
        assert!(!ours(&format!("http://{at}")));
    }
}
