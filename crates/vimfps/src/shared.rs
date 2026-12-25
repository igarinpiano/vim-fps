//! Settings for everyone: `vimfps host --set theme=95 fov=90 nocompass`.
//!
//! They are options of the browser's `:set`, in the same words. Every player
//! has them while on this host, over settings of their own: in its match, and
//! on its page before and after (the title, practice; `/match.json` tells it).
//! An admin changes them at any time with `set` (admin.rs), for everyone at
//! once. What goes by the person or their device (name, volume, which key is
//! forward ...) is not the host's to set.
//!
//! Which options there are is up to the web client: `options.json`, made
//! from web/js/settings.js (scripts/options.mjs). The one of the client being
//! served counts, so a theme that is newer than this program can be set.

use crate::rc::tokenize;
use crate::webclient::{Files, Shared as Web};
use serde::Deserialize;

/// The options a client has.
#[derive(Deserialize)]
pub struct Catalog {
    options: Vec<Opt>,
    /// What `smooth` / `nosmooth` stands for.
    #[serde(default)]
    smooth: Vec<String>,
}

#[derive(Deserialize)]
struct Opt {
    name: String,
    #[serde(default)]
    alias: Vec<String>,
    #[serde(flatten)]
    kind: Kind,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Kind {
    Bool,
    Number {
        min: f64,
        /// None: `inf` too.
        max: Option<f64>,
    },
    /// Each value, followed by other names for it.
    Enum {
        values: Vec<Vec<String>>,
    },
    /// Each player's own (and what only a later program can check).
    #[serde(other)]
    Own,
}

impl Catalog {
    fn read(files: &Files) -> Option<Catalog> {
        serde_json::from_slice(&files.get("options.json")?).ok()
    }

    /// Of the client that came with this program.
    pub fn embedded() -> Catalog {
        Catalog::read(&Files::embedded()).unwrap_or(Catalog {
            options: Vec::new(),
            smooth: Vec::new(),
        })
    }

    /// Of the client being served (one that predates the file: as above).
    pub fn of(web: &Web) -> Catalog {
        web.read()
            .ok()
            .and_then(|f| Catalog::read(&f))
            .unwrap_or_else(Catalog::embedded)
    }

    fn find(&self, name: &str) -> Option<&Opt> {
        self.options
            .iter()
            .find(|o| o.name == name || o.alias.iter().any(|a| a == name))
    }

    /// The names of all that can be set for everyone.
    pub fn names(&self) -> String {
        let names: Vec<&str> = self
            .options
            .iter()
            .filter(|o| !matches!(o.kind, Kind::Own))
            .map(|o| o.name.as_str())
            .collect();
        names.join(" ")
    }

    /// `text` (`theme=95 nocompass fov&` ...) on top of `now`: the words of
    /// all that is set then, in the order of `:options`. Nothing changes
    /// when a word is wrong.
    pub fn apply(&self, now: &[String], text: &str) -> Result<Vec<String>, String> {
        let mut set: Vec<(String, String)> = Vec::new();
        for w in now {
            // (Words of our own making: of an option that is still there.)
            if let Ok(Change::To(list)) = self.word(w) {
                put(&mut set, list);
            }
        }
        for w in tokenize(text) {
            match self.word(&w)? {
                Change::To(list) => put(&mut set, list),
                Change::Drop(names) => set.retain(|(n, _)| !names.contains(n)),
                Change::DropAll => set.clear(),
            }
        }
        let place = |n: &str| self.options.iter().position(|o| o.name == n);
        set.sort_by_key(|(n, _)| place(n));
        Ok(set.into_iter().map(|(_, w)| w).collect())
    }

    fn word(&self, w: &str) -> Result<Change, String> {
        if w == "all&" {
            return Ok(Change::DropAll);
        }
        let (name, value) = match w.find(['=', ':']) {
            Some(i) => (&w[..i], Some(&w[i + 1..])),
            None => (w, None),
        };
        let (name, drop) = match name.strip_suffix('&') {
            Some(n) if value.is_none() => (n, true),
            _ => (name, false),
        };
        // `nocompass`: `compass`, off.
        let (name, off) = match name.strip_prefix("no") {
            Some(n) if self.find(name).is_none() => (n, true),
            _ => (name, false),
        };
        if name == "smooth" {
            if drop {
                return Ok(Change::Drop(self.smooth.clone()));
            }
            let on = switch(value, off)
                .ok_or_else(|| format!("{w}: smooth か nosmooth と書いてください"))?;
            let set = |n: &String| (n.clone(), switched(n, on));
            return Ok(Change::To(self.smooth.iter().map(set).collect()));
        }
        let Some(o) = self.find(name) else {
            return Err(format!(
                "{w}: そういう設定はありません。全員にそろえられるのは: {}",
                self.names()
            ));
        };
        let n = &o.name;
        let word = match &o.kind {
            Kind::Own => {
                return Err(format!(
                    "{w}: {n} は参加者それぞれの設定です (全員にはそろえられません)"
                ));
            }
            _ if drop => return Ok(Change::Drop(vec![n.clone()])),
            Kind::Bool => switch(value, off).map(|on| switched(n, on)),
            Kind::Number { min, max } => value
                .filter(|_| !off)
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|x| x >= min && max.is_none_or(|m| *x <= m))
                .map(|x| format!("{n}={x}")),
            Kind::Enum { values } => value
                .filter(|_| !off)
                .and_then(|v| {
                    values
                        .iter()
                        .find(|names| names.iter().any(|x| loose(x) == loose(v)))
                })
                .map(|names| format!("{n}={}", names[0])),
        };
        match word {
            Some(word) => Ok(Change::To(vec![(n.clone(), word)])),
            None => Err(format!("{w}: {}", o.usage())),
        }
    }
}

impl Opt {
    /// How it is written.
    fn usage(&self) -> String {
        let n = &self.name;
        match &self.kind {
            Kind::Own => String::new(),
            Kind::Bool => format!("{n} か no{n} と書いてください"),
            Kind::Number { min, max } => {
                let max = max.map_or("inf".into(), |m| m.to_string());
                format!("{n}=値 の値は {min}〜{max} の数です")
            }
            Kind::Enum { values } => {
                let names: Vec<&str> = values.iter().map(|v| v[0].as_str()).collect();
                format!("{n}=値 の値は {} のどれかです", names.join(" / "))
            }
        }
    }
}

/// What a word asks for.
enum Change {
    /// (option, its word)
    To(Vec<(String, String)>),
    /// Each their own again.
    Drop(Vec<String>),
    DropAll,
}

fn put(set: &mut Vec<(String, String)>, list: Vec<(String, String)>) {
    for (n, w) in list {
        set.retain(|(m, _)| *m != n);
        set.push((n, w));
    }
}

fn switched(name: &str, on: bool) -> String {
    format!("{}{name}", if on { "" } else { "no" })
}

/// `compass`, `nocompass`, `compass=on`, `compass=off`.
fn switch(value: Option<&str>, off: bool) -> Option<bool> {
    match value {
        None => Some(!off),
        Some(_) if off => None,
        Some(v) => crate::admin::switch(v),
    }
}

/// How values are compared, as the browser does (`Win-95` = `win95`:
/// themes.js).
fn loose(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && !"_.-".contains(*c))
        .collect()
}

/// For people to read: what is set.
pub fn text(set: &[String]) -> String {
    if set.is_empty() {
        "それぞれの設定のまま".into()
    } else {
        set.join(" ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(now: &[&str], text: &str) -> Vec<String> {
        let now: Vec<String> = now.iter().map(|s| s.to_string()).collect();
        Catalog::embedded().apply(&now, text).unwrap()
    }

    #[test]
    fn words_of_set() {
        assert_eq!(ok(&[], "theme=95"), ["theme=95"]);
        assert_eq!(
            ok(&[], "nocompass fov=90 theme=Win-95"),
            ["theme=95", "fov=90", "nocompass"],
            "in the order of :options, names as they are"
        );
        assert_eq!(ok(&[], "theme=グラセフ"), ["theme=gta6"]);
        assert_eq!(
            ok(&[], "sens=8.5 acc=inf"),
            ["sensitivity=8.5", "accel=inf"]
        );
        assert_eq!(
            ok(&[], "compass=off markers=on"),
            ["nocompass", "markers"],
            "as the host's own rules are written"
        );
        assert_eq!(
            ok(&[], "nosmooth interp"),
            ["noadsanim", "nomoveaccel", "noturnanim", "interp"]
        );
    }

    #[test]
    fn on_top_of_what_is_set() {
        assert_eq!(
            ok(&["theme=95", "fov=90"], "theme=gta6"),
            ["theme=gta6", "fov=90"]
        );
        assert_eq!(ok(&["theme=95", "fov=90"], "theme&"), ["fov=90"]);
        assert_eq!(ok(&["theme=95", "nocompass"], "all& fov=70"), ["fov=70"]);
        assert_eq!(ok(&["compass"], "nocompass"), ["nocompass"]);
        assert!(ok(&["noadsanim", "nointerp"], "smooth&").is_empty());
        assert_eq!(ok(&["theme=95"], ""), ["theme=95"]);
        // One that a newer client no longer has is left out.
        assert_eq!(
            ok(&["theme=95", "gone=1"], "fov=60"),
            ["theme=95", "fov=60"]
        );
    }

    #[test]
    fn wrong_words_say_what_is_right() {
        let c = Catalog::embedded();
        for (words, right) in [
            // What there is.
            ("teme=95 xtheme theme+=1 theme? =", "worldtheme"),
            ("theme=98 theme theme= notheme theme=on", "gta6 / vim"),
            ("fov=500 fov=abc fov=nan fov=inf fov= fov nofov", "40〜360"),
            ("accel=-1 accel", "0〜inf"),
            ("compass=3 nocompass=on compass=", "nocompass と"),
            ("smooth=2", "nosmooth"),
            // Each their own: the person and the device.
            (
                "name=x volume=100 vol& notouch forward=j uianim eq=bass",
                "それぞれ",
            ),
        ] {
            for w in words.split(' ') {
                let err = c.apply(&[], w).unwrap_err();
                assert!(err.starts_with(&format!("{w}: ")), "{err}");
                assert!(err.contains(right), "{err}");
                // Nor with others that are right.
                assert!(c.apply(&[], &format!("fov=90 {w} nocompass")).is_err());
            }
        }
    }

    #[test]
    fn a_later_client() {
        // What it has that is new here does not take the rest away.
        let c: Catalog = serde_json::from_str(
            r#"{"options": [
                {"name": "theme", "type": "enum", "values": [["xp"], ["98", "win98"]], "new": 1},
                {"name": "crosshair", "type": "colour", "alias": ["ch"]}
            ], "smooth": []}"#,
        )
        .unwrap();
        assert_eq!(c.apply(&[], "theme=win98").unwrap(), ["theme=98"]);
        assert!(c.apply(&[], "ch=red").is_err());
        assert_eq!(c.names(), "theme");
    }

    #[test]
    fn no_name_is_a_rule_too() {
        // (`set` in the terminal takes both.)
        for o in &Catalog::embedded().options {
            for n in std::iter::once(&o.name).chain(&o.alias) {
                assert_eq!(crate::admin::rule(n), None, "{n}");
            }
        }
    }
}
