//! AI players: an AI outside (Claude Code, Muse ...) plays by calling tools
//! over MCP (`mcp.rs`), and the host plays its body in between. To the match
//! an AI player is one more connection: it is sent what a browser is sent
//! and sends what a browser sends, no more; everyone is told it is an AI.
//!
//!   mcp.rs     the protocol, over HTTP (the host's /mcp)
//!   stdio.rs   the same over standard input and output (`vimfps mcp`)
//!   tools.rs   the tools and what their arguments mean
//!   report.rs  what an AI is told
//!   pilot.rs   carries out its orders, tick by tick
//!   body.rs    hands (aiming) and feet (the way round)
//!   world.rs   what the player knows
//!   field.rs   the ground, its places and its cover
//!   film.rs    pictures of the moment, and the last seconds again
//!   sight.rs   pointing at something in a picture
//!   scene.rs   the match as shapes, seen from an eye or from above
//!   canvas.rs  points, lines and letters; PNG and GIF

#[cfg(test)]
mod arena;
pub mod body;
pub mod canvas;
pub mod field;
pub mod film;
pub mod mcp;
pub mod pilot;
pub mod report;
pub mod scene;
pub mod sight;
pub mod stdio;
pub mod tools;
pub mod world;

use crate::guard::{Guard, No, Visitor};
use crate::post::Line;
use crate::server::Event;
use field::Field;
use film::{Plan, Reel, Shelf};
use pilot::Pilot;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU8, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{mpsc, oneshot};
use vimfps_core::{ClientId, ClientMsg, PROTOCOL, ServerMsg};
use world::{Kind, Stage, World};

/// Most AI players a host takes. (How many it carries is up to the machine: one
/// with 4 cores about 500, if they get words only.)
pub const MAX_AI: u32 = 1000;
/// How good their hands are unless the host says otherwise (a bot's 1..=5).
pub const DEFAULT_SKILL: u8 = 3;
/// How far off there are hints of who is where unless the host says otherwise
/// (m), and what the host says for: of everybody in sight.
pub const DEFAULT_RANGE: u32 = 10;
pub const ALL_IN_SIGHT: u32 = world::SIGHT as u32;
/// Calls one player may make in a second.
const CALLS: f32 = 30.0;
/// A picture is work: it counts as so many.
const PICTURE: f32 = 8.0;

/// What an AI player is given of the match.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum See {
    /// Pictures and words.
    Both,
    Picture,
    Text,
}

impl See {
    const ALL: [(See, &str); 3] = [
        (See::Both, "both"),
        (See::Picture, "picture"),
        (See::Text, "text"),
    ];

    pub fn parse(s: &str) -> Option<See> {
        See::ALL.into_iter().find(|v| v.1 == s).map(|v| v.0)
    }

    pub fn word(self) -> &'static str {
        See::ALL[self as usize].1
    }

    fn pictures(self) -> bool {
        self != See::Text
    }

    fn words(self) -> bool {
        self != See::Picture
    }

    /// Whether a host that gives this gives `other`.
    fn allows(self, other: See) -> bool {
        self == See::Both || self == other
    }

    /// What such a host says when it is asked for something else.
    fn no(self) -> &'static str {
        match self {
            See::Picture => {
                "This host gives AI players pictures only: no words on who and what is where. Leave see out, or say see=picture; your map is picture with view=above. (Its owner can change that: ai see both.)"
            }
            _ => {
                "This host gives AI players words only: no pictures. Leave see out, or say see=text; look and map tell what there is. (Its owner can change that: ai see both.)"
            }
        }
    }
}

/// What goes for AI players on a host. It may change while they play.
pub struct Terms {
    /// How many are let in.
    pub most: u32,
    /// How good their hands are (a bot's 1..=5), 0: none are let in.
    pub skill: AtomicU8,
    /// How far off there are hints (m): whoever is nearer they are told of, is
    /// marked in their pictures and on their maps, and their bodies fight.
    /// Farther off only whom they find in their pictures, and point at.
    pub range: AtomicU32,
    /// What they may be given: a `See`.
    see: AtomicU8,
}

impl Terms {
    pub fn new(skill: u8, most: u32, range: u32, see: See) -> Terms {
        Terms {
            most,
            skill: AtomicU8::new(skill),
            range: AtomicU32::new(range),
            see: AtomicU8::new(see as u8),
        }
    }

    pub fn see(&self) -> See {
        See::ALL[self.see.load(Ordering::Relaxed) as usize % 3].0
    }

    pub fn set_see(&self, see: See) {
        self.see.store(see as u8, Ordering::Relaxed);
    }
}

/// What the host's terms mean for an AI player that is given `see`.
fn terms_text(w: &World, host: See, see: See) -> String {
    let mut s = match (host, see) {
        (See::Picture, _) => format!("PICTURES ONLY. {}\n", See::Picture.no()),
        (See::Text, _) => format!("WORDS ONLY. {}\n", See::Text.no()),
        (_, See::Text) => {
            "WORDS ONLY, as you asked for (see=text). With pictures (see=both) you could see farther.\n".into()
        }
        _ => String::new(),
    };
    let far = w.range;
    if w.sees_all() {
        return s;
    }
    if w.spectator {
        s += "WHERE PEOPLE ARE: on this host AI players have to look for themselves, and so do you. Words tell you how everybody is doing, pictures (view=above, or of=#7) show where they are.\n";
        return s;
    }
    let near = match (see.words(), see.pictures()) {
        (true, true) => {
            "is named in words and marked in your pictures (a red mark, and #7 over them)"
        }
        (true, false) => "is named to you",
        _ => "is marked in your pictures (a red mark, and #7 over them)",
    };
    s += &if far > 0.0 {
        format!(
            "HINTS REACH {far:.0} m, for every AI player here alike. Whoever is nearer {near}, and your body fights them by itself; shots and steps as near as that you hear. Farther off there are no hints: not of people, not of shots, not from where you are hit. "
        )
    } else {
        "THERE ARE NO HINTS on this host, for any AI player: nobody is told of or marked, you hear no shots or steps, nobody tells you from where you are hit, and your body fights nobody by itself. ".into()
    };
    s += if see.pictures() {
        "People are in your pictures as they stand there: small, upright, each in a bright colour of their own, with nothing over them. Find them, and point at one: fight=@412,230 (points from the left and from the top of your last picture). Your body then aims and fires at that one, as far as your guns reach, until they are down or gone. Pointing at nobody costs a few seconds. The wider a picture, the smaller everybody in it: fov=360 (what you get when you do not say) is to keep an eye on everything, 90 or 60 to find people far off, and toward=@412,230 with fov=20 to make sure of one. Things have no names over them there either: medkits are red boxes, ammo yellow, grenades green; guns lie about as light brown bars; tanks are dark green. Whoever aims at you does not wait: look often, decide quickly.\n"
    } else {
        "When you are hit from there, your body takes cover.\n"
    };
    s
}

/// What a tool call comes to.
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub text: String,
    /// The same as data, when it was asked for.
    pub data: Option<Value>,
    pub pictures: Vec<Picture>,
    /// Files kept on the host for people to open: what they are, and the
    /// names. (Whoever carries the answer knows the address: see mcp.rs.)
    pub links: Vec<(String, String)>,
    pub error: bool,
}

/// An image, in base64 as MCP has it.
#[derive(Clone, PartialEq)]
pub struct Picture {
    pub mime: String,
    pub data: String,
}

impl std::fmt::Debug for Picture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({} characters)", self.mime, self.data.len())
    }
}

impl Answer {
    pub fn ok(text: impl Into<String>) -> Answer {
        Answer {
            text: text.into(),
            data: None,
            pictures: Vec::new(),
            links: Vec::new(),
            error: false,
        }
    }

    pub fn err(text: impl Into<String>) -> Answer {
        Answer {
            error: true,
            ..Answer::ok(text)
        }
    }
}

/// A call of a tool for a player already in the match.
struct Ask {
    tool: String,
    args: Value,
    reply: oneshot::Sender<Answer>,
}

/// An AI player's place in the match.
struct Seat {
    asks: mpsc::Sender<Ask>,
    id: ClientId,
    /// What it wants to be given when it does not say, if it has said so.
    see: Option<See>,
    /// Calls it may still make right now.
    tokens: f32,
    at: Instant,
}

/// Who calls, and what came with the address they called at.
#[derive(Clone)]
pub struct Caller {
    pub who: Visitor,
    pub password: Option<String>,
}

/// The AI players of a host.
pub struct Hub {
    events: mpsc::Sender<Event>,
    seats: Mutex<HashMap<String, Seat>>,
    /// Those on their way in, who have no seat yet. (It changes only while
    /// `seats` is held, or when one of them gives up.)
    coming: AtomicUsize,
    /// How many have a seat.
    playing: AtomicUsize,
    guard: Arc<Guard>,
    /// The field they play on, worked out once.
    field: Mutex<Option<Arc<Field>>>,
    terms: Arc<Terms>,
    /// The pictures taken last, for people to open.
    pub shelf: Arc<Shelf>,
}

/// One of those on their way in; no more of them once this is dropped.
struct Coming(Arc<Hub>);

impl Drop for Coming {
    fn drop(&mut self) {
        self.0.coming.fetch_sub(1, Ordering::Relaxed);
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Hub {
    pub fn new(events: mpsc::Sender<Event>, terms: Arc<Terms>, guard: Arc<Guard>) -> Hub {
        Hub {
            events,
            seats: Mutex::new(HashMap::new()),
            coming: AtomicUsize::new(0),
            playing: AtomicUsize::new(0),
            guard,
            field: Mutex::new(None),
            terms,
            shelf: Arc::default(),
        }
    }

    /// Calls a tool.
    pub async fn call(self: &Arc<Self>, tool: &str, args: Value, caller: &Caller) -> Answer {
        if tool == "join" {
            return self.join(&args, caller).await;
        }
        let Some(key) = tools::text(&args, "player").filter(|k| !k.is_empty()) else {
            return Answer::err(
                "player is missing: call join first, and pass the player key it gives you",
            );
        };
        let asks = {
            let mut seats = lock(&self.seats);
            seats.retain(|_, s| !s.asks.is_closed());
            let Some(s) = seats.get_mut(key) else {
                return Answer::err(
                    "there is no player with this key: it has left the match (without a call for 3 minutes, sent out by the host, or the host was restarted). Call join again",
                );
            };
            let now = Instant::now();
            s.tokens = (s.tokens + now.duration_since(s.at).as_secs_f32() * CALLS).min(CALLS);
            s.at = now;
            let host = self.terms.see();
            let see = tools::wants_see(&args).ok().flatten().or(s.see);
            let looks = host.pictures()
                && see.unwrap_or(host).pictures()
                && matches!(tool, "act" | "look" | "control");
            let cost = if matches!(tool, "picture" | "replay") || looks {
                PICTURE
            } else {
                1.0
            };
            if s.tokens < cost {
                return Answer::err(
                    "too many calls: at most 30 a second, or 3 with a picture (see=text: without)",
                );
            }
            s.tokens -= cost;
            s.asks.clone()
        };
        let (reply, answer) = oneshot::channel();
        let ask = Ask {
            tool: tool.into(),
            args,
            reply,
        };
        if asks.send(ask).await.is_err() {
            return Answer::err("this player has left the match. Call join again");
        }
        answer
            .await
            .unwrap_or_else(|_| Answer::err("this player has left the match. Call join again"))
    }

    async fn join(self: &Arc<Self>, args: &Value, caller: &Caller) -> Answer {
        let who = caller.who;
        let level = self.terms.skill.load(Ordering::Relaxed);
        if level == 0 {
            return Answer::err("this host does not let AI players in (its owner can: ai on)");
        }
        let see = match tools::wants_see(args) {
            Ok(see) => see,
            Err(e) => return Answer::err(e),
        };
        let host = self.terms.see();
        if see.is_some_and(|s| !host.allows(s)) {
            return Answer::err(host.no());
        }
        // (As it stands in an address, or all of the address.)
        let password = tools::text(args, "password")
            .filter(|p| !p.is_empty())
            .map(|p| p.rsplit_once("#pw=").map_or(p, |(_, pw)| pw).to_string())
            .or(caller.password.clone());
        // Whoever does not have it takes no turn away from those who do.
        match self.guard.password(who, password.as_deref()) {
            Ok(()) => {}
            Err(No::Wrong) => {
                self.guard.turned_away(who, "AI: 合言葉が違います");
                return Answer::err(refusal("合言葉"));
            }
            Err(No::Wait(secs)) => {
                self.guard
                    .turned_away(who, "AI: 合言葉の間違いが続いています");
                return Answer::err(format!(
                    "too many wrong passwords from where you are: ask the person who invited you for the 合言葉, and try again in {secs} s"
                ));
            }
        }
        if let Err(secs) = self.guard.ai_may_join(who) {
            return Answer::err(format!(
                "too many joins from where you are in the last minute: try again in {secs} s"
            ));
        }
        let coming = {
            let mut seats = lock(&self.seats);
            seats.retain(|_, s| !s.asks.is_closed());
            let most = self.terms.most;
            if seats.len() + self.coming.load(Ordering::Relaxed) >= most as usize {
                return Answer::err(format!("there are {most} AI players here already"));
            }
            self.coming.fetch_add(1, Ordering::Relaxed);
            Coming(self.clone())
        };
        let name = tools::text(args, "name")
            .filter(|n| !n.is_empty())
            .unwrap_or("AI")
            .to_string();
        let spectate = args
            .get("spectate")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let (tx, rx) = mpsc::channel(8192);
        let (reply, answer) = oneshot::channel();
        let ev = Event::Join {
            name,
            password,
            protocol: PROTOCOL,
            spectate,
            ai: true,
            hz: 0.0,
            tx: Line::Near(tx),
            reply,
        };
        if self.events.send(ev).await.is_err() {
            return Answer::err("the host is shutting down");
        }
        let (id, name) = match answer.await {
            Ok(Ok(is)) => is,
            Ok(Err(why)) => {
                self.guard.turned_away(who, &format!("AI: {why}"));
                return Answer::err(refusal(&why));
            }
            Err(_) => return Answer::err("the host is shutting down"),
        };
        println!("[参加] #{id} {name} (AI, {})", who.ip);
        let mut key = crate::admin::new_key();
        key.truncate(12);
        let (asks, inbox) = mpsc::channel(16);
        let seat = Seat {
            asks,
            id,
            see,
            tokens: CALLS,
            at: Instant::now(),
        };
        {
            let mut seats = lock(&self.seats);
            seats.insert(key.clone(), seat);
            self.playing.store(seats.len(), Ordering::Relaxed);
            drop(coming);
        }
        let (ready, first) = oneshot::channel();
        let hub = self.clone();
        tokio::spawn(async move {
            hub.play(id, level, see, rx, inbox, ready).await;
            let _ = hub.events.send(Event::Leave(id)).await;
            {
                let mut seats = lock(&hub.seats);
                seats.retain(|_, s| s.id != id);
                hub.playing.store(seats.len(), Ordering::Relaxed);
            }
            println!("[退出] #{id} {name} (AI)");
        });
        let Ok(text) = first.await else {
            return Answer::err("the match did not answer: try again");
        };
        Answer::ok(format!(
            "You are in the match as #{id}. Your key for every other call: player=\"{key}\"\n\n{text}"
        ))
    }

    /// An AI player's life: what the host sends it, what it is asked, and a
    /// tick of its body 60 times a second.
    async fn play(
        self: &Arc<Self>,
        id: ClientId,
        level: u8,
        see: Option<See>,
        mut rx: mpsc::Receiver<Arc<ServerMsg>>,
        mut inbox: mpsc::Receiver<Ask>,
        ready: oneshot::Sender<String>,
    ) {
        // The welcome comes first.
        let welcome = loop {
            let Some(msg) = rx.recv().await else { return };
            if let ServerMsg::Welcome { .. } = &*msg {
                break Arc::unwrap_or_clone(msg);
            }
        };
        let Some(world) = World::new(welcome, |map| {
            let mut f = lock(&self.field);
            match f.as_ref() {
                Some(old) if old.map.seed == map.seed && old.map.half == map.half => old.clone(),
                _ => {
                    let new = Arc::new(Field::new(map));
                    *f = Some(new.clone());
                    new
                }
            }
        }) else {
            return;
        };
        let seed = id as u64 ^ (world.field.map.seed << 20);
        let mut desk = Desk {
            pilot: Pilot::new(world, level, seed),
            wait: None,
            asked: 0.0,
            idle: false,
            pinged: 0.0,
            reel: Reel::default(),
            shelf: self.shelf.clone(),
            drawing: Arc::default(),
            own: see,
            host: self.terms.see(),
        };
        desk.pilot.w.range = self.terms.range.load(Ordering::Relaxed) as f32;
        let mut ready = Some(ready);
        let mut tick = tokio::time::interval(Duration::from_millis(16));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last = Instant::now();
        let mut post = Vec::new();
        // What it does, while the match has no time for it. (It goes on
        // listening meanwhile: who does not is sent out.)
        let mut doing: VecDeque<ClientMsg> = VecDeque::new();
        loop {
            tokio::select! {
                room = self.events.reserve(), if !doing.is_empty() => {
                    let Ok(room) = room else { break };
                    if let Some(m) = doing.pop_front() {
                        room.send(Event::Msg(id, m));
                    }
                }
                n = rx.recv_many(&mut post, 256) => {
                    // (Closed: sent out by the host.)
                    if n == 0 {
                        break;
                    }
                    // Of the snapshots that wait only the newest counts, so
                    // that one on a busy machine never falls behind for good.
                    let newest = post.iter().rposition(|m| matches!(**m, ServerMsg::Snap { .. }));
                    for (i, msg) in post.drain(..).enumerate() {
                        if newest.is_none_or(|k| i >= k) || !matches!(*msg, ServerMsg::Snap { .. }) {
                            desk.pilot.recv(&msg);
                        }
                    }
                }
                ask = inbox.recv() => {
                    let Some(ask) = ask else { break };
                    let (say, bye) = desk.ask(ask);
                    if let Some(text) = say {
                        doing.push_back(ClientMsg::Chat { text });
                    }
                    if bye {
                        break;
                    }
                }
                _ = tick.tick() => {
                    let now = Instant::now();
                    let dt = now.duration_since(last).as_secs_f32().min(0.1);
                    last = now;
                    // (0, none let in any more: those who are here stay as
                    // they are.)
                    let l = self.terms.skill.load(Ordering::Relaxed);
                    if l > 0 {
                        desk.pilot.hands = body::hands(l);
                    }
                    let range = self.terms.range.load(Ordering::Relaxed) as f32;
                    desk.agree(range, self.terms.see());
                    desk.reel.among = self.playing.load(Ordering::Relaxed);
                    let mut gone = false;
                    for m in desk.tick(dt) {
                        if !doing.is_empty() {
                            put_off(&mut doing, m);
                            continue;
                        }
                        match self.events.try_send(Event::Msg(id, m)) {
                            Err(TrySendError::Full(Event::Msg(_, m))) => doing.push_back(m),
                            Err(_) => gone = true,
                            Ok(()) => {}
                        }
                    }
                    if desk.pilot.w.now > 0.3
                        && let Some(r) = ready.take() {
                            let _ = r.send(desk.hello());
                        }
                    if gone || desk.pilot.w.now - desk.asked > tools::GONE {
                        break;
                    }
                }
            }
        }
        // (Whoever still waits is told by the closed channel.) A last word is
        // said.
        for m in doing {
            let _ = self.events.send(Event::Msg(id, m)).await;
        }
    }
}

/// One thing more to do once there is time. Of the same keys held, looking
/// another way, only the last counts.
fn put_off(doing: &mut VecDeque<ClientMsg>, m: ClientMsg) {
    let held = |m: &ClientMsg| match m {
        ClientMsg::Input { fire, ads, .. } => Some((*fire, *ads)),
        _ => None,
    };
    match doing.back_mut() {
        Some(last) if held(last).is_some() && held(last) == held(&m) => *last = m,
        _ => doing.push_back(m),
    }
}

/// The player key in the answer of `join`.
pub fn key_in(text: &str) -> Option<&str> {
    text.split_once("player=\"")?.1.split('"').next()
}

/// Why the host turned it away, in English.
fn refusal(why: &str) -> String {
    if why.starts_with("合言葉") {
        "wrong password: ask the person who invited you for the 合言葉 (the part after #pw= in the address), and pass it as password".into()
    } else if why.starts_with("満員") {
        "the match is full; with spectate=true you can still watch".into()
    } else {
        why.to_string()
    }
}

/// Someone waiting for the report of `act` or `control`.
struct Waiting {
    /// When it is over at the latest.
    until: f64,
    since: f64,
    kinds: Vec<Kind>,
    /// Something it waits for happened: when to tell it.
    woken: Option<f64>,
    /// It waits for its steps to be done.
    steps: bool,
    json: bool,
    see: See,
    /// The picture that goes with it.
    order: film::Order,
    reply: oneshot::Sender<Answer>,
}

/// What an AI counted on and cannot have goes first in the report it gets at
/// once. It is no error: with one, not every AI is given the images, and then
/// it points in a picture it has never seen. `shown`: with the spot where it
/// pointed.
fn not_done(said: &mut Answer, why: String, shown: bool) {
    if let Some(data) = &mut said.data {
        data["not_done"] = why.into();
        said.text = data.to_string();
        return;
    }
    let mut first = format!("NOT DONE: {why}.");
    if shown {
        first += &format!(
            " The first image is where you pointed in it, {:.0} times as large: the cross is your point. The second is new, and the one to point in now.",
            film::CLOSER
        );
    }
    said.text = format!("{first}\n{}", said.text);
}

/// Where an AI's calls meet its body.
struct Desk {
    pilot: Pilot,
    wait: Option<Waiting>,
    /// When it last called.
    asked: f64,
    idle: bool,
    pinged: f64,
    /// The last seconds, to be seen again.
    reel: Reel,
    shelf: Arc<Shelf>,
    /// Held by every picture still to be drawn for this player.
    drawing: Arc<()>,
    /// What it wants to be given when it does not say, and what the host gives.
    own: Option<See>,
    host: See,
}

/// Pictures one player may be waiting for.
const DRAWING: usize = 3;

impl Desk {
    /// The first report, with the rules.
    fn hello(&mut self) -> String {
        let first = self.pilot.w.stage == Stage::Lobby;
        let rules = report::rules_text(&self.pilot);
        let see = self.see(None);
        let text = self.report(false, !first, see).text;
        let terms = terms_text(&self.pilot.w, self.host, see);
        let gap = if terms.is_empty() { "" } else { "\n" };
        format!("{rules}\n{terms}{gap}NOW\n{text}\nCall act next, and keep calling it.")
    }

    /// What it is given: what it asks for, or else what it said it wanted; and
    /// if the host does not give that, what the host gives.
    fn see(&self, asked: Option<See>) -> See {
        let see = asked.or(self.own).unwrap_or(self.host);
        if self.host.allows(see) {
            see
        } else {
            self.host
        }
    }

    /// The host may say otherwise while the match goes on.
    fn agree(&mut self, range: f32, host: See) {
        if (range, host) == (self.pilot.w.range, self.host) {
            return;
        }
        (self.pilot.w.range, self.host) = (range, host);
        let w = &self.pilot.w;
        let mut text = terms_text(w, host, self.see(None));
        if w.sees_all() {
            text += "There are hints of everybody in sight, and your body fights them by itself.";
        }
        let text = format!(
            "The host has changed how AI players play. {}",
            text.trim_end()
        );
        self.pilot.w.tell(Kind::Phase, text);
    }

    /// The situation, and what happened since the last report.
    fn report(&mut self, json: bool, full: bool, see: See) -> Answer {
        let json = json && see.words();
        let news: Vec<_> = self.pilot.w.news.drain(..).collect();
        if json {
            let data = self.pilot.json(&news);
            return Answer {
                data: Some(data.clone()),
                ..Answer::ok(data.to_string())
            };
        }
        Answer::ok(self.pilot.text(&news, full, see.words()).trim_end())
    }

    /// Has a picture drawn, and then answers: with it alone, or with what
    /// there was to say anyway.
    fn draw(
        &mut self,
        plan: Result<Plan, String>,
        said: Option<Answer>,
        reply: oneshot::Sender<Answer>,
    ) {
        self.draw_both(None, plan, said, reply);
    }

    /// The same, and before it the spot where it pointed at nobody.
    fn draw_both(
        &mut self,
        spot: Option<Plan>,
        plan: Result<Plan, String>,
        said: Option<Answer>,
        reply: oneshot::Sender<Answer>,
    ) {
        let plan = plan.and_then(|p| self.has_hands().map(|_| p));
        let (plan, said) = match (plan, said) {
            (Ok(p), said) => {
                // (From now on this is what it points at.)
                if let Some(s) = p.sight() {
                    self.pilot.sight = Some(s);
                }
                (p, said)
            }
            (Err(e), None) => {
                let _ = reply.send(Answer::err(e));
                return;
            }
            (Err(e), Some(mut a)) => {
                a.text = format!("{}\n(No picture: {e}.)", a.text);
                let _ = reply.send(a);
                return;
            }
        };
        let shelf = self.shelf.clone();
        let drawing = self.drawing.clone();
        tokio::spawn(async move {
            let spot = match spot {
                Some(s) => shelf.develop(s).await,
                None => Answer::ok(""),
            };
            let mut a = shelf.develop(plan).await;
            drop(drawing);
            if let Some(s) = said {
                a.text = format!("{}\n\nTHE PICTURE\n{}", s.text, a.text);
                a.pictures.splice(0..0, spot.pictures);
                a.links.splice(0..0, spot.links);
                a.data = s.data;
                a.error = s.error;
            }
            let _ = reply.send(a);
        });
    }

    /// Whether one more picture can be drawn for it now.
    fn has_hands(&self) -> Result<(), String> {
        if Arc::strong_count(&self.drawing) > DRAWING {
            return Err("your last pictures are still being drawn".into());
        }
        Ok(())
    }

    /// The picture that goes with a report.
    fn snapshot(&mut self, order: &film::Order, see: See) -> Result<Plan, String> {
        self.has_hands()?;
        let mut plan = film::picture(order, &self.pilot, &mut self.reel)?;
        (plan.brief, plan.tells) = (true, see.words());
        Ok(plan)
    }

    /// Whether the host gives what a call asks for; and what the report is
    /// made of, with which picture.
    fn terms(&self, tool: &str, args: &Value) -> Result<(See, film::Order), String> {
        let asked = tools::wants_see(args)?;
        let needs = match tool {
            "map" => Some(See::Text),
            "picture" | "replay" => Some(See::Picture),
            _ if tools::wants_json(args) => Some(See::Text),
            _ => None,
        };
        if [asked, needs]
            .into_iter()
            .flatten()
            .any(|s| !self.host.allows(s))
        {
            return Err(self.host.no().into());
        }
        let order = if matches!(tool, "act" | "look" | "control") {
            tools::parse_view(args, &self.pilot)?
        } else {
            film::Order::default()
        };
        Ok((self.see(asked), order))
    }

    /// Takes a call. What to say to everyone, and whether to leave.
    fn ask(&mut self, ask: Ask) -> (Option<String>, bool) {
        let now = self.pilot.w.now;
        self.asked = now;
        self.idle = false;
        let Ask { tool, args, reply } = ask;
        let json = tools::wants_json(&args);
        let (see, order) = match self.terms(&tool, &args) {
            Ok(t) => t,
            Err(e) => {
                let _ = reply.send(Answer::err(e));
                return (None, false);
            }
        };
        let mut say = None;
        let answer =
            match tool.as_str() {
                "look" if see.pictures() => {
                    let said = self.report(json, true, see);
                    let plan = self.snapshot(&order, see);
                    self.draw(plan, Some(said), reply);
                    return (None, false);
                }
                "look" => Some(self.report(json, true, see)),
                "picture" => {
                    let plan = tools::parse_picture(&args, &self.pilot)
                        .and_then(|o| film::picture(&o, &self.pilot, &mut self.reel))
                        .map(|mut p| {
                            p.tells = self.host.words();
                            p
                        });
                    self.draw(plan, None, reply);
                    return (None, false);
                }
                "replay" => {
                    let plan = tools::parse_replay(&args, &self.pilot)
                        .and_then(|o| film::again(&o, &self.pilot, &self.reel));
                    self.draw(plan, None, reply);
                    return (None, false);
                }
                "map" => Some(match tools::parse_map(&args, &self.pilot) {
                    Ok((at, r)) => Answer::ok(self.pilot.map_text(at, r)),
                    Err(e) => Answer::err(e),
                }),
                "rules" => Some(Answer::ok(report::rules_text(&self.pilot))),
                "say" => {
                    let text = tools::text(&args, "text").unwrap_or("").to_string();
                    Some(if text.is_empty() {
                        Answer::err("text is missing")
                    } else {
                        say = Some(text);
                        Answer::ok("said")
                    })
                }
                "leave" => {
                    let w = &self.pilot.w;
                    let text = format!(
                        "you left the match with {} kills and {} deaths, place {} of {}",
                        w.kills, w.deaths, w.rank.0, w.rank.1
                    );
                    let _ = reply.send(Answer::ok(text));
                    return (None, true);
                }
                "act" => match self.act(&args, see) {
                    Err(e) => Some(Answer::err(e)),
                    Ok((secs, kinds, amiss)) => {
                        say = tools::text(&args, "say")
                            .filter(|s| !s.is_empty())
                            .map(String::from);
                        // Given while it did not know of its death, or of a new
                        // match: told at once.
                        let stale =
                            self.pilot.w.news.iter().any(|n| {
                                matches!(n.kind, Kind::Death | Kind::Respawn | Kind::Phase)
                            });
                        if stale || secs <= 0.0 || amiss.is_some() {
                            let mut said = self.report(json, false, see);
                            // (In the picture it had, before there is a new
                            // one.)
                            let missed = amiss.as_ref().and_then(|a| a.at);
                            let spot = missed.and_then(|at| film::closer(&self.pilot, at));
                            let plan = see.pictures().then(|| self.snapshot(&order, see));
                            if let Some(a) = amiss {
                                let shown = spot.is_some() && matches!(plan, Some(Ok(_)));
                                not_done(&mut said, a.why, shown);
                            }
                            if let Some(plan) = plan {
                                self.draw_both(spot, plan, Some(said), reply);
                                return (say, false);
                            }
                            Some(said)
                        } else {
                            self.start(Waiting {
                                until: now + secs as f64,
                                since: now,
                                kinds,
                                woken: None,
                                steps: false,
                                json,
                                see,
                                order,
                                reply,
                            });
                            return (say, false);
                        }
                    }
                },
                "control" => match self.control(&args) {
                    Err(e) => Some(Answer::err(e)),
                    Ok(()) => {
                        self.start(Waiting {
                            until: now + tools::MAX_WAIT as f64 + 5.0,
                            since: now,
                            kinds: vec![Kind::Death, Kind::Phase],
                            woken: None,
                            steps: true,
                            json,
                            see,
                            order,
                            reply,
                        });
                        return (None, false);
                    }
                },
                _ => Some(Answer::err(format!("there is no tool {tool}"))),
            };
        if let Some(a) = answer {
            let _ = reply.send(a);
        }
        (say, false)
    }

    /// How long it waits, and for what; and what it cannot do that it counted
    /// on.
    fn act(
        &mut self,
        args: &Value,
        see: See,
    ) -> Result<(f32, Vec<Kind>, Option<tools::Amiss>), String> {
        let (secs, kinds) = tools::parse_wait(args, see.pictures())?;
        let told = tools::parse_orders(args, &self.pilot)?;
        self.pilot.order(told.orders);
        for n in told.notes {
            self.pilot.w.tell(Kind::Item, n);
        }
        Ok((secs, kinds, told.amiss))
    }

    fn control(&mut self, args: &Value) -> Result<(), String> {
        let w = &self.pilot.w;
        if w.stage != Stage::Live || !w.me.alive || w.me.watching {
            return Err(format!(
                "you have no body to move now: {}",
                self.pilot.doing
            ));
        }
        let steps = tools::parse_steps(args, &self.pilot)?;
        self.pilot.run_steps(steps);
        Ok(())
    }

    /// One waits at a time: whoever waited before has its report now.
    fn start(&mut self, w: Waiting) {
        if let Some(old) = self.wait.take() {
            let a = self.report(old.json, false, old.see);
            let _ = old.reply.send(a);
        }
        self.wait = Some(w);
    }

    fn tick(&mut self, dt: f32) -> Vec<ClientMsg> {
        let mut out = self.pilot.tick(dt);
        self.reel.roll(&self.pilot);
        let now = self.pilot.w.now;
        // Nobody has called for a while: it stays out of trouble.
        if !self.idle && self.wait.is_none() && now - self.asked > tools::IDLE {
            self.idle = true;
            let mut o = self.pilot.orders.clone();
            o.go = pilot::Go::Cover;
            o.fight = pilot::Fight::Return;
            self.pilot.order(o);
            self.pilot.w.tell(
                Kind::Stuck,
                "no call from you for a minute: you went to cover, and only shoot back (go, fight)",
            );
        }
        if now - self.pinged > 1.0 {
            self.pinged = now;
            out.push(ClientMsg::Ping {
                id: 0,
                rtt: Some(0.0),
            });
        }
        let Some(w) = &mut self.wait else { return out };
        if w.reply.is_closed() {
            // Nobody waits any more.
            self.wait = None;
            return out;
        }
        // Someone in sight is a fight begun: worth telling once it is over
        // (a second or two), with how it went.
        let news = &self.pilot.w.news;
        for n in news
            .iter()
            .filter(|n| n.at >= w.since && w.kinds.contains(&n.kind))
        {
            let at = if n.kind == Kind::Enemy {
                n.at + 3.0
            } else {
                n.at + 0.3
            };
            w.woken = Some(w.woken.map_or(at, |t| t.min(at)));
        }
        let over = w.woken.is_some()
            && news
                .iter()
                .any(|n| n.at >= w.since && n.kind == Kind::Clear);
        let done = now >= w.until
            || over
            || w.woken.is_some_and(|t| now >= t)
            || (w.steps && self.pilot.steps.is_empty());
        if done && let Some(w) = self.wait.take() {
            // (The host may have changed its mind meanwhile.)
            let see = if self.host.allows(w.see) {
                w.see
            } else {
                self.host
            };
            let a = self.report(w.json, false, see);
            if see.pictures() {
                let plan = self.snapshot(&w.order, see);
                self.draw(plan, Some(a), w.reply);
            } else {
                let _ = w.reply.send(a);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::RwLock;
    use vimfps_core::Config;

    /// A host's match, with nothing but the ways in for AI players.
    fn host(cfg: Config, skill: u8) -> (Arc<Hub>, Arc<Terms>) {
        host_for(16, cfg, skill)
    }

    fn host_for(most: u32, cfg: Config, skill: u8) -> (Arc<Hub>, Arc<Terms>) {
        let (tx, rx) = mpsc::channel(1024);
        let terms = Arc::new(Terms::new(skill, most, ALL_IN_SIGHT, See::Both));
        let web = Arc::new(RwLock::new(Arc::new(crate::webclient::Files::embedded())));
        let guard = Arc::new(Guard::new(cfg.password.clone()));
        tokio::spawn(crate::server::game_loop(
            cfg,
            rx,
            "test".into(),
            Arc::new(RwLock::new(Arc::from("{}"))),
            crate::server::Around {
                web,
                ai: terms.clone(),
                join: Default::default(),
                replay: crate::replay::Switch::new(None),
            },
        ));
        (Arc::new(Hub::new(tx, terms.clone(), guard)), terms)
    }

    fn quiet() -> Config {
        Config {
            seed: 21,
            ring: false,
            ..Default::default()
        }
    }

    /// Somebody who calls from there.
    fn from(ip: &str, password: Option<&str>) -> Caller {
        Caller {
            who: Visitor::new(ip.parse().unwrap(), &Default::default(), false),
            password: password.map(String::from),
        }
    }

    fn here() -> Caller {
        from("192.168.0.7", None)
    }

    async fn enter(hub: &Arc<Hub>, args: Value) -> String {
        let a = hub.call("join", args, &here()).await;
        assert!(!a.error, "{}", a.text);
        key_in(&a.text).expect("a key").to_string()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_ai_plays() {
        let (hub, _) = host(quiet(), 3);
        let key = enter(&hub, json!({"name": "Claude", "see": "text"})).await;
        let call = async |tool: &str, mut args: Value| {
            args["player"] = json!(key);
            hub.call(tool, args, &here()).await
        };
        let a = call("look", json!({})).await;
        assert!(
            a.text.contains("YOU 100 health") && a.text.contains("AROUND"),
            "{}",
            a.text
        );
        // As data.
        let a = call("look", json!({"format": "json"})).await;
        let d = a.data.expect("data");
        assert_eq!(d["stage"], "live");
        assert_eq!(d["you"]["name"], "Claude");
        let (x, y) = (
            d["you"]["pos"]["x"].as_f64().unwrap(),
            d["you"]["pos"]["y"].as_f64().unwrap(),
        );
        // Somewhere near, by order: it says when it is there.
        let to = format!("{},{}", (x - 4.0).round(), (y - 3.0).round());
        let a = call("act", json!({"go": to, "wait": 8})).await;
        assert!(
            a.text.contains("you are at") && a.text.contains("go=stay"),
            "{}",
            a.text
        );
        // Exactly as told: a turn, two rounds, a grenade.
        let a = call("control", json!({"steps": [{"look": "E"}, {"ads": true, "fire": 2}, {"look": "W", "do": "throw"}]})).await;
        assert!(
            a.text.contains("AR 28/75") && a.text.contains("0 grenades"),
            "{}",
            a.text
        );
        assert!(a.text.contains("looking W"), "{}", a.text);
        let a = call("map", json!({"radius": 30})).await;
        assert!(
            a.text.contains('@') && a.text.contains("Heights"),
            "{}",
            a.text
        );
        assert!(call("rules", json!({})).await.text.contains("GUNS"));
        assert_eq!(call("say", json!({"text": "hello"})).await.text, "said");
        // What makes no sense is explained; what cannot be done is noted.
        for (tool, args) in [
            ("act", json!({"go": "the moon"})),
            ("act", json!({"until": ["never"]})),
            ("act", json!({"wait": "soon"})),
            ("act", json!({"fight": "the bots"})),
            (
                "control",
                json!({"steps": [{"move": "forward", "ads": true}]}),
            ),
            ("control", json!({"steps": [{"jump": true}]})),
            ("say", json!({})),
            ("map", json!({"around": "nowhere"})),
        ] {
            let a = call(tool, args.clone()).await;
            assert!(a.error && !a.text.is_empty(), "{tool} {args}: {}", a.text);
        }
        let a = call("act", json!({"weapon": "sr", "go": "T9", "wait": 0})).await;
        assert!(
            !a.error && a.text.contains("do not carry a SR") && a.text.contains("no tank T9"),
            "{}",
            a.text
        );
        let a = call("act", json!({"fight": "#99", "wait": 20})).await;
        assert!(!a.error && a.text.starts_with("NOT DONE: there is no player #99"));
        // One waits at a time.
        let (first, second) = tokio::join!(call("act", json!({"wait": 20, "until": []})), async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            call("act", json!({"wait": 0.2, "until": []})).await
        });
        assert!(!first.error && !second.error);
        let a = call("leave", json!({})).await;
        assert!(a.text.starts_with("you left"), "{}", a.text);
        assert!(call("look", json!({})).await.error);
        assert!(hub.call("look", json!({}), &here()).await.error, "no key");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_ai_is_shown_pictures() {
        let (hub, _) = host(quiet(), 3);
        let key = enter(&hub, json!({"name": "Claude"})).await;
        let call = async |tool: &str, mut args: Value| {
            args["player"] = json!(key);
            hub.call(tool, args, &here()).await
        };
        // With a report, now or after a while: the words first.
        for (tool, args, how) in [
            ("look", json!({}), "All the way round from your eyes"),
            (
                "act",
                json!({"wait": 0.6, "until": [], "fov": 90}),
                "From your eyes, looking",
            ),
            (
                "control",
                json!({"steps": [{"turn": 90}], "see": "both", "toward": "NE", "fov": 150}),
                "From your eyes, looking NE",
            ),
        ] {
            let a = call(tool, args).await;
            assert!(!a.error && a.text.contains("IN SIGHT"), "{}", a.text);
            let (_, about) = a.text.split_once("THE PICTURE\n").expect(tool);
            assert!(about.starts_with(how), "{about}");
            assert_eq!(a.pictures.len(), 1);
            let (mime, png) = hub.shelf.fetch(&a.links[0].1).await.unwrap();
            assert_eq!((mime, &png[1..4]), ("image/png", &b"PNG"[..]));
            assert_eq!(canvas::base64(&png), a.pictures[0].data);
        }
        // A picture and nothing on who is where; or words alone; or data.
        tokio::time::sleep(Duration::from_millis(700)).await;
        let a = call("look", json!({"see": "picture"})).await;
        assert!(a.pictures.len() == 1 && a.text.contains("YOU 100 health"));
        assert!(!a.text.contains("IN SIGHT") && !a.text.contains("AROUND"));
        let a = call("look", json!({"see": "text"})).await;
        assert!(a.pictures.is_empty() && a.links.is_empty() && a.text.contains("AROUND"));
        let a = call("look", json!({"format": "json"})).await;
        assert!(a.data.is_some() && a.pictures.len() == 1);
        // What it sees in a picture it can point at: to go there, to look
        // closer.
        let a = call("act", json!({"go": "@50%,85%", "wait": 0, "see": "text"})).await;
        assert!(!a.error && a.text.contains("go="), "{}", a.text);
        tokio::time::sleep(Duration::from_millis(700)).await;
        let a = call("picture", json!({"toward": "@50%,40%"})).await;
        assert!(a.text.contains(", 20 degrees wide"), "{}", a.text);
        let a = call("act", json!({"fight": "@4000,1", "wait": 0, "see": "text"})).await;
        assert!(
            a.text.contains("outside your last picture") && a.pictures.is_empty(),
            "{}",
            a.text
        );
        // Where it pointed at nobody it is shown nearer, and people can look
        // that up; and then how things are now. In words alone there is none.
        tokio::time::sleep(Duration::from_millis(700)).await;
        let a = call("act", json!({"fight": "@700,60", "wait": 0})).await;
        let (said, about) = a.text.split_once("\n\nTHE PICTURE\n").unwrap();
        // (No error: with one, some AIs are not given the images.)
        assert!(!a.error && said.starts_with("NOT DONE: there is nobody at @700,60"));
        assert!(said.contains("first image is where you pointed") && said.contains("ORDERS"));
        assert!(about.starts_with("All the way round"), "{about}");
        let mut sizes = Vec::new();
        for (k, (label, name)) in a.links.iter().enumerate() {
            let png = hub.shelf.fetch(name).await.unwrap().1;
            assert_eq!(canvas::base64(&png), a.pictures[k].data, "{label}");
            sizes.push([16, 20].map(|i| u32::from_be_bytes(png[i..i + 4].try_into().unwrap())));
        }
        assert_eq!(sizes, [[640, 480], [1536, 720]]);
        tokio::time::sleep(Duration::from_millis(700)).await;
        let a = call("act", json!({"fight": "@4000,1", "go": "cover", "wait": 9})).await;
        assert!(a.pictures.len() == 1 && !a.text.contains("first image"));
        assert!(!a.error && a.text.contains("outside your last picture"));
        // (Told at once; what else it said counts.)
        assert!(a.text.contains("go=cover fight=free"), "{}", a.text);
        tokio::time::sleep(Duration::from_millis(700)).await;
        let a = call("act", json!({"fight": "@700,60", "format": "json"})).await;
        let why = a.data.unwrap()["not_done"].as_str().unwrap().to_string();
        assert!(why.starts_with("you have pointed at nobody") || why.starts_with("there is"));
        // By itself, and the last seconds.
        let a = call("picture", json!({"view": "above", "size": "small"})).await;
        assert!(!a.error && a.pictures.len() == 1, "{}", a.text);
        tokio::time::sleep(Duration::from_millis(500)).await;
        let a = call("replay", json!({"seconds": 1})).await;
        assert!(a.text.starts_with("The last "), "{}", a.text);
        assert!(a.links[0].1.ends_with(".gif") && a.pictures.len() == 1);
        for (tool, args) in [
            ("look", json!({"see": "maybe"})),
            ("picture", json!({"view": "around"})),
            ("replay", json!({"moment": "kill"})),
        ] {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let a = call(tool, args.clone()).await;
            assert!(
                a.error && a.pictures.is_empty(),
                "{tool} {args}: {}",
                a.text
            );
        }
        // Not without end: so many a second, and so many at a time.
        tokio::time::sleep(Duration::from_millis(1100)).await;
        let many = (0..8).map(|_| call("picture", json!({"size": "small"})));
        let done = futures_all(many).await;
        let said =
            |a: &Answer| a.error && (a.text.contains("too many") || a.text.contains("still"));
        assert!(done.iter().any(said), "nobody was turned away");
        assert!(done.iter().any(|a| !a.error));
        assert!(done.iter().all(|a| !a.error || said(a)));
    }

    /// All of them at once.
    async fn futures_all<F: Future<Output = Answer>>(list: impl Iterator<Item = F>) -> Vec<Answer> {
        let mut list: Vec<_> = list.map(Box::pin).collect();
        let mut out: Vec<Option<Answer>> = list.iter().map(|_| None).collect();
        std::future::poll_fn(|cx| {
            for (f, o) in list.iter_mut().zip(&mut out) {
                if o.is_none()
                    && let std::task::Poll::Ready(a) = f.as_mut().poll(cx)
                {
                    *o = Some(a);
                }
            }
            if out.iter().all(Option::is_some) {
                std::task::Poll::Ready(())
            } else {
                std::task::Poll::Pending
            }
        })
        .await;
        out.into_iter().flatten().collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_host_says_what_ai_players_get() {
        let (hub, terms) = host(quiet(), 3);
        terms.range.store(15, Ordering::Relaxed);
        terms.set_see(See::Picture);
        // Who cannot look at pictures cannot play here, and is told so.
        let a = hub.call("join", json!({"see": "text"}), &here()).await;
        assert!(a.error && a.text.contains("pictures only"), "{}", a.text);
        let a = hub.call("join", json!({}), &here()).await;
        for part in ["PICTURES ONLY", "HINTS REACH 15 m", "fight=@412,230"] {
            assert!(a.text.contains(part), "{}", a.text);
        }
        let key = key_in(&a.text).unwrap().to_string();
        let call = async |tool: &str, mut args: Value| {
            args["player"] = json!(key);
            hub.call(tool, args, &here()).await
        };
        let a = call("look", json!({})).await;
        assert!(a.pictures.len() == 1 && !a.text.contains("IN SIGHT"));
        assert!(a.text.contains("HINTS reach 15 m"), "{}", a.text);
        // (Only so many calls a second, however soon a picture is there.)
        let rest = || tokio::time::sleep(Duration::from_secs(1));
        rest().await;
        // Asked for words it says that there are none, and why.
        for (tool, args) in [
            ("act", json!({"see": "text"})),
            ("look", json!({"see": "both"})),
            ("look", json!({"format": "json"})),
            ("map", json!({})),
        ] {
            let a = call(tool, args.clone()).await;
            assert!(a.error && a.text.contains("pictures only"), "{tool} {args}");
        }
        assert!(!call("rules", json!({})).await.error);
        rest().await;
        // It may change at any time, and that is news.
        terms.set_see(See::Text);
        terms.range.store(0, Ordering::Relaxed);
        let a = call("act", json!({"wait": 0.5, "until": []})).await;
        assert!(a.pictures.is_empty(), "{}", a.text);
        for part in [
            "The host has changed how",
            "WORDS ONLY",
            "THERE ARE NO HINTS",
        ] {
            assert!(a.text.contains(part), "{}", a.text);
        }
        for (tool, args) in [("picture", json!({})), ("act", json!({"see": "both"}))] {
            let a = call(tool, args.clone()).await;
            assert!(a.error && a.text.contains("words only"), "{tool} {args}");
        }
        assert!(!call("map", json!({})).await.error);
        terms.set_see(See::Both);
        terms.range.store(250, Ordering::Relaxed);
        let a = call("act", json!({"wait": 0.5, "until": []})).await;
        assert!(a.text.contains("hints of everybody"), "{}", a.text);
        let a = call("look", json!({})).await;
        assert!(a.pictures.len() == 1 && a.text.contains("IN SIGHT"));
    }

    #[test]
    fn what_is_put_off_is_done_in_order() {
        let keys = |yaw: f32, fire: bool| ClientMsg::Input {
            mx: 0,
            mz: 1,
            sneak: false,
            yaw,
            pitch: 0.0,
            ads: false,
            zoom: 0,
            fire,
            instant: true,
        };
        let chat = || ClientMsg::Chat { text: "gg".into() };
        let mut doing = VecDeque::new();
        for m in [
            keys(1.0, false),
            keys(2.0, false),
            keys(3.0, true),
            keys(4.0, false),
            chat(),
            keys(5.0, false),
            keys(6.0, false),
        ] {
            put_off(&mut doing, m);
        }
        let want = [
            keys(2.0, false),
            keys(3.0, true),
            keys(4.0, false),
            chat(),
            keys(6.0, false),
        ];
        assert_eq!(format!("{doing:?}"), format!("{want:?}"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn who_gets_in() {
        let (hub, terms) = host(
            Config {
                password: Some("ひみつ".into()),
                max_players: 1,
                managed: true,
                ..quiet()
            },
            3,
        );
        let a = hub.call("join", json!({}), &here()).await;
        assert!(a.error && a.text.contains("password"), "{}", a.text);
        // With the address, or as an argument, bare or in the address.
        let a = hub
            .call("join", json!({}), &from("192.168.0.7", Some("ひみつ")))
            .await;
        assert!(!a.error && a.text.contains("LOBBY"), "{}", a.text);
        let a = hub
            .call("join", json!({"password": "ひみつ"}), &here())
            .await;
        assert!(a.error && a.text.contains("full"), "{}", a.text);
        let all = json!({"password": "http://x/#pw=ひみつ", "spectate": true, "name": "実況"});
        let key = enter(&hub, all).await;
        let steps = json!({"player": key, "steps": [{"turn": 9}]});
        let a = hub.call("control", steps, &here()).await;
        assert!(a.error && a.text.contains("no body"), "{}", a.text);
        terms.skill.store(0, Ordering::Relaxed);
        let a = hub
            .call("join", json!({"password": "ひみつ"}), &here())
            .await;
        assert!(
            a.error && a.text.contains("does not let AI players in"),
            "{}",
            a.text
        );
    }

    /// Whoever guesses keeps nobody else out.
    #[tokio::test(flavor = "multi_thread")]
    async fn nobody_keeps_the_others_out() {
        let cfg = Config {
            password: Some("ひみつ".into()),
            managed: true,
            ..quiet()
        };
        let (hub, _) = host(cfg, 3);
        let join = async |ip: &str, pw: &str| {
            let args = json!({"password": pw, "spectate": true, "see": "text"});
            hub.call("join", args, &from(ip, None)).await
        };
        for k in 0..30 {
            let a = join("203.0.113.9", "ちがう").await;
            let said = ["wrong password", "too many wrong passwords"][(k > 4) as usize];
            assert!(a.error && a.text.starts_with(said), "{k}: {}", a.text);
        }
        // From there not even the right one helps now; elsewhere it does.
        assert!(join("203.0.113.9", "ひみつ").await.error);
        assert!(!join("203.0.113.10", "ひみつ").await.error);
    }

    /// Many at once are no more than one after the other.
    #[tokio::test(flavor = "multi_thread")]
    async fn so_many_and_no_more() {
        let (hub, _) = host_for(16, quiet(), 3);
        let list = (0..40).map(|i| {
            let (hub, who) = (hub.clone(), from(&format!("203.0.113.{i}"), None));
            async move { hub.call("join", json!({"see": "text"}), &who).await }
        });
        let all = futures_all(list).await;
        let keys: Vec<&str> = all.iter().filter_map(|a| key_in(&a.text)).collect();
        assert_eq!(keys.len(), 16);
        assert!(all.iter().all(|a| !a.error || a.text.contains("already")));
        // One leaves: one can come.
        let go = json!({"player": keys[0]});
        hub.call("leave", go, &here()).await;
        let mut left = 100;
        while hub
            .call("join", json!({"see": "text"}), &here())
            .await
            .error
        {
            left -= 1;
            assert!(left > 0, "the seat is not free");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(hub.coming.load(Ordering::Relaxed), 0);
        assert!(
            hub.call("join", json!({"see": "text"}), &here())
                .await
                .error
        );
    }
}
