//! The host's admin: who may run the matches, and the commands they use.
//!
//! An admin does not play. They watch everything (ranking, health, ping,
//! everyone's view) and start and end the matches, from the admin page
//! (`/admin.html#key=...`, over a WebSocket that must open with a key) or
//! from the terminal `vimfps host` runs in. Players have no way to start,
//! end or change a match.

use crate::shared::Catalog;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::net::IpAddr;
use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use vimfps_core::protocol::{AdminMsg, AdminState, BotOrder, MatchSettings, Phase};
use vimfps_core::sim::{BOT_SKILL_NAMES, MAX_BOTS, MAX_TIME_LIMIT};
use vimfps_core::{ClientId, Room};

/// One person allowed in as admin.
#[derive(Clone, Debug, PartialEq)]
pub struct Admin {
    pub name: String,
    pub key: String,
    /// Made up at start-up (not given with --admin).
    pub generated: bool,
}

/// Shortest key accepted from --admin (a made-up one is 24 characters).
pub const MIN_KEY: usize = 8;

/// `--admin` values: "名前:鍵" or just "鍵". Empty: one key is made up.
pub fn parse_admins(specs: &[String]) -> Result<Vec<Admin>, String> {
    let mut out: Vec<Admin> = Vec::new();
    for spec in specs.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let (name, key) = match spec.split_once(':') {
            Some((n, k)) => (n.trim().to_string(), k.trim().to_string()),
            None => (String::new(), spec.to_string()),
        };
        if key.chars().count() < MIN_KEY {
            return Err(format!(
                "管理者の鍵は {MIN_KEY} 文字以上にしてください (--admin 名前:鍵)"
            ));
        }
        if key.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("管理者の鍵に空白は使えません".into());
        }
        if out.iter().any(|a| a.key == key) {
            return Err("同じ鍵が 2 回指定されています".into());
        }
        let name = if name.is_empty() {
            format!("管理者{}", out.len() + 1)
        } else {
            name.chars().take(16).collect()
        };
        out.push(Admin {
            name,
            key,
            generated: false,
        });
    }
    if out.is_empty() {
        out.push(Admin {
            name: "ホスト".into(),
            key: new_key(),
            generated: true,
        });
    }
    Ok(out)
}

/// A random key: 24 characters from an alphabet without look-alikes
/// (about 130 bits). The randomness comes from the OS through the seeds
/// of std's hash maps.
pub fn new_key() -> String {
    const ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut out = String::with_capacity(24);
    let mut n = 0u64;
    while out.len() < 24 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(n);
        h.write_u128(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0),
        );
        let mut v = h.finish();
        n += 1;
        for _ in 0..4 {
            out.push(ALPHABET[(v % ALPHABET.len() as u64) as usize] as char);
            v /= ALPHABET.len() as u64;
        }
    }
    out.truncate(24);
    out
}

/// Compares in time that does not depend on where the strings differ.
fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Wrong keys allowed from one address before it is shut out.
const MAX_FAILS: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(60);

/// The admins, and the addresses that guessed wrong too often.
pub struct Gate {
    admins: Vec<Admin>,
    fails: Mutex<HashMap<IpAddr, (u32, Instant)>>,
}

impl Gate {
    pub fn new(admins: Vec<Admin>) -> Gate {
        Gate {
            admins,
            fails: Mutex::new(HashMap::new()),
        }
    }

    pub fn admins(&self) -> &[Admin] {
        &self.admins
    }

    /// The admin this key belongs to. Err: why not.
    pub fn check(&self, ip: IpAddr, key: &str) -> Result<String, String> {
        let now = Instant::now();
        let mut fails = self.fails.lock().unwrap_or_else(|e| e.into_inner());
        fails.retain(|_, (_, at)| now.duration_since(*at) < LOCKOUT);
        if fails.get(&ip).is_some_and(|(n, _)| *n >= MAX_FAILS) {
            return Err("鍵の間違いが続いたため、1 分間は入れません".into());
        }
        // Every key is compared, so the time does not tell which matched.
        let found = self
            .admins
            .iter()
            .fold(None, |hit, a| if same(&a.key, key) { Some(a) } else { hit });
        match found {
            Some(a) => {
                fails.remove(&ip);
                Ok(a.name.clone())
            }
            None => {
                let e = fails.entry(ip).or_insert((0, now));
                e.0 += 1;
                e.1 = now;
                Err("管理者の鍵が違います".into())
            }
        }
    }
}

// ---------------------------------------------------------------- commands

/// What a command asks of the host besides the room (the host owns the
/// connections).
pub enum Effect {
    None,
    /// Disconnect this player.
    Kick(ClientId),
}

/// Carries out an admin's message on the room.
pub fn apply(room: &mut Room, who: &str, msg: AdminMsg) -> (Result<String, String>, Effect) {
    let r = match msg {
        AdminMsg::Hello { .. } => Err("もう入っています".into()),
        // Run by the host (it needs the connections).
        AdminMsg::Command { .. } => Err("コマンドはホストが実行します".into()),
        AdminMsg::Start { countdown } => room.admin_start(countdown),
        AdminMsg::Cancel => room.admin_cancel(),
        AdminMsg::End => room.admin_end(),
        AdminMsg::Lobby => room.admin_lobby(),
        AdminMsg::Settings { settings, relevel } => room.admin_settings(settings, relevel),
        AdminMsg::Auto { on } => Ok(room.set_auto(on)),
        AdminMsg::Spectate { id } => room.admin_spectate(id),
        AdminMsg::Bots { n } => room.admin_bots(n),
        AdminMsg::BotLevel { id, level } => room.admin_bot_level(id, level),
        AdminMsg::BotLevelAll { level } => room.admin_bot_level_all(level),
        AdminMsg::BotMix { counts } => room.admin_bot_mix(&counts),
        AdminMsg::BotOrder { order } => room.admin_bot_order(order),
        AdminMsg::Say { text } => room.announce(who, &text),
        AdminMsg::Kick { id } => {
            return match room.name_of(id).map(str::to_string) {
                None => (Err("その人はいません".into()), Effect::None),
                Some(_) if room.is_bot(id) => (
                    Err("bot は退出させられません (bot の数で調整してください)".into()),
                    Effect::None,
                ),
                Some(name) => (Ok(format!("{name} を退出させました")), Effect::Kick(id)),
            };
        }
    };
    (r, Effect::None)
}

pub const HELP: &str = "\
管理コマンド (この端末で入力して Enter):
  status              状態と参加者の一覧 (HP・キル・デス・ping)   短く: s
  start [秒]          試合を開始 (既定 5 秒の秒読み。0 ですぐ)
  cancel              開始の秒読みを取り消す
  end                 試合を終了 (結果を出して待機中へ)
  lobby               すぐ待機中に戻す (結果なし)
  auto on|off         結果のあと、次の試合を自動で始めるか
  set 項目=値 ...     ルール: time=分 frags=キル数 bots=数 skill=1〜5
                      respawn=on|off ring=on|off tanks=on|off
                      (待機中・秒読み中はこれから始まる試合、試合中は次の試合。
                      skill を変えても、いる bot の強さはそのまま: level all で全員)
  set theme=95 ...    全員の設定をすぐそろえる (ゲームの :set と同じ書き方。
                      例 set fov=90 nocompass。theme& でそれぞれの設定に戻す、
                      all& で全部。set だけで今の内容と使える名前)
  set nouserskin      各自のスキンと :texture を使わせない (見た目も効果音も。
                      theme をそろえている間は、これが無くても使いません)
  bots 数             bot の数をすぐ変える (0〜500。増えた bot は全体の強さ)
  bots 5:5 4:2 ...    強さごとの数ですぐそろえる (強さ 5 を 5 体、4 を 2 体、ほかは 0)
  order strong|weak|random   bot の番号の振り方 (強い順・弱い順・ランダム)
  level 名前|番号 1〜5   bot 1 体の強さをすぐ変える (auto で全体の設定に戻す)
  level all 1〜5      全員の強さをすぐ変える (auto で全員を全体の設定に)
  ai                  AI の参加者 (MCP) の一覧と、つなぐための URL
  ai on|off           AI を参加させるか
  ai 1〜5             AI の腕前 (反応・照準) をすぐ変える
  ai range 距離       AI に敵の手がかり (文字・▼・地図・銃声) を出す距離 (m、0〜250)。
                      もっと遠い敵は、AI が画像の中から自分で見つける
  ai see picture      AI に渡すもの: picture 画像のみ / text テキストのみ / both 両方
  kick 名前|番号      退出させる
  watch 名前|番号     観戦に回す
  say テキスト        全員にメッセージ
  admins              管理ページの URL (鍵つき)
  help                この説明";

/// `ai`: whether AI players are let in, how good their hands are, how far off
/// there are hints of enemies for them, and whether they are given pictures,
/// words or both. `urls`: where they connect.
pub fn ai(
    room: &Room,
    terms: &crate::ai::Terms,
    urls: &[String],
    word: &str,
) -> Result<String, String> {
    use crate::ai::See;
    let (skill, range) = (&terms.skill, &terms.range);
    let now = skill.load(Ordering::Relaxed);
    let far = || match range.load(Ordering::Relaxed) {
        0 => "手がかりなし (画像で見つけて指した相手とだけ戦う)".to_string(),
        r if r >= crate::ai::ALL_IN_SIGHT => "見える敵すべて".into(),
        r => format!("{r} m (もっと遠い敵は、画像の中から自分で見つける)"),
    };
    let see = || match terms.see() {
        See::Both => "画像とテキスト",
        See::Picture => "画像のみ",
        See::Text => "テキストのみ",
    };
    let name = |l: u8| BOT_SKILL_NAMES[l.clamp(1, 5) as usize - 1];
    let (first, rest) = word.split_once([' ', '=']).unwrap_or((word, ""));
    let rest = rest.trim();
    match first {
        "" | "?" => {
            let who: Vec<String> = room
                .admin_state()
                .players
                .iter()
                .filter(|p| p.ai)
                .map(|p| format!("#{} {}", p.id, p.name))
                .collect();
            let mut out = if now == 0 {
                "AI は参加できません (ai on で参加できるようになります)".to_string()
            } else {
                format!("AI は参加できます (腕前 {now} {})", name(now))
            };
            out.push_str(&format!("\n  手がかりの距離: {}", far()));
            out.push_str(&format!("\n  渡すもの: {}", see()));
            if !who.is_empty() {
                out.push_str(&format!("\n  いまいる AI: {}", who.join(", ")));
            }
            for u in urls {
                out.push_str(&format!("\n  つなぐ URL (MCP): {u}"));
            }
            Ok(out)
        }
        "off" => {
            skill.store(0, Ordering::Relaxed);
            Ok("AI は新しく参加できません (いまいる AI は残ります。退出は kick)".into())
        }
        "on" => {
            if now == 0 {
                skill.store(crate::ai::DEFAULT_SKILL, Ordering::Relaxed);
            }
            let l = skill.load(Ordering::Relaxed);
            Ok(format!("AI が参加できます (腕前 {l} {})", name(l)))
        }
        "range" => {
            if !rest.is_empty() {
                let to = rest.trim_end_matches('m').trim().parse::<u32>().ok();
                let to = to.filter(|r| *r <= crate::ai::ALL_IN_SIGHT).ok_or(
                    "ai range 0〜250 (m) で指定してください。0: 手がかりなし、250: 見える敵すべて",
                )?;
                range.store(to, Ordering::Relaxed);
            }
            Ok(format!("AI への手がかりの距離: {}", far()))
        }
        "see" => {
            if !rest.is_empty() {
                let to = match rest {
                    "両方" => Some(See::Both),
                    "画像" | "画像のみ" => Some(See::Picture),
                    "テキスト" | "テキストのみ" | "文字" => Some(See::Text),
                    w => See::parse(w),
                };
                terms.set_see(to.ok_or(
                    "ai see both (両方)、ai see picture (画像のみ)、ai see text (テキストのみ) で指定してください",
                )?);
            }
            Ok(format!("AI に渡すもの: {}", see()))
        }
        _ => match word.parse::<u8>() {
            Ok(l @ 1..=5) => {
                skill.store(l, Ordering::Relaxed);
                Ok(format!("AI の腕前: {l} ({})", name(l)))
            }
            _ => Err(
                "ai on、ai off、ai 1〜5、ai range 0〜250、ai see both / picture / text のどれかで指定してください"
                    .into(),
            ),
        },
    }
}

/// A line typed into the host's terminal, but for those that take more than
/// the room (`status`, `ai`, and `set`: see `set`). `Ok(None)`: nothing to
/// say.
pub fn parse_line(room: &Room, line: &str) -> Result<Option<AdminMsg>, String> {
    let line = line.trim();
    let (cmd, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
    let rest = rest.trim();
    let who = |rest: &str| -> Result<ClientId, String> {
        if rest.is_empty() {
            return Err("名前か番号を指定してください (status で一覧)".into());
        }
        room.find(rest)
            .ok_or_else(|| format!("{rest} という人はいません (status で一覧)"))
    };
    let msg = match cmd {
        "" => return Ok(None),
        "start" | "go" => AdminMsg::Start {
            countdown: if rest.is_empty() {
                5.0
            } else {
                rest.parse::<f32>()
                    .map_err(|_| format!("秒数が読めません: {rest}"))?
            },
        },
        "cancel" => AdminMsg::Cancel,
        "end" | "stop" => AdminMsg::End,
        "lobby" => AdminMsg::Lobby,
        "auto" => AdminMsg::Auto {
            on: switch(rest).ok_or("auto on か auto off で指定してください")?,
        },
        "bots" if rest.contains(':') => AdminMsg::BotMix {
            counts: parse_mix(rest)?.to_vec(),
        },
        "bots" => AdminMsg::Bots {
            n: rest
                .parse()
                .map_err(|_| format!("bot の数が読めません: {rest} (強さごとなら bots 5:5 4:2)"))?,
        },
        "order" | "botorder" => AdminMsg::BotOrder {
            order: match rest {
                "strong" | "level" | "強い順" => BotOrder::Strong,
                "weak" | "弱い順" => BotOrder::Weak,
                "random" | "ランダム" => BotOrder::Random,
                _ => {
                    return Err(
                        "order strong (強い順) か weak (弱い順) か random で指定してください"
                            .into(),
                    );
                }
            },
        },
        "level" | "skill" => {
            let (name, lv) = rest
                .rsplit_once(char::is_whitespace)
                .ok_or("level 名前 1〜5 (auto で全体の設定) で指定してください")?;
            let level = if lv == "auto" {
                None
            } else {
                Some(
                    lv.parse::<u8>()
                        .ok()
                        .filter(|l| (1..=5).contains(l))
                        .ok_or("強さは 1〜5 か auto で指定してください")?,
                )
            };
            match name.trim() {
                "all" | "全員" => AdminMsg::BotLevelAll { level },
                name => AdminMsg::BotLevel {
                    id: who(name)?,
                    level,
                },
            }
        }
        "kick" => AdminMsg::Kick { id: who(rest)? },
        "watch" | "spectate" => AdminMsg::Spectate { id: who(rest)? },
        "say" => AdminMsg::Say {
            text: rest.to_string(),
        },
        _ => return Err(format!("知らないコマンドです: {cmd} (help で一覧)")),
    };
    Ok(Some(msg))
}

/// `5:5 4:2` (skill:count ...): the bots of each skill, `[skill 1 ...
/// skill 5]`. Skills not named get none.
pub fn parse_mix(text: &str) -> Result<[u32; 5], String> {
    let mut mix = [0u32; 5];
    for word in text.split_whitespace() {
        let (l, n) = word
            .split_once(':')
            .ok_or_else(|| format!("{word}: 強さ:数 で書いてください (例 bots 5:5 4:2)"))?;
        let l = l
            .parse::<usize>()
            .ok()
            .filter(|l| (1..=5).contains(l))
            .ok_or_else(|| format!("{word}: 強さは 1〜5 です"))?;
        mix[l - 1] = n.parse().map_err(|_| format!("{word}: 数が読めません"))?;
    }
    Ok(mix)
}

/// `set time=5 theme=95`: the rules, and the settings everyone has (words of
/// `:set`, see shared.rs), together or apart. When a word of it is wrong,
/// nothing changes. Without any: what is set, and what can be.
pub fn set(room: &mut Room, options: &Catalog, text: &str) -> Result<String, String> {
    let (rules, shared): (Vec<&str>, Vec<&str>) =
        text.split_whitespace().partition(|w| rule(w).is_some());
    if rules.is_empty() && shared.is_empty() {
        return Ok(format!(
            "ルール: {}\n全員の設定: {}\n\n\
             ルールの項目: time= frags= bots= skill= respawn= ring= tanks=\n\
             全員にそろえられる設定: {}\n\
             例: set time=5 ring=off · set theme=95 fov=90 nocompass · \
             set theme& (theme をそれぞれの設定に戻す) · set all& (全部戻す)",
            vimfps_core::sim::rules_text(&room.next_settings()),
            crate::shared::text(room.shared()),
            options.names(),
        ));
    }
    let all = options.apply(room.shared(), &shared.join(" "))?;
    let mut said = Vec::new();
    if !rules.is_empty() {
        let s = parse_settings(room.next_settings(), &rules.join(" "))?;
        said.push(room.admin_settings(s, false)?);
    }
    if !shared.is_empty() {
        said.push(format!("全員の設定: {}", crate::shared::text(&all)));
        room.share(all);
    }
    Ok(said.join(" · "))
}

/// The rule a word of `set` is about, by any of its names (`time=5`).
pub fn rule(word: &str) -> Option<&'static str> {
    Some(match word.split('=').next()? {
        "time" | "time-limit" => "time",
        "frags" | "frag-limit" | "kills" => "frags",
        "bots" => "bots",
        "skill" | "bot-skill" => "skill",
        "respawn" => "respawn",
        "ring" => "ring",
        "tanks" => "tanks",
        _ => return None,
    })
}

pub fn switch(v: &str) -> Option<bool> {
    match v.to_ascii_lowercase().as_str() {
        "on" | "yes" | "true" | "1" => Some(true),
        "off" | "no" | "false" | "0" => Some(false),
        _ => None,
    }
}

/// The number of `k=v`, from `lo` to `hi`: one outside is an error, not cut
/// to fit without a word.
fn within<T>(k: &str, v: &str, lo: T, hi: T) -> Result<T, String>
where
    T: std::str::FromStr + PartialOrd + std::fmt::Display,
{
    match v.parse::<T>() {
        Ok(n) if n >= lo && n <= hi => Ok(n),
        Ok(_) => Err(format!("{k}={v}: {lo}〜{hi} で書いてください")),
        Err(_) => Err(format!("{k}={v}: 数で書いてください ({lo}〜{hi})")),
    }
}

/// `time=10 frags=25 ...` on top of `base`.
pub fn parse_settings(mut s: MatchSettings, text: &str) -> Result<MatchSettings, String> {
    for word in text.split_whitespace() {
        let (k, v) = word
            .split_once('=')
            .ok_or_else(|| format!("{word}: 項目=値 で書いてください"))?;
        let flag = || format!("{k}={v}: on か off で書いてください");
        match rule(k) {
            Some("time") => s.time_limit = within(k, v, 0.5, MAX_TIME_LIMIT)?,
            Some("frags") => s.frag_limit = within(k, v, 1, 999)?,
            Some("bots") => s.bots = within(k, v, 0, MAX_BOTS)?,
            Some("skill") => s.bot_skill = within(k, v, 1, 5)?,
            Some("respawn") => s.respawn = switch(v).ok_or_else(flag)?,
            Some("ring") => s.ring = switch(v).ok_or_else(flag)?,
            Some("tanks") => s.tanks = switch(v).ok_or_else(flag)?,
            _ => return Err(format!("{k}: そういう項目はありません")),
        }
    }
    Ok(s)
}

fn clock(secs: f32) -> String {
    let s = secs.max(0.0) as u32;
    format!("{}:{:02}", s / 60, s % 60)
}

pub fn phase_text(st: &AdminState) -> String {
    match st.phase {
        Phase::Lobby => "待機中 (start で開始)".into(),
        Phase::Countdown => format!("開始まで {} 秒", st.countdown.unwrap_or(0.0)),
        Phase::Live => format!("試合中 · 残り {}", clock(st.left)),
        Phase::Results => format!(
            "結果表示中 · {} 秒後に{}",
            st.intermission.unwrap_or(0.0),
            if st.auto {
                "次の試合"
            } else {
                "待機中へ"
            }
        ),
    }
}

fn rules(s: &MatchSettings) -> String {
    vimfps_core::sim::rules_text(s)
}

/// What `status` prints.
pub fn status(st: &AdminState) -> String {
    let mut out = String::new();
    out.push_str(&format!("状態: {}\n", phase_text(st)));
    out.push_str(&format!("この試合: {}\n", rules(&st.settings)));
    if st.next != st.settings {
        out.push_str(&format!("次の試合: {}\n", rules(&st.next)));
    }
    if !st.shared.is_empty() {
        out.push_str(&format!("全員の設定: {}\n", st.shared.join(" ")));
    }
    if st.bot_mix.iter().any(|n| *n > 0) {
        out.push_str(&format!(
            "bot: {} · 番号は{}\n",
            vimfps_core::sim::mix_text(&st.bot_mix),
            match st.bot_order {
                BotOrder::Strong => "強い順",
                BotOrder::Weak => "弱い順",
                BotOrder::Random => "ランダム",
            }
        ));
    }
    out.push_str(&format!(
        "結果のあと: {}\n",
        if st.auto {
            "自動で次の試合"
        } else {
            "待機中 (start で開始)"
        }
    ));
    let mut playing: Vec<_> = st.players.iter().filter(|p| !p.spectator).collect();
    // People first, then the bots by the number in their names (which goes
    // by their strength, and not with the one they are called by here).
    playing.sort_by_key(|p| {
        let nth = p.name.strip_prefix("bot-").and_then(|n| n.parse().ok());
        (p.bot, nth.filter(|_| p.bot).unwrap_or(p.id))
    });
    if playing.is_empty() {
        out.push_str("参加者はまだいません\n");
    } else {
        out.push_str("  番号  名前              HP  キル  デス   ping\n");
        for p in &playing {
            let hp = if p.alive {
                format!("{:>3}", p.hp as i32)
            } else if p.out {
                "OUT".into()
            } else {
                "  -".into()
            };
            let ping = match p.ping {
                Some(ms) => format!("{:>4} ms", ms.round() as i32),
                None if p.bot => format!("  bot {}", p.level.unwrap_or(3)),
                None => "      -".into(),
            };
            out.push_str(&format!(
                "  #{:<4} {} {}  {:>4}  {:>4}  {}\n",
                p.id,
                pad(&p.name, 16),
                hp,
                p.kills,
                p.deaths,
                ping
            ));
        }
    }
    let watching: Vec<&str> = st
        .players
        .iter()
        .filter(|p| p.spectator)
        .map(|p| p.name.as_str())
        .collect();
    if !watching.is_empty() {
        out.push_str(&format!("観戦: {}\n", watching.join(", ")));
    }
    out.trim_end().to_string()
}

/// Pads to a width in terminal columns (CJK characters are two wide).
fn pad(s: &str, width: usize) -> String {
    let mut w = 0;
    let mut out = String::new();
    for c in s.chars() {
        let cw = if (c as u32) >= 0x1100 { 2 } else { 1 };
        if w + cw > width {
            break;
        }
        w += cw;
        out.push(c);
    }
    out.extend(std::iter::repeat_n(' ', width - w));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;
    use vimfps_core::Config;

    #[test]
    fn admins_from_options() {
        let a = parse_admins(&[]).unwrap();
        assert_eq!(a.len(), 1);
        assert!(a[0].generated);
        assert_eq!(a[0].key.len(), 24);
        let a = parse_admins(&["igarin:longenough".into(), "secretkey9".into()]).unwrap();
        assert_eq!(a[0].name, "igarin");
        assert_eq!(a[0].key, "longenough");
        assert_eq!(a[1].name, "管理者2");
        assert!(!a[1].generated);
        assert!(parse_admins(&["a:short".into()]).is_err());
        assert!(parse_admins(&["x:samesame1".into(), "y:samesame1".into()]).is_err());
        assert_ne!(new_key(), new_key());
    }

    #[test]
    fn terms_for_ai_players() {
        let room = Room::new(Config::default());
        let terms = crate::ai::Terms::new(3, 25, crate::ai::See::Both);
        let say = |w: &str| ai(&room, &terms, &["http://x/mcp".into()], w);
        let now = || {
            let skill = terms.skill.load(Ordering::Relaxed);
            (
                skill,
                terms.range.load(Ordering::Relaxed),
                terms.see().word(),
            )
        };
        let all = say("").unwrap();
        for part in ["腕前 3", "25 m", "画像とテキスト", "http://x/mcp"] {
            assert!(all.contains(part), "{all}");
        }
        assert!(say("range 0").unwrap().contains("手がかりなし"));
        assert_eq!(now(), (3, 0, "both"));
        assert!(say("range=250").unwrap().contains("見える敵すべて"));
        assert!(say("range 40m").unwrap().contains("40 m"));
        assert!(say("range").unwrap().contains("40 m"));
        assert!(say("see picture").unwrap().contains("画像のみ"));
        assert_eq!(now(), (3, 40, "picture"));
        say("see テキスト").unwrap();
        assert!(say("see").unwrap().contains("テキストのみ"));
        for wrong in [
            "range 251",
            "range -5",
            "range x",
            "ranger",
            "see all",
            "sees",
            "6",
            "0",
        ] {
            assert!(say(wrong).is_err(), "{wrong}");
        }
        assert_eq!(now(), (3, 40, "text"));
        say("off").unwrap();
        assert_eq!(now().0, 0);
        say("on").unwrap();
        say("5").unwrap();
        assert_eq!(now(), (5, 40, "text"));
    }

    #[test]
    fn wrong_keys_lock_out() {
        let gate = Gate::new(parse_admins(&["igarin:rightkey1".into()]).unwrap());
        let ip = IpAddr::from(Ipv4Addr::new(10, 0, 0, 2));
        let other = IpAddr::from(Ipv4Addr::new(10, 0, 0, 3));
        assert_eq!(gate.check(ip, "rightkey1").unwrap(), "igarin");
        for _ in 0..MAX_FAILS {
            assert!(gate.check(ip, "wrongkey").is_err());
        }
        // Even the right key is refused for a while.
        assert!(gate.check(ip, "rightkey1").is_err());
        assert!(gate.check(other, "rightkey1").is_ok());
    }

    #[test]
    fn terminal_commands() {
        let mut room = Room::new(Config {
            seed: 3,
            managed: true,
            ..Default::default()
        });
        let id = room
            .join("alice", None, vimfps_core::PROTOCOL, false)
            .unwrap();
        assert_eq!(
            parse_line(&room, "start").unwrap(),
            Some(AdminMsg::Start { countdown: 5.0 })
        );
        assert_eq!(
            parse_line(&room, "start 0").unwrap(),
            Some(AdminMsg::Start { countdown: 0.0 })
        );
        assert_eq!(
            parse_line(&room, "kick alice").unwrap(),
            Some(AdminMsg::Kick { id })
        );
        assert_eq!(
            parse_line(&room, &format!("watch #{id}")).unwrap(),
            Some(AdminMsg::Spectate { id })
        );
        assert!(parse_line(&room, "kick nobody").is_err());
        assert!(parse_line(&room, "dance").is_err());
        assert_eq!(
            parse_line(&room, "bots 3").unwrap(),
            Some(AdminMsg::Bots { n: 3 })
        );
        let (r, _) = apply(&mut room, "igarin", AdminMsg::Bots { n: 2 });
        assert!(r.is_ok());
        let bot = room.find("bot-2").unwrap();
        assert_eq!(
            parse_line(&room, "level bot-2 5").unwrap(),
            Some(AdminMsg::BotLevel {
                id: bot,
                level: Some(5)
            })
        );
        let (r, _) = apply(
            &mut room,
            "igarin",
            AdminMsg::BotLevel {
                id: bot,
                level: Some(5),
            },
        );
        assert!(r.is_ok(), "{r:?}");
        let st = room.admin_state();
        let b = st.players.iter().find(|p| p.id == bot).unwrap();
        assert_eq!((b.level, b.own_level), (Some(5), true));
        assert!(parse_line(&room, "level alice 3").is_ok());
        let (r, _) = apply(&mut room, "x", AdminMsg::BotLevel { id, level: Some(3) });
        assert!(r.is_err(), "alice is not a bot");
        assert!(parse_line(&room, "level bot-2 9").is_err());
        assert_eq!(
            parse_line(&room, "level all 4").unwrap(),
            Some(AdminMsg::BotLevelAll { level: Some(4) })
        );
        assert_eq!(
            parse_line(&room, "bots 5:5 4:2").unwrap(),
            Some(AdminMsg::BotMix {
                counts: vec![0, 0, 0, 2, 5]
            })
        );
        assert!(parse_line(&room, "bots 6:1").is_err());
        assert!(parse_line(&room, "bots 5:x").is_err());
        assert_eq!(
            parse_line(&room, "order random").unwrap(),
            Some(AdminMsg::BotOrder {
                order: BotOrder::Random
            })
        );
        assert!(parse_line(&room, "order sideways").is_err());
        let (r, _) = apply(
            &mut room,
            "igarin",
            AdminMsg::BotMix {
                counts: vec![0, 0, 0, 2, 5],
            },
        );
        assert!(r.is_ok(), "{r:?}");
        assert!(status(&room.admin_state()).contains("強さ 5 が 5 体"));
        let (r, _) = apply(&mut room, "igarin", AdminMsg::Start { countdown: 0.0 });
        assert!(r.is_ok());
        let st = room.admin_state();
        assert_eq!(st.phase, Phase::Live);
        assert!(status(&st).contains("alice"));
    }

    #[test]
    fn set_takes_the_rules_and_the_settings_of_everyone() {
        let mut room = Room::new(Config {
            seed: 3,
            managed: true,
            ..Default::default()
        });
        let options = Catalog::embedded();
        let mut run = |text: &str| {
            let r = set(&mut room, &options, text);
            (r, room.next_settings(), room.shared().join(" "))
        };
        let (r, rules, shared) = run("time=3 bots=4 respawn=off");
        assert!(r.is_ok(), "{r:?}");
        assert_eq!(
            (rules.time_limit, rules.bots, rules.respawn),
            (3.0, 4, false)
        );
        assert_eq!(shared, "");
        // Settings alone: the rules are not touched (or announced).
        let (r, rules, shared) = run("theme=95 nocompass");
        assert_eq!(r.unwrap(), "全員の設定: theme=95 nocompass");
        assert_eq!(rules.time_limit, 3.0);
        assert_eq!(shared, "theme=95 nocompass");
        // Both.
        let (r, rules, shared) = run("theme=gta6 time=5 fov=90");
        let said = r.unwrap();
        assert!(
            said.contains("5 分") && said.contains("theme=gta6"),
            "{said}"
        );
        assert_eq!(rules.time_limit, 5.0);
        assert_eq!(shared, "theme=gta6 fov=90 nocompass");
        // One wrong word: nothing of the line.
        for bad in [
            "time=7 theme=98",
            "theme=xp time=abc",
            "time=0 theme=xp",
            "time",
            // Outside the limits: refused, not cut to them.
            "time=121",
            "time=NaN",
            "frags=0",
            "frags=1000",
            "bots=501",
            "bots=-1",
            "skill=0",
            "skill=6",
        ] {
            let (r, rules, shared) = run(bad);
            assert!(r.is_err(), "{bad}: {r:?}");
            assert_eq!(rules.time_limit, 5.0, "{bad}");
            assert_eq!(shared, "theme=gta6 fov=90 nocompass", "{bad}");
        }
        // Nothing to set: what is and what can be.
        let (r, ..) = run("");
        let text = r.unwrap();
        for part in ["5 分", "theme=gta6 fov=90", "worldtheme", "set theme&"] {
            assert!(text.contains(part), "{part}: {text}");
        }
        let (r, _, shared) = run("all&");
        assert!(r.unwrap().contains("それぞれ"));
        assert_eq!(shared, "");
        // (`status` says it when there is something.)
        assert!(!status(&room.admin_state()).contains("全員の設定"));
        room.share(vec!["theme=95".into()]);
        assert!(status(&room.admin_state()).contains("全員の設定: theme=95"));
    }

    #[test]
    fn numbers_outside_the_limits_are_told_them() {
        let room = Room::new(vimfps_core::sim::Config::default());
        let set = |text: &str| parse_settings(room.settings(), text);
        assert_eq!(
            set("skill=9").unwrap_err(),
            "skill=9: 1〜5 で書いてください"
        );
        assert_eq!(
            set("time=100000").unwrap_err(),
            "time=100000: 0.5〜120 で書いてください"
        );
        assert_eq!(
            set("bots=many").unwrap_err(),
            "bots=many: 数で書いてください (0〜500)"
        );
        let s = set("time=0.5 frags=999 bots=500 skill=1").unwrap();
        assert_eq!(
            (s.time_limit, s.frag_limit, s.bots, s.bot_skill),
            (0.5, 999, 500, 1)
        );
    }

    #[test]
    fn status_lists_people_first_and_bots_by_their_number() {
        let mut r = Room::new(vimfps_core::sim::Config {
            bots: 3,
            managed: true,
            ..Default::default()
        });
        r.join("sora", None, vimfps_core::PROTOCOL, false).unwrap();
        // The strongest is bot-1, whichever it was before.
        let id = |r: &Room, name: &str| {
            let players = r.admin_state().players;
            players.iter().find(|p| p.name == name).unwrap().id
        };
        let third = id(&r, "bot-3");
        r.admin_bot_level(third, Some(5)).unwrap();
        assert_eq!(id(&r, "bot-1"), third);
        let text = status(&r.admin_state());
        let at = |name: &str| text.find(name).unwrap_or_else(|| panic!("{name}: {text}"));
        assert!(at("sora") < at("bot-1 "), "{text}");
        assert!(at("bot-1 ") < at("bot-2 ") && at("bot-2 ") < at("bot-3 "));
    }

    #[test]
    fn pads_wide_characters() {
        assert_eq!(pad("ab", 4), "ab  ");
        assert_eq!(pad("あい", 6), "あい  ");
        assert_eq!(pad("あいう", 5), "あい ");
    }
}
