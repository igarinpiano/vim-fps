//! In a GitHub Codespace: its own forwarded port is the way in from the
//! internet (`--tunnel`), with no other program needed. `gh`, which every
//! codespace has, opens it to everybody, and closes it again at the end.

use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

/// The codespace this runs in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Codespace {
    name: String,
    domain: String,
}

impl Codespace {
    pub fn here() -> Option<Codespace> {
        Codespace::of(|k| std::env::var(k).ok())
    }

    /// By the variables that GitHub sets in one.
    fn of(var: impl Fn(&str) -> Option<String>) -> Option<Codespace> {
        let word = |k: &str| {
            var(k).filter(|v| {
                let fits = |c: char| c.is_ascii_alphanumeric() || c == '-' || c == '.';
                !v.is_empty() && v.chars().all(fits)
            })
        };
        var("CODESPACES").filter(|v| v == "true")?;
        Some(Codespace {
            name: word("CODESPACE_NAME")?,
            domain: word("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN")
                .unwrap_or_else(|| "app.github.dev".into()),
        })
    }

    /// Where a port of it is on the internet.
    pub fn url(&self, port: u16) -> String {
        format!("https://{}-{port}.{}", self.name, self.domain)
    }

    /// Whether everybody can open the port (a private one asks to sign in).
    async fn is_open(&self, port: u16) -> bool {
        let url = self.url(port);
        let look = tokio::task::spawn_blocking(move || crate::tunnel::ours(&url));
        look.await.unwrap_or(false)
    }

    /// Lets everybody open the port, or only its owner.
    async fn set(&self, port: u16, open: bool) -> Result<(), String> {
        let to = if open { "public" } else { "private" };
        let run = Command::new("gh")
            .args(["codespace", "ports", "visibility"])
            .arg(format!("{port}:{to}"))
            .args(["-c", &self.name])
            .stdin(Stdio::null())
            .kill_on_drop(true)
            .output();
        match tokio::time::timeout(Duration::from_secs(30), run).await {
            Err(_) => Err("gh から返事がありません".into()),
            Ok(Err(e)) => Err(format!("gh を起動できません: {e}")),
            Ok(Ok(out)) if out.status.success() => Ok(()),
            Ok(Ok(out)) => {
                let said = String::from_utf8_lossy(&out.stderr);
                let last = said.lines().rfind(|l| !l.trim().is_empty());
                Err(last.unwrap_or("gh が失敗しました").trim().to_string())
            }
        }
    }

    /// Opens the port to everybody. Ok: whether it was not open before (and
    /// so is to be closed at the end).
    pub async fn open(&self, port: u16) -> Result<bool, String> {
        if self.is_open(port).await {
            return Ok(false);
        }
        // (The codespace may take a moment to find the port.)
        let mut why = String::new();
        for _ in 0..4 {
            match self.set(port, true).await {
                Err(e) => why = e,
                Ok(()) => {
                    for _ in 0..6 {
                        if self.is_open(port).await {
                            return Ok(true);
                        }
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                    why = "公開にしましたが、外から開けません".into();
                }
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
        Err(why)
    }

    /// Only for its owner again.
    pub async fn close(&self, port: u16) {
        match self.set(port, false).await {
            Ok(()) => println!("Codespaces のポート {port} を非公開に戻しました"),
            Err(e) => eprintln!(
                "Codespaces のポート {port} を非公開に戻せませんでした ({e})。「ポート」タブで戻せます"
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_in_a_codespace() {
        let by = |vars: &[(&str, &str)]| {
            Codespace::of(|k| {
                let v = vars.iter().find(|(n, _)| *n == k);
                v.map(|(_, v)| v.to_string())
            })
        };
        let name = ("CODESPACE_NAME", "turbo-trout-v6q5r4j7");
        assert_eq!(by(&[]), None);
        assert_eq!(by(&[name]), None);
        assert_eq!(by(&[("CODESPACES", "true")]), None);
        let c = by(&[("CODESPACES", "true"), ("CODESPACE_NAME", name.1)]).unwrap();
        assert_eq!(
            c.url(7777),
            "https://turbo-trout-v6q5r4j7-7777.app.github.dev"
        );
        // GitHub may change where they are.
        let c = by(&[
            ("CODESPACES", "true"),
            ("CODESPACE_NAME", "a-b"),
            ("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN", "ports.example"),
        ]);
        assert_eq!(c.unwrap().url(80), "https://a-b-80.ports.example");
        // No name that could be read as something else.
        assert_eq!(
            by(&[("CODESPACES", "true"), ("CODESPACE_NAME", "a b/@c")]),
            None
        );
    }
}
