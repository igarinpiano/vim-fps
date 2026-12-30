//! `--replay`: every match goes into a file of its own on the host, to be
//! watched again in the browser (dropped on the page). What is in it:
//! `vimfps_core::replay`. The match does not wait for the disk: a thread
//! packs and writes.

use serde_json::json;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::thread::JoinHandle;
use std::time::{SystemTime, UNIX_EPOCH};
use vimfps_core::protocol::Phase;
use vimfps_core::replay::{
    BLOCK_MS, Block, END, EVENTS, FORMAT, HEADER, Lists, MAGIC, Moment, STATES, layout,
};
use vimfps_core::{Room, ServerMsg};

/// Where they go when nobody says: here, where the host was started.
pub const FOLDER: &str = "vimfps-replays";

/// How much of the results is in it (s).
const AFTER: f64 = 6.0;
/// How many moments may wait for the disk: a minute's.
const WAITING: usize = 3600;

/// What everybody is told of it, in the chat: as a match begins (and whoever
/// comes later, as they come), or once it is switched on or off in the middle.
/// (ai/world.rs has the English.)
pub const RECORDED: &str = "この試合はリプレイとして記録されます (名前とチャットも)";
pub const FROM_HERE: &str = "ここからリプレイとして記録されます (名前とチャットも)";
pub const STOPPED: &str = "リプレイの記録を止めました (ここまでの分は残ります)";

/// Whether matches are written down, and where to.
#[derive(Clone)]
pub struct Switch {
    pub on: Arc<AtomicBool>,
    pub dir: Arc<PathBuf>,
}

impl Switch {
    pub fn new(asked: Option<&Path>) -> Switch {
        let dir = asked.unwrap_or(Path::new(FOLDER));
        Switch {
            on: Arc::new(AtomicBool::new(asked.is_some())),
            dir: Arc::new(std::path::absolute(dir).unwrap_or_else(|_| dir.to_path_buf())),
        }
    }

    /// `replay`, `replay on`, `replay off`: what the admin types.
    pub fn command(&self, word: &str) -> Result<String, String> {
        let on = match word {
            "" => self.on.load(Relaxed),
            "on" | "off" => {
                self.on.store(word == "on", Relaxed);
                word == "on"
            }
            _ => return Err("replay on か replay off です".into()),
        };
        let dir = self.dir.display();
        Ok(if on {
            format!("リプレイ: 試合ごとに保存します ({dir})")
        } else {
            "リプレイ: 保存しません (replay on で、試合ごとに保存)".into()
        })
    }
}

/// What goes to the thread: how everything is at `at` (ms), and what was said
/// then.
struct Step {
    at: u32,
    moment: Moment,
    said: Vec<ServerMsg>,
}

/// A match being written down.
struct Match {
    to: SyncSender<Step>,
    writer: JoinHandle<()>,
    /// Since it began (s), and since its results came.
    at: f64,
    over: f64,
}

/// Writes down the matches of a room while it is switched on.
pub struct Recorder {
    switch: Switch,
    server: String,
    now: Option<Match>,
    /// The files being closed.
    closing: Vec<JoinHandle<()>>,
    /// The match that is on has been written down, or cannot be.
    done: bool,
    /// It was off for some of the match that is on.
    late: bool,
    was: Option<Phase>,
}

impl Recorder {
    pub fn new(switch: Switch, server: String) -> Recorder {
        Recorder {
            switch,
            server,
            now: None,
            closing: Vec::new(),
            done: false,
            late: false,
            was: None,
        }
    }

    /// Whether anything is to be written down now.
    pub fn listens(&self) -> bool {
        self.switch.on.load(Relaxed)
    }

    /// Whether the match that is on is being written down.
    pub fn runs(&self) -> bool {
        self.now.is_some()
    }

    /// After each tick: `said` is what everybody was told in it, or those
    /// who watch. Returns what they are to be told of this, if there is news.
    pub fn tick(&mut self, room: &Room, dt: f32, said: Vec<ServerMsg>) -> Option<&'static str> {
        let phase = room.phase();
        if phase == Phase::Live && self.was != Some(Phase::Live) {
            // Another match.
            self.finish();
            self.done = false;
            self.late = false;
        }
        self.was = Some(phase);
        let playing = matches!(phase, Phase::Live | Phase::Results);
        if !playing || self.done || !self.listens() {
            let off = playing && !self.listens();
            self.late |= off;
            let news = (off && self.runs()).then_some(STOPPED);
            self.finish();
            return news;
        }
        let moment = room.moment();
        let mut news = None;
        if self.now.is_none() {
            // (Nobody there yet: nothing to see.)
            if phase != Phase::Live || moment.players.is_empty() {
                return None;
            }
            match self.begin(room) {
                Ok(m) => self.now = Some(m),
                Err(e) => {
                    self.give_up(&e);
                    return None;
                }
            }
            news = Some(if self.late { FROM_HERE } else { RECORDED });
        }
        let m = self.now.as_mut()?;
        let step = f64::from(dt.clamp(0.0, 0.1));
        m.at += step;
        if phase == Phase::Results {
            m.over += step;
        }
        let at = (m.at * 1000.0).round() as u32;
        let over = m.over >= AFTER;
        match m.to.try_send(Step { at, moment, said }) {
            Ok(()) if over => {
                self.done = true;
                self.finish();
            }
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                self.give_up("書き込みが追いつきません");
                news = Some(STOPPED);
            }
            // (It has said why.)
            Err(TrySendError::Disconnected(_)) => {
                self.done = true;
                self.finish();
                news = Some(STOPPED);
            }
        }
        news
    }

    fn give_up(&mut self, why: &str) {
        eprintln!("[リプレイ] {why}。この試合の記録をやめます");
        self.done = true;
        self.finish();
    }

    /// What there is goes into the file, which is closed (the match does not
    /// wait for that).
    fn finish(&mut self) {
        if let Some(m) = self.now.take() {
            drop(m.to);
            self.closing.retain(|w| !w.is_finished());
            self.closing.push(m.writer);
        }
    }

    fn begin(&self, room: &Room) -> Result<Match, String> {
        let dir = self.switch.dir.as_path();
        let no = |e: std::io::Error| format!("{} に書けません: {e}", dir.display());
        if !dir.is_dir() {
            std::fs::create_dir_all(dir).map_err(no)?;
            // (Started inside somebody's project: not a part of it.)
            let _ = std::fs::write(dir.join(".gitignore"), "*\n");
        }
        let started = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        let name = format!("vimfps-{}", stamp(started.as_secs()));
        let (path, file) = new_file(dir, &name).map_err(no)?;
        let header = json!({
            "format": FORMAT,
            "version": vimfps_core::VERSION,
            "server": self.server,
            "started": started.as_millis() as u64,
            "block": BLOCK_MS,
            "layout": layout(),
            "welcome": room.welcome_to_replay(),
        });
        let lists = Lists::new(room.roster(), room.lying());
        let (to, from) = sync_channel(WAITING);
        let writer = std::thread::spawn(move || {
            let mut book = Book {
                file,
                size: 0,
                lists,
            };
            match book.write(&header, &from) {
                Ok(ms) => println!(
                    "[リプレイ] 保存しました: {} ({}、{:.1} MB)",
                    path.display(),
                    lasting(ms),
                    book.size as f64 / 1e6
                ),
                Err(e) => eprintln!(
                    "[リプレイ] {} に書けません: {e}。この試合の記録をやめます",
                    path.display()
                ),
            }
        });
        Ok(Match {
            to,
            writer,
            at: 0.0,
            over: 0.0,
        })
    }
}

impl Drop for Recorder {
    /// The host ends: the files are closed first.
    fn drop(&mut self) {
        self.finish();
        for w in self.closing.drain(..) {
            let _ = w.join();
        }
    }
}

struct Book {
    file: std::fs::File,
    size: u64,
    lists: Lists,
}

impl Book {
    /// Until nothing more comes. Returns how long the match was (ms).
    fn write(&mut self, header: &serde_json::Value, from: &Receiver<Step>) -> std::io::Result<u32> {
        self.file.write_all(MAGIC)?;
        self.size = MAGIC.len() as u64;
        self.part(HEADER, header.to_string().as_bytes())?;
        let mut block = Block::new(0, &self.lists);
        let mut last = 0;
        while let Ok(Step { at, moment, said }) = from.recv() {
            if block.full(at) {
                self.block(&block)?;
                block = Block::new(at, &self.lists);
            }
            for m in said {
                block.tell(at, m, &mut self.lists);
            }
            block.see(at, &moment);
            last = at;
        }
        if !block.is_empty() {
            self.block(&block)?;
        }
        self.part(END, json!({"length": last}).to_string().as_bytes())?;
        Ok(last)
    }

    fn block(&mut self, b: &Block) -> std::io::Result<()> {
        let p = b.pack();
        self.part(EVENTS, &p.events)?;
        self.part(STATES, &p.states)
    }

    /// One part, at once: whatever happens later, it can be read.
    fn part(&mut self, what: u8, content: &[u8]) -> std::io::Result<()> {
        let mut z =
            flate2::write::GzEncoder::new(vec![what, 0, 0, 0, 0], flate2::Compression::new(7));
        z.write_all(content)?;
        let mut out = z.finish()?;
        let len = (out.len() - 5) as u32;
        out[1..5].copy_from_slice(&len.to_le_bytes());
        self.size += out.len() as u64;
        self.file.write_all(&out)
    }
}

/// A file that was not there before.
fn new_file(dir: &Path, name: &str) -> std::io::Result<(PathBuf, std::fs::File)> {
    let mut n = 1;
    loop {
        let more = if n == 1 {
            String::new()
        } else {
            format!("-{n}")
        };
        let path = dir.join(format!("{name}{more}.vfreplay"));
        match std::fs::File::create_new(&path) {
            Ok(f) => return Ok((path, f)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && n < 1000 => n += 1,
            Err(e) => return Err(e),
        }
    }
}

/// "9 分 58 秒"
fn lasting(ms: u32) -> String {
    let s = ms / 1000;
    match s / 60 {
        0 => format!("{s} 秒"),
        m => format!("{m} 分 {} 秒", s % 60),
    }
}

/// Seconds since 1970 as "20261230-154210Z" (UTC: what a name says must not
/// depend on where the host stands).
fn stamp(secs: u64) -> String {
    let (days, s) = ((secs / 86_400) as i64, secs % 86_400);
    // (Days to a date, by Howard Hinnant's civil_from_days.)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}Z",
        s / 3600,
        s % 3600 / 60,
        s % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use vimfps_core::{Config, Target};

    struct Dir(PathBuf);

    impl Dir {
        fn new(name: &str) -> Dir {
            let d = std::env::temp_dir().join(format!("vimfps-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            Dir(d)
        }

        /// The replays in it, in order.
        fn files(&self) -> Vec<PathBuf> {
            let all = std::fs::read_dir(&self.0).into_iter().flatten().flatten();
            let mut v: Vec<_> = all.map(|f| f.path()).collect();
            v.retain(|p| p.extension().is_some_and(|e| e == "vfreplay"));
            // (The second one of a second has a longer name.)
            v.sort_by_key(|p| (p.as_os_str().len(), p.clone()));
            v
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// So many seconds of a room, written down as the host does.
    /// Returns what everybody was told of it.
    fn play(room: &mut Room, rec: &mut Recorder, secs: f32) -> Vec<&'static str> {
        let mut told = Vec::new();
        for _ in 0..(secs * 60.0) as u32 {
            room.tick(1.0 / 60.0);
            let said = room.drain().into_iter();
            let said = said.filter(|(to, _)| !matches!(to, Target::One(_)));
            told.extend(rec.tick(room, 1.0 / 60.0, said.map(|(_, m)| m).collect()));
            // (A minute's worth may wait for the disk: here it goes faster.)
            if room.phase() == Phase::Live {
                std::thread::sleep(std::time::Duration::from_micros(200));
            }
        }
        told
    }

    /// The parts of a file: what each is, and its content.
    fn parts(path: &Path) -> Vec<(u8, Vec<u8>)> {
        let all = std::fs::read(path).unwrap();
        let mut rest = all.strip_prefix(MAGIC.as_slice()).unwrap();
        let mut out = Vec::new();
        while !rest.is_empty() {
            let len = u32::from_le_bytes(rest[1..5].try_into().unwrap()) as usize;
            let mut v = Vec::new();
            flate2::read::GzDecoder::new(&rest[5..5 + len])
                .read_to_end(&mut v)
                .unwrap();
            out.push((rest[0], v));
            rest = &rest[5 + len..];
        }
        out
    }

    fn json_of(v: &[u8]) -> serde_json::Value {
        serde_json::from_slice(v).unwrap()
    }

    fn short(bots: u32) -> Config {
        Config {
            seed: 5,
            bots,
            time_limit: 8.0,
            ..Default::default()
        }
    }

    #[test]
    fn a_file_for_each_match() {
        let dir = Dir::new("each");
        let mut room = Room::new(short(4));
        let mut rec = Recorder::new(Switch::new(Some(&dir.0)), "ここ".into());
        // One match, its results, and into the next.
        let told = play(&mut room, &mut rec, 8.0 + 10.0 + 6.0);
        assert_eq!(told, [RECORDED, RECORDED]);
        drop(rec);
        let files = dir.files();
        assert_eq!(files.len(), 2, "{files:?}");
        let one = parts(&files[0]);
        let kinds: Vec<u8> = one.iter().map(|p| p.0).collect();
        // 8 s and 6 s of the results: 5 + 5 + 4.
        let all = [HEADER, EVENTS, STATES, EVENTS, STATES, EVENTS, STATES, END];
        assert_eq!(kinds, all);
        let head = json_of(&one[0].1);
        assert_eq!(head["server"], "ここ");
        assert_eq!(head["version"], vimfps_core::VERSION);
        assert_eq!(head["welcome"]["t"], "welcome");
        assert_eq!(head["welcome"]["spectator"], true);
        let length = json_of(&one[7].1)["length"].as_u64().unwrap();
        assert!((13_900..14_200).contains(&length), "{length}");
        let said = json_of(&one[3].1)["events"].to_string();
        assert!(said.contains("match_end"), "{said}");
        // Not a part of the project it was started in.
        let ignore = std::fs::read_to_string(dir.0.join(".gitignore"));
        assert_eq!(ignore.unwrap(), "*\n");
    }

    #[test]
    fn what_the_host_sets_for_everyone_is_in_it() {
        let dir = Dir::new("shared");
        let mut room = Room::new(Config {
            shared: vec!["theme=95".into(), "fov=70".into()],
            ..short(3)
        });
        let mut rec = Recorder::new(Switch::new(Some(&dir.0)), "x".into());
        play(&mut room, &mut rec, 2.0);
        // Changed while the match is on.
        room.share(vec!["theme=gta6".into()]);
        play(&mut room, &mut rec, 1.0);
        drop(rec);
        let all = parts(&dir.files()[0]);
        let head = json_of(&all[0].1);
        assert_eq!(head["welcome"]["shared"], json!(["theme=95", "fov=70"]));
        let events = json_of(&all[1].1)["events"].clone();
        let mut then = events.as_array().unwrap().iter();
        let set = then.find(|e| e[1]["t"] == "shared").unwrap();
        assert_eq!(set[1]["set"], json!(["theme=gta6"]));
        assert!((1_900..2_200).contains(&set[0].as_u64().unwrap()), "{set}");
    }

    #[test]
    fn only_while_it_is_on_and_somebody_is_there() {
        let dir = Dir::new("on");
        let switch = Switch::new(None);
        assert!(!switch.on.load(Relaxed));
        let switch = Switch {
            dir: Arc::new(dir.0.clone()),
            ..switch
        };
        let mut rec = Recorder::new(switch.clone(), "x".into());
        let mut room = Room::new(Config {
            time_limit: 600.0,
            ..short(4)
        });
        assert!(play(&mut room, &mut rec, 1.0).is_empty());
        assert!(!dir.0.exists());
        // Switched on in the middle: from there, and up to where it is off.
        assert!(switch.command("on").unwrap().contains("保存します"));
        assert_eq!(play(&mut room, &mut rec, 2.0), [FROM_HERE]);
        assert!(rec.runs());
        assert!(switch.command("off").unwrap().contains("保存しません"));
        assert_eq!(play(&mut room, &mut rec, 1.0), [STOPPED]);
        assert!(!rec.runs());
        assert!(switch.command("maybe").is_err());
        drop(rec);
        let files = dir.files();
        assert_eq!(files.len(), 1);
        let end = parts(&files[0]).pop().unwrap();
        let length = json_of(&end.1)["length"].as_u64().unwrap();
        assert!((1_900..2_100).contains(&length), "{length}");
        // An empty field all day long is no replay.
        let empty = Dir::new("empty");
        let mut rec = Recorder::new(Switch::new(Some(&empty.0)), "x".into());
        play(&mut Room::new(short(0)), &mut rec, 3.0);
        drop(rec);
        assert!(!empty.0.exists());
    }

    #[test]
    fn a_folder_that_cannot_be_is_no_trouble() {
        let dir = Dir::new("file");
        std::fs::write(&dir.0, "a file").unwrap();
        let mut room = Room::new(short(2));
        let mut rec = Recorder::new(Switch::new(Some(&dir.0)), "x".into());
        // (And nobody is told that it is.)
        assert!(play(&mut room, &mut rec, 2.0).is_empty());
        assert!(!rec.runs() && rec.done);
        drop(rec);
        let _ = std::fs::remove_file(&dir.0);
    }

    #[test]
    fn names_by_the_time() {
        assert_eq!(stamp(0), "19700101-000000Z");
        assert_eq!(stamp(951_782_399), "20000228-235959Z");
        assert_eq!(stamp(951_782_400), "20000229-000000Z");
        assert_eq!(stamp(1_798_618_930), "20261230-082210Z");
        assert_eq!(lasting(598_900), "9 分 58 秒");
        assert_eq!(lasting(42_000), "42 秒");
    }

    /// Writes the sample that tests/web/replay.test.mjs reads, and what is to
    /// be read in it. A sample stays: files of an older format must go on
    /// being readable. `cargo test -p vimfps sample -- --ignored`
    #[test]
    #[ignore]
    fn sample() {
        let to = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/web/replays");
        let dir = Dir::new("sample");
        let mut room = Room::new(Config {
            seed: 77,
            bots: 6,
            bot_skill: 5,
            time_limit: 12.0,
            ..Default::default()
        });
        let mut rec = Recorder::new(Switch::new(Some(&dir.0)), "見本".into());
        let mut there = Vec::new();
        let r = |v: f32, by: f64| (f64::from(v) * by).round() / by;
        for i in 0..18 * 60 {
            play(&mut room, &mut rec, 1.0 / 60.0);
            if i % 90 != 0 {
                continue;
            }
            let m = room.moment();
            let players = m.players.iter().map(|(p, inv)| {
                json!({
                    "id": p.id, "x": r(p.x, 100.0), "y": r(p.y, 100.0), "z": r(p.z, 100.0),
                    "yaw": r(p.yaw, 1e4), "pitch": r(p.pitch, 1e4), "hp": p.hp,
                    "alive": p.alive, "ads": p.ads, "gun": p.gun, "inv": inv,
                })
            });
            let tanks = m.tanks.iter().map(|t| json!({"id": t.id, "x": r(t.x, 100.0), "aim": r(t.aim, 1e4), "driver": t.driver}));
            there.push(json!({
                "tick": i,
                "left": m.left,
                "ring": m.ring.as_ref().map(|g| r(g.r, 100.0)),
                "players": players.collect::<Vec<_>>(),
                "tanks": tanks.collect::<Vec<_>>(),
                "kills": room.roster().iter().map(|p| p.kills).sum::<u32>(),
                "lying": room.lying().len(),
            }));
        }
        drop(rec);
        std::fs::create_dir_all(&to).unwrap();
        std::fs::copy(&dir.files()[0], to.join("format-1.vfreplay")).unwrap();
        std::fs::write(to.join("format-1.json"), json!(there).to_string()).unwrap();
    }
}
