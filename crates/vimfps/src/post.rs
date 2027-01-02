//! Who in the match is told what, and in which form.

use crate::wire::{Out, Stream, json};
use axum::extract::ws::Utf8Bytes;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use vimfps_core::protocol::{AdminOut, AdminState, MeState};
use vimfps_core::sim::SNAP_RATE;
use vimfps_core::{ClientId, Room, ServerMsg, Target};

/// How somebody in the match is told what happens.
pub enum Line {
    /// At the other end of a connection: as text.
    Far(mpsc::Sender<Out>),
    /// The same, and it can read the short form (wire.rs).
    Short(Short),
    /// An AI player, who is in this very program: as it is. (Hundreds of them
    /// would keep the machine busy with writing and reading alone.)
    Near(mpsc::Sender<Arc<ServerMsg>>),
}

pub struct Short {
    tx: mpsc::Sender<Out>,
    /// Which stream it listens to.
    on: Option<View>,
    /// What it was last told of itself.
    me: Option<MeState>,
}

/// Those who play are told one thing, those who watch another.
#[derive(Clone, Copy, PartialEq, Eq)]
enum View {
    Play,
    Watch,
}

/// One message on its way out: written down once, if at all.
pub struct Letter {
    msg: Arc<ServerMsg>,
    text: Option<Option<Utf8Bytes>>,
}

impl Letter {
    pub fn new(msg: ServerMsg) -> Letter {
        Letter {
            msg: Arc::new(msg),
            text: None,
        }
    }

    fn text(&mut self) -> Option<Utf8Bytes> {
        self.text.get_or_insert_with(|| json(&*self.msg)).clone()
    }
}

impl Line {
    /// Someone at the other end of `tx`, who reads the short form if `wire` is
    /// the one this host writes.
    pub fn far(tx: mpsc::Sender<Out>, wire: u32) -> Line {
        if wire == crate::wire::WIRE {
            let (on, me) = (None, None);
            Line::Short(Short { tx, on, me })
        } else {
            Line::Far(tx)
        }
    }

    /// false: they cannot keep up, or are gone.
    pub fn send(&self, letter: &mut Letter) -> bool {
        match self {
            Line::Far(tx) | Line::Short(Short { tx, .. }) => letter
                .text()
                .is_none_or(|t| tx.try_send(Out::Text(t)).is_ok()),
            Line::Near(tx) => tx.try_send(letter.msg.clone()).is_ok(),
        }
    }
}

pub type Clients = HashMap<ClientId, Line>;

pub struct AdminConn {
    pub name: String,
    pub tx: mpsc::Sender<Out>,
    /// It reads the short form.
    pub short: bool,
    /// ... and listens to the stream.
    on: bool,
}

impl AdminConn {
    pub fn new(name: String, tx: mpsc::Sender<Out>, wire: u32) -> AdminConn {
        AdminConn {
            name,
            tx,
            short: wire == crate::wire::WIRE,
            on: false,
        }
    }
}

pub type Admins = HashMap<u32, AdminConn>;

/// Who could not be told something: players that cannot keep up, and admins
/// who have left.
#[derive(Default)]
pub struct Lost {
    pub clients: Vec<ClientId>,
    pub admins: Vec<u32>,
}

/// What everybody is told alike, on its way.
#[derive(Default)]
pub struct Post {
    play: Stream,
    watch: Stream,
    admin: Stream,
    lost: Lost,
    /// When AI players got their last snapshot.
    near: Option<Instant>,
}

/// (A little under a twentieth of a second.)
const NEAR_EVERY: Duration = Duration::from_millis(45);

/// To an admin. (A full queue only loses the message: not in a stream, where
/// what comes after it could not be read.)
fn to_admin(id: u32, a: &AdminConn, out: Out, lost: &mut Lost) {
    let packed = matches!(out, Out::Packed(_));
    match a.tx.try_send(out) {
        Err(mpsc::error::TrySendError::Full(_)) if !packed => {}
        Err(_) => lost.admins.push(id),
        Ok(()) => {}
    }
}

impl Post {
    fn stream(&mut self, view: View) -> &mut Stream {
        match view {
            View::Play => &mut self.play,
            View::Watch => &mut self.watch,
        }
    }

    /// What was said in this stream goes out, to all who listen to it.
    fn flush(&mut self, view: View, clients: &Clients) {
        let Some(out) = self.stream(view).take() else {
            return;
        };
        for (id, line) in clients {
            if let Line::Short(s) = line
                && s.on == Some(view)
                && s.tx.try_send(out.clone()).is_err()
            {
                self.lost.clients.push(*id);
            }
        }
    }

    fn flush_admins(&mut self, admins: &Admins) {
        let Some(out) = self.admin.take() else {
            return;
        };
        for (id, a) in admins.iter().filter(|(_, a)| a.on) {
            to_admin(*id, a, out.clone(), &mut self.lost);
        }
    }

    /// All that happened in a tick. Everybody is told it in the order in which
    /// it happened, whichever form they are told it in.
    pub fn deliver(
        &mut self,
        room: &Room,
        clients: &mut Clients,
        admins: &mut Admins,
        said: Vec<(Target, ServerMsg)>,
    ) {
        // Whoever comes to a stream starts it over.
        let (mut play, mut watch) = (false, false);
        for (id, line) in clients.iter_mut() {
            let Line::Short(s) = line else { continue };
            let view = if room.watches(*id) {
                View::Watch
            } else {
                View::Play
            };
            match view {
                View::Play => play = true,
                View::Watch => watch = true,
            }
            if s.on != Some(view) {
                (s.on, s.me) = (Some(view), None);
                self.stream(view).restart();
            }
        }
        for a in admins.values_mut().filter(|a| a.short && !a.on) {
            a.on = true;
            self.admin.restart();
        }
        let listens = admins.values().any(|a| a.on);
        // (The eyes of AI players are as quick as ever, however fine the match
        // is: what they see 20 times a second is work enough for hundreds.)
        let is_snap = |(to, m): &(Target, ServerMsg)| {
            matches!((to, m), (Target::One(_), ServerMsg::Snap { .. }))
        };
        let near = room.send_rate() <= SNAP_RATE || {
            let now = Instant::now();
            let due = self.near.is_none_or(|t| now - t >= NEAR_EVERY);
            if due && said.iter().any(is_snap) {
                self.near = Some(now);
            }
            due
        };
        // (Of the snapshots for all those who play, or watch, one is enough.)
        let (mut seen_play, mut seen_watch) = (false, false);
        for (to, msg) in said {
            let mut letter = Letter::new(msg);
            let m = letter.msg.clone();
            match to {
                Target::All | Target::Watchers => {
                    if play && to == Target::All {
                        self.play.tell(&m, || letter.text());
                    }
                    if watch {
                        self.watch.tell(&m, || letter.text());
                    }
                    for (id, line) in clients.iter() {
                        if !matches!(line, Line::Short(_))
                            && (to == Target::All || room.is_watching(*id))
                            && !line.send(&mut letter)
                        {
                            self.lost.clients.push(*id);
                        }
                    }
                    // Admins see all that happens.
                    if listens {
                        self.admin.tell(&m, || letter.text());
                    }
                    for (id, a) in admins.iter().filter(|(_, a)| !a.on) {
                        if let Some(text) = letter.text() {
                            to_admin(*id, a, Out::Text(text), &mut self.lost);
                        }
                    }
                }
                Target::One(id) => {
                    let Some(line) = clients.get_mut(&id) else {
                        continue;
                    };
                    if !near
                        && matches!(line, Line::Near(_))
                        && matches!(*m, ServerMsg::Snap { .. })
                    {
                        continue;
                    }
                    let Line::Short(s) = line else {
                        if !line.send(&mut letter) {
                            self.lost.clients.push(id);
                        }
                        continue;
                    };
                    let view = s.on.unwrap_or(View::Play);
                    if let ServerMsg::Snap { me, watching, .. } = &*m
                        && *watching == (view == View::Watch)
                    {
                        // Its own part, if that has changed, and the rest with
                        // everybody else.
                        if let Some(me) = me
                            && s.me.as_ref() != Some(me)
                        {
                            s.me = Some(me.clone());
                            let text = json(&Me { t: "me", me });
                            if text.is_some_and(|t| s.tx.try_send(Out::Text(t)).is_err()) {
                                self.lost.clients.push(id);
                            }
                        }
                        let seen = match view {
                            View::Play => &mut seen_play,
                            View::Watch => &mut seen_watch,
                        };
                        if !std::mem::replace(seen, true) {
                            self.stream(view).tell(&m, || None);
                        }
                        continue;
                    }
                    // What everybody was told before this comes before it.
                    self.flush(view, clients);
                    if clients.get(&id).is_some_and(|l| !l.send(&mut letter)) {
                        self.lost.clients.push(id);
                    }
                }
            }
        }
        self.flush(View::Play, clients);
        self.flush(View::Watch, clients);
        self.flush_admins(admins);
    }

    /// The whole state, for the admins.
    pub fn state(&mut self, admins: &Admins, state: AdminState) {
        let state = Box::new(state);
        if admins.values().any(|a| !a.on)
            && let Some(text) = json(&AdminOut::AdminState {
                state: state.clone(),
            })
        {
            for (id, a) in admins.iter().filter(|(_, a)| !a.on) {
                to_admin(*id, a, Out::Text(text.clone()), &mut self.lost);
            }
        }
        if admins.values().any(|a| a.on) {
            self.admin.tell_state(state);
            self.flush_admins(admins);
        }
    }

    /// Whom it could not reach since the last time.
    pub fn lost(&mut self) -> Lost {
        std::mem::take(&mut self.lost)
    }
}

/// What one is told of oneself: it goes with the next snapshot.
#[derive(serde::Serialize)]
struct Me<'a> {
    t: &'static str,
    me: &'a MeState,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::WIRE;
    use crate::wire::other_end::Reader;
    use serde_json::Value;
    use vimfps_core::{ClientMsg, Config, PROTOCOL};

    /// The same people and admins twice: once told everything in full, once
    /// in the short form.
    struct Both {
        posts: [Post; 2],
        clients: [Clients; 2],
        admins: [Admins; 2],
        ends: Vec<(String, [End; 2])>,
    }

    struct End {
        rx: mpsc::Receiver<Out>,
        reader: Reader,
        bytes: usize,
    }

    impl End {
        fn new(rx: mpsc::Receiver<Out>) -> End {
            End {
                rx,
                reader: Reader::default(),
                bytes: 0,
            }
        }

        fn read(&mut self) -> Vec<Value> {
            let mut all = Vec::new();
            while let Ok(out) = self.rx.try_recv() {
                self.bytes += match &out {
                    Out::Text(t) => t.len(),
                    Out::Packed(b) => b.len(),
                };
                all.extend(self.reader.read(out));
            }
            all
        }
    }

    impl Both {
        fn new() -> Both {
            let mut b = Both {
                posts: Default::default(),
                clients: Default::default(),
                admins: Default::default(),
                ends: Vec::new(),
            };
            let ends = b.two(|b, k, tx, wire| {
                b.admins[k].insert(1, AdminConn::new("a".into(), tx, wire));
            });
            b.ends.push(("admin".into(), ends));
            b
        }

        fn two(
            &mut self,
            mut add: impl FnMut(&mut Both, usize, mpsc::Sender<Out>, u32),
        ) -> [End; 2] {
            [0, WIRE].map(|wire| {
                let (tx, rx) = mpsc::channel(10_000);
                add(self, (wire != 0) as usize, tx, wire);
                End::new(rx)
            })
        }

        fn join(&mut self, room: &mut Room, name: &str, watch: bool) -> ClientId {
            let id = room.join_as(name, None, PROTOCOL, watch, false).unwrap();
            let ends = self.two(|b, k, tx, wire| {
                b.clients[k].insert(id, Line::far(tx, wire));
            });
            self.ends.push((format!("{name} #{id}"), ends));
            id
        }

        /// Goes on by a tick. Everybody must have been told the same twice.
        fn tick(&mut self, room: &mut Room, state: bool) -> Vec<Value> {
            room.tick(1.0 / 60.0);
            let said = room.drain();
            for k in 0..2 {
                let (clients, admins) = (&mut self.clients[k], &mut self.admins[k]);
                self.posts[k].deliver(room, clients, admins, said.clone());
                if state {
                    self.posts[k].state(admins, room.admin_state());
                }
                let lost = self.posts[k].lost();
                assert!(lost.clients.is_empty() && lost.admins.is_empty());
            }
            let mut all = Vec::new();
            for (name, [long, short]) in &mut self.ends {
                let (long, short) = (long.read(), short.read());
                let kinds = |l: &[Value]| l.iter().map(|m| m["t"].clone()).collect::<Vec<_>>();
                assert_eq!(kinds(&long), kinds(&short), "{name}");
                for (l, s) in long.iter().zip(&short) {
                    assert!(l == s, "{name}:\n{l}\n{s}");
                }
                all.extend(long);
            }
            all
        }

        /// How much longer the long form was (people, admins).
        fn saved(&self) -> (f64, f64) {
            let sum = |k: usize, admin: bool| {
                let of = self.ends.iter().filter(|e| (e.0 == "admin") == admin);
                of.map(|e| e.1[k].bytes).sum::<usize>() as f64
            };
            (sum(0, false) / sum(1, false), sum(0, true) / sum(1, true))
        }
    }

    /// A match with all there is in it: people who come, go, play and watch,
    /// tanks, a ring, rounds that end.
    #[test]
    fn the_short_form_says_the_very_same() {
        let mut room = Room::new(Config {
            seed: 11,
            bots: 40,
            bot_skill: 4,
            respawn: false,
            time_limit: 30.0,
            ..Default::default()
        });
        let mut b = Both::new();
        let mut ids: Vec<ClientId> = (0..6)
            .map(|i| {
                b.join(
                    &mut room,
                    ["ann", "ボブ", "\"c\"", "d", "e", "f"][i],
                    i == 5,
                )
            })
            .collect();
        let mut seen: HashMap<String, usize> = HashMap::new();
        let mut watched = (0, 0);
        for t in 0..60 * 75 {
            match t {
                300 => ids.push(b.join(&mut room, "late", false)),
                420 => room.handle(ids[1], ClientMsg::Watch),
                900 => room.handle(ids[1], ClientMsg::Play),
                1000 => {
                    let id = ids.remove(0);
                    room.leave(id);
                    b.clients.iter_mut().for_each(|c| drop(c.remove(&id)));
                }
                1200 => ids.push(b.join(&mut room, "later", true)),
                1500 => room.handle(
                    ids[2],
                    ClientMsg::Chat {
                        text: "やあ 👋 \\ \"".into(),
                    },
                ),
                _ => {}
            }
            // (They run about, and shoot.)
            if t % 30 == 0 {
                for (i, id) in ids.iter().enumerate() {
                    let turn = (t / 30 + i) as f32 * 0.7;
                    room.handle(
                        *id,
                        ClientMsg::Input {
                            mx: 0,
                            mz: 1,
                            sneak: false,
                            yaw: turn.sin() * 3.0,
                            pitch: 0.0,
                            ads: false,
                            zoom: 0,
                            fire: i % 2 == 0,
                            instant: false,
                        },
                    );
                }
            }
            for m in b.tick(&mut room, t % 3 == 0) {
                if m["t"] == "snap" {
                    match m["watching"] == true {
                        true => watched.0 += 1,
                        false => watched.1 += 1,
                    }
                }
                *seen.entry(m["t"].as_str().unwrap().into()).or_default() += 1;
            }
        }
        for t in [
            "welcome",
            "snap",
            "roster",
            "pickups",
            "shot",
            "hit",
            "kill",
            "chat",
            "match_end",
            "admin_state",
        ] {
            assert!(seen.contains_key(t), "no {t}: {seen:?}");
        }
        assert!(watched.0 > 1000 && watched.1 > 1000, "{watched:?}");
        let (people, admin) = b.saved();
        println!("{people:.1} times shorter, {admin:.1} for the admin");
        assert!(people > 8.0 && admin > 8.0, "{people} {admin}");
    }

    /// Writes down what the tests of the page read (tests/web/wire.test.mjs):
    /// `cargo test --release -p vimfps form_for_the_page -- --ignored`, for a
    /// new WIRE only. The files of the earlier ones stay as they are.
    #[test]
    #[ignore]
    fn form_for_the_page() {
        use std::io::Write;
        let mut room = Room::new(Config {
            seed: 5,
            bots: 24,
            bot_skill: 5,
            ..Default::default()
        });
        for _ in 0..60 * 20 {
            room.tick(1.0 / 60.0);
        }
        room.drain();
        let mut b = Both::new();
        b.join(&mut room, "ann", false);
        b.join(&mut room, "ボブ 👋", true);
        let mut told: Vec<[Vec<String>; 2]> = vec![Default::default(); 3];
        for t in 0..60 * 2 {
            if t == 70 {
                b.join(&mut room, "late", true);
                told.push(Default::default());
            }
            room.tick(1.0 / 60.0);
            let said = room.drain();
            for k in 0..2 {
                let (clients, admins) = (&mut b.clients[k], &mut b.admins[k]);
                b.posts[k].deliver(&room, clients, admins, said.clone());
                if t % 3 == 0 {
                    b.posts[k].state(admins, room.admin_state());
                }
                for (end, told) in b.ends.iter_mut().zip(&mut told) {
                    while let Ok(out) = end.1[k].rx.try_recv() {
                        // (The same in either form, and long: the map.)
                        if matches!(&out, Out::Text(t) if t.contains("\"heights\"")) {
                            continue;
                        }
                        told[k].push(match out {
                            Out::Text(t) => t.to_string(),
                            // (A text never starts like this.)
                            Out::Packed(p) => format!("={}", crate::ai::canvas::base64(&p)),
                        });
                    }
                }
            }
        }
        let all: Vec<Value> = told
            .iter()
            .map(|[long, short]| serde_json::json!({"long": long, "short": short}))
            .collect();
        let to = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/web/wire");
        std::fs::create_dir_all(to).unwrap();
        let file = std::fs::File::create(format!("{to}/form-{WIRE}.json.gz")).unwrap();
        let mut gz = flate2::write::GzEncoder::new(file, flate2::Compression::best());
        gz.write_all(Value::from(all).to_string().as_bytes())
            .unwrap();
        gz.finish().unwrap();
    }

    /// A page that does not say that it can read it gets what it always got.
    #[test]
    fn who_cannot_read_the_short_form_gets_the_long_one() {
        let mut room = Room::new(Config::default());
        let (mut post, mut clients) = (Post::default(), Clients::new());
        let mut ends = Vec::new();
        for wire in [0, WIRE, WIRE + 1] {
            let id = room.join_as("p", None, PROTOCOL, false, false).unwrap();
            let (tx, rx) = mpsc::channel(1000);
            clients.insert(id, Line::far(tx, wire));
            ends.push((rx, wire == WIRE));
        }
        for _ in 0..30 {
            room.tick(1.0 / 60.0);
            let said = room.drain();
            post.deliver(&room, &mut clients, &mut Admins::new(), said);
        }
        for (mut rx, packs) in ends {
            let mut packed = 0;
            while let Ok(out) = rx.try_recv() {
                packed += matches!(out, Out::Packed(_)) as u32;
            }
            assert_eq!(packed > 0, packs);
        }
    }

    /// Whoever cannot keep up, or has gone, is named: the host lets them go.
    #[test]
    fn who_cannot_keep_up_is_let_go() {
        let mut room = Room::new(Config::default());
        let (mut post, mut clients) = (Post::default(), Clients::new());
        let slow = room.join_as("slow", None, PROTOCOL, false, false).unwrap();
        let quick = room.join_as("quick", None, PROTOCOL, false, false).unwrap();
        let (tx, _rx) = mpsc::channel(3);
        clients.insert(slow, Line::far(tx, WIRE));
        let (tx, _rx) = mpsc::channel(1000);
        clients.insert(quick, Line::far(tx, WIRE));
        for _ in 0..60 {
            room.tick(1.0 / 60.0);
            let said = room.drain();
            post.deliver(&room, &mut clients, &mut Admins::new(), said);
        }
        let lost = post.lost();
        assert!(lost.clients.contains(&slow) && !lost.clients.contains(&quick));
        assert!(post.lost().clients.is_empty());
    }
}
