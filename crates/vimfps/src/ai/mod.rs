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
pub mod stdio;
pub mod tools;
pub mod world;

use crate::server::Event;
use field::Field;
use film::{Plan, Reel, Shelf};
use pilot::Pilot;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU8, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};
use vimfps_core::{ClientId, ClientMsg, PROTOCOL, ServerMsg};
use world::{Kind, Stage, World};

/// AI players one host takes.
pub const MAX_AI: usize = 16;
/// How good their hands are unless the host says otherwise (a bot's 1..=5).
pub const DEFAULT_SKILL: u8 = 3;
/// How far off they notice people by themselves unless the host says
/// otherwise (m), and what the host says for: everybody in sight.
pub const DEFAULT_RANGE: u32 = 25;
pub const ALL_IN_SIGHT: u32 = world::SIGHT as u32;
/// Joins allowed in a minute, all callers together.
const JOINS: usize = 20;
/// Calls one player may make in a second.
const CALLS: f32 = 30.0;
/// A picture is work: it counts as so many.
const PICTURE: f32 = 8.0;

/// What goes for AI players on a host. It may change while they play.
pub struct Terms {
    /// How good their hands are (a bot's 1..=5), 0: none are let in.
    pub skill: AtomicU8,
    /// How far off they notice people by themselves (m): these they are told
    /// of, and their bodies fight. Farther off only whom they find in their
    /// pictures, and name.
    pub range: AtomicU32,
}

impl Terms {
    pub fn new(skill: u8, range: u32) -> Terms {
        Terms {
            skill: AtomicU8::new(skill),
            range: AtomicU32::new(range),
        }
    }
}

/// What the host's range means for an AI player, if it is not everybody.
fn range_text(w: &World) -> Option<String> {
    const FIND: &str = "When somebody you have not noticed is in sight, the report says so and brings a picture of all that is around you. Find the red marks in it, read the number of three digits over one, and name them by it, as in fight=#(that number): your body then aims and fires at that one, as far as your guns reach, until they are down or gone";
    let far = w.range;
    Some(if w.sees_all() {
        return None;
    } else if w.spectator {
        "WHERE PEOPLE ARE: on this host AI players have to look for themselves, and so do you. Words tell you how everybody is doing, pictures (view=above, or eyes and around with of=#7) show where they are.".into()
    } else if far <= 0.0 {
        format!(
            "YOUR OWN EYES: on this host you notice nobody by yourself, and your body fights nobody until you name them. {FIND}. Between times it only takes cover, heals and goes where you say. Whoever aims at you does not wait: look often, decide quickly."
        )
    } else {
        format!(
            "HOW FAR YOU NOTICE PEOPLE: on this host, {far:.0} m. Whoever is nearer you are told of, and your body fights them by itself. Whoever is farther off you have to find. {FIND}."
        )
    })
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
    /// Calls it may still make right now.
    tokens: f32,
    at: Instant,
}

/// The AI players of a host.
pub struct Hub {
    events: mpsc::Sender<Event>,
    seats: Mutex<HashMap<String, Seat>>,
    /// The field they play on, worked out once.
    field: Mutex<Option<Arc<Field>>>,
    terms: Arc<Terms>,
    joins: Mutex<Vec<Instant>>,
    /// The pictures taken last, for people to open.
    pub shelf: Arc<Shelf>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl Hub {
    pub fn new(events: mpsc::Sender<Event>, terms: Arc<Terms>) -> Hub {
        Hub {
            events,
            seats: Mutex::new(HashMap::new()),
            field: Mutex::new(None),
            terms,
            joins: Mutex::new(Vec::new()),
            shelf: Arc::default(),
        }
    }

    /// Calls a tool. `password`: one that came with the address.
    pub async fn call(
        self: &Arc<Self>,
        tool: &str,
        args: Value,
        password: Option<String>,
    ) -> Answer {
        if tool == "join" {
            return self.join(&args, password).await;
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
            // (Unless it says otherwise, a report brings one when there is
            // somebody to be found.)
            let finds = self.terms.range.load(Ordering::Relaxed) < ALL_IN_SIGHT
                && matches!(tool, "act" | "look" | "control");
            let cost = if matches!(tool, "picture" | "replay")
                || tools::wants_picture(&args).is_ok_and(|p| p.unwrap_or(finds))
            {
                PICTURE
            } else {
                1.0
            };
            if s.tokens < cost {
                return Answer::err(
                    "too many calls: at most 30 a second, or 3 that may bring a picture (picture=false: none)",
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

    async fn join(self: &Arc<Self>, args: &Value, password: Option<String>) -> Answer {
        let level = self.terms.skill.load(Ordering::Relaxed);
        if level == 0 {
            return Answer::err("this host does not let AI players in (its owner can: ai on)");
        }
        {
            let mut joins = lock(&self.joins);
            joins.retain(|t| t.elapsed() < Duration::from_secs(60));
            if joins.len() >= JOINS {
                return Answer::err("too many joins in the last minute: try again in a while");
            }
            joins.push(Instant::now());
        }
        {
            let mut seats = lock(&self.seats);
            seats.retain(|_, s| !s.asks.is_closed());
            if seats.len() >= MAX_AI {
                return Answer::err(format!("there are {MAX_AI} AI players here already"));
            }
        }
        let name = tools::text(args, "name")
            .filter(|n| !n.is_empty())
            .unwrap_or("AI")
            .to_string();
        // (As it stands in an address, or all of the address.)
        let password = tools::text(args, "password")
            .filter(|p| !p.is_empty())
            .map(|p| p.rsplit_once("#pw=").map_or(p, |(_, pw)| pw).to_string())
            .or(password);
        let spectate = args
            .get("spectate")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let (tx, rx) = mpsc::channel::<Arc<str>>(8192);
        let (reply, answer) = oneshot::channel();
        let ev = Event::Join {
            name: name.clone(),
            password,
            protocol: PROTOCOL,
            spectate,
            ai: true,
            tx,
            reply,
        };
        if self.events.send(ev).await.is_err() {
            return Answer::err("the host is shutting down");
        }
        let id = match answer.await {
            Ok(Ok(id)) => id,
            Ok(Err(why)) => {
                println!("[拒否] AI {name}: {why}");
                return Answer::err(refusal(&why));
            }
            Err(_) => return Answer::err("the host is shutting down"),
        };
        println!("[参加] #{id} {name} (AI)");
        let mut key = crate::admin::new_key();
        key.truncate(12);
        let (asks, inbox) = mpsc::channel(16);
        lock(&self.seats).insert(
            key.clone(),
            Seat {
                asks,
                id,
                tokens: CALLS,
                at: Instant::now(),
            },
        );
        let (ready, first) = oneshot::channel();
        let hub = self.clone();
        tokio::spawn(async move {
            hub.play(id, level, rx, inbox, ready).await;
            let _ = hub.events.send(Event::Leave(id)).await;
            lock(&hub.seats).retain(|_, s| s.id != id);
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
        mut rx: mpsc::Receiver<Arc<str>>,
        mut inbox: mpsc::Receiver<Ask>,
        ready: oneshot::Sender<String>,
    ) {
        // The welcome comes first.
        let welcome = loop {
            let Some(text) = rx.recv().await else { return };
            match serde_json::from_str::<ServerMsg>(&text) {
                Ok(m @ ServerMsg::Welcome { .. }) => break m,
                _ => continue,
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
        };
        desk.pilot.w.range = self.terms.range.load(Ordering::Relaxed) as f32;
        let mut ready = Some(ready);
        let mut tick = tokio::time::interval(Duration::from_millis(16));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last = Instant::now();
        loop {
            tokio::select! {
                msg = rx.recv() => {
                    // (Closed: sent out by the host.)
                    let Some(msg) = msg else { break };
                    if let Ok(m) = serde_json::from_str::<ServerMsg>(&msg) {
                        desk.pilot.recv(m);
                    }
                }
                ask = inbox.recv() => {
                    let Some(ask) = ask else { break };
                    let (say, bye) = desk.ask(ask);
                    if let Some(text) = say
                        && self.events.send(Event::Msg(id, ClientMsg::Chat { text })).await.is_err() {
                            break;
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
                    desk.agree(self.terms.range.load(Ordering::Relaxed) as f32);
                    let mut gone = false;
                    for m in desk.tick(dt) {
                        gone |= self.events.send(Event::Msg(id, m)).await.is_err();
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
        // (Whoever still waits is told by the closed channel.)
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
    /// With an image, or without; None: if there is somebody to be found.
    picture: Option<bool>,
    reply: oneshot::Sender<Answer>,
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
}

/// Pictures one player may be waiting for.
const DRAWING: usize = 3;

impl Desk {
    /// The first report, with the rules.
    fn hello(&mut self) -> String {
        let first = self.pilot.w.stage == Stage::Lobby;
        let rules = report::rules_text(&self.pilot);
        let text = self.report(false, !first).text;
        let range = range_text(&self.pilot.w).map_or(String::new(), |t| format!("{t}\n\n"));
        format!("{rules}\n{range}NOW\n{text}\nCall act next, and keep calling it.")
    }

    /// The host may say otherwise while the match goes on.
    fn agree(&mut self, range: f32) {
        let w = &mut self.pilot.w;
        if range == w.range {
            return;
        }
        w.range = range;
        let text = range_text(w).unwrap_or(
            "You notice everybody in sight by yourself, and your body fights them.".into(),
        );
        w.tell(
            Kind::Phase,
            format!("The host has changed how AI players play. {text}"),
        );
    }

    /// The situation, and what happened since the last report.
    fn report(&mut self, json: bool, full: bool) -> Answer {
        let news: Vec<_> = self.pilot.w.news.drain(..).collect();
        if json {
            let data = self.pilot.json(&news);
            return Answer {
                data: Some(data.clone()),
                ..Answer::ok(data.to_string())
            };
        }
        Answer::ok(self.pilot.text(&news, full).trim_end())
    }

    /// Has a picture drawn, and then answers: with it alone, or with what
    /// there was to say anyway.
    fn draw(
        &self,
        plan: Result<Plan, String>,
        said: Option<Answer>,
        reply: oneshot::Sender<Answer>,
    ) {
        let plan = plan.and_then(|p| {
            if Arc::strong_count(&self.drawing) > DRAWING {
                return Err("your last pictures are still being drawn".into());
            }
            Ok(p)
        });
        let (plan, said) = match (plan, said) {
            (Ok(p), said) => (p, said),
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
            let mut a = shelf.develop(plan).await;
            drop(drawing);
            if let Some(s) = said {
                a.text = format!("{}\n\nTHE PICTURE\n{}", s.text, a.text);
                a.data = s.data;
                a.error = s.error;
            }
            let _ = reply.send(a);
        });
    }

    /// Whether a report goes with a picture: as asked for, or when somebody
    /// is to be found in one.
    fn with_picture(&self, asked: Option<bool>) -> bool {
        asked.unwrap_or_else(|| self.pilot.w.strangers())
    }

    /// What is in front of it now; or all around it, where it has to find
    /// people by itself.
    fn snapshot(&mut self) -> Result<Plan, String> {
        let mut o = film::Order::default();
        if self.pilot.w.strangers() {
            o.view = film::View::Around;
        }
        self.take(&o)
    }

    fn take(&mut self, o: &film::Order) -> Result<Plan, String> {
        self.pilot.number();
        film::picture(o, &self.pilot, &mut self.reel)
    }

    /// Takes a call. What to say to everyone, and whether to leave.
    fn ask(&mut self, ask: Ask) -> (Option<String>, bool) {
        let now = self.pilot.w.now;
        self.asked = now;
        self.idle = false;
        let Ask { tool, args, reply } = ask;
        let json = tools::wants_json(&args);
        let picture = match tools::wants_picture(&args) {
            Ok(p) => p,
            Err(e) => {
                let _ = reply.send(Answer::err(e));
                return (None, false);
            }
        };
        let mut say = None;
        let answer =
            match tool.as_str() {
                "look" if self.with_picture(picture) => {
                    let said = self.report(json, true);
                    let plan = self.snapshot();
                    self.draw(plan, Some(said), reply);
                    return (None, false);
                }
                "look" => Some(self.report(json, true)),
                "picture" => {
                    let plan = tools::parse_picture(&args, &self.pilot).and_then(|o| self.take(&o));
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
                "act" => match self.act(&args) {
                    // (Whom it named wrongly, it finds in a new picture.)
                    Err(e) if self.pilot.w.strangers() && self.with_picture(picture) => {
                        let plan = self.snapshot();
                        self.draw(plan, Some(Answer::err(e)), reply);
                        return (None, false);
                    }
                    Err(e) => Some(Answer::err(e)),
                    Ok((secs, kinds)) => {
                        say = tools::text(&args, "say")
                            .filter(|s| !s.is_empty())
                            .map(String::from);
                        // Given while it did not know of its death, or of a new
                        // match: told at once.
                        let stale =
                            self.pilot.w.news.iter().any(|n| {
                                matches!(n.kind, Kind::Death | Kind::Respawn | Kind::Phase)
                            });
                        if (stale || secs <= 0.0) && self.with_picture(picture) {
                            let said = self.report(json, false);
                            let plan = self.snapshot();
                            self.draw(plan, Some(said), reply);
                            return (say, false);
                        } else if stale || secs <= 0.0 {
                            Some(self.report(json, false))
                        } else {
                            self.start(Waiting {
                                until: now + secs as f64,
                                since: now,
                                kinds,
                                woken: None,
                                steps: false,
                                json,
                                picture,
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
                            picture,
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

    fn act(&mut self, args: &Value) -> Result<(f32, Vec<Kind>), String> {
        let wait = tools::parse_wait(args)?;
        let (orders, notes) = tools::parse_orders(args, &self.pilot)?;
        self.pilot.order(orders);
        for n in notes {
            self.pilot.w.tell(Kind::Item, n);
        }
        Ok(wait)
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
            let a = self.report(old.json, false);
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
            let at = if n.kind == Kind::Enemy && !n.far {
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
            let a = self.report(w.json, false);
            if self.with_picture(w.picture) {
                let plan = self.snapshot();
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
        let (tx, rx) = mpsc::channel(1024);
        let terms = Arc::new(Terms::new(skill, ALL_IN_SIGHT));
        let web = Arc::new(RwLock::new(Arc::new(crate::webclient::Files::embedded())));
        tokio::spawn(crate::server::game_loop(
            cfg,
            rx,
            "test".into(),
            Arc::new(RwLock::new(Arc::from("{}"))),
            web,
            Default::default(),
            terms.clone(),
        ));
        (Arc::new(Hub::new(tx, terms.clone())), terms)
    }

    fn quiet() -> Config {
        Config {
            seed: 21,
            ring: false,
            ..Default::default()
        }
    }

    async fn enter(hub: &Arc<Hub>, args: Value) -> String {
        let a = hub.call("join", args, None).await;
        assert!(!a.error, "{}", a.text);
        key_in(&a.text).expect("a key").to_string()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_ai_plays() {
        let (hub, _) = host(quiet(), 3);
        let key = enter(&hub, json!({"name": "Claude"})).await;
        let call = async |tool: &str, mut args: Value| {
            args["player"] = json!(key);
            hub.call(tool, args, None).await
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
            ("act", json!({"fight": "#99"})),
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
        // One waits at a time.
        let (first, second) = tokio::join!(call("act", json!({"wait": 20, "until": []})), async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            call("act", json!({"wait": 0.2, "until": []})).await
        });
        assert!(!first.error && !second.error);
        let a = call("leave", json!({})).await;
        assert!(a.text.starts_with("you left"), "{}", a.text);
        assert!(call("look", json!({})).await.error);
        assert!(hub.call("look", json!({}), None).await.error, "no key");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_ai_is_shown_pictures() {
        let (hub, _) = host(quiet(), 3);
        let key = enter(&hub, json!({"name": "Claude"})).await;
        let call = async |tool: &str, mut args: Value| {
            args["player"] = json!(key);
            hub.call(tool, args, None).await
        };
        // With a report, now or after a while: the words first.
        for (tool, args) in [
            ("look", json!({"picture": true})),
            ("act", json!({"wait": 0.6, "until": [], "picture": true})),
            (
                "control",
                json!({"steps": [{"turn": 90}], "picture": "true"}),
            ),
        ] {
            let a = call(tool, args).await;
            assert!(!a.error && a.text.contains("YOU 100 health"), "{}", a.text);
            let (_, about) = a.text.split_once("THE PICTURE\n").expect(tool);
            assert!(about.starts_with("From your eyes, looking"), "{about}");
            assert_eq!(a.pictures.len(), 1);
            let (mime, png) = hub.shelf.fetch(&a.links[0].1).await.unwrap();
            assert_eq!((mime, &png[1..4]), ("image/png", &b"PNG"[..]));
            assert_eq!(canvas::base64(&png), a.pictures[0].data);
        }
        // As data, too.
        let a = call("look", json!({"picture": true, "format": "json"})).await;
        assert!(a.data.is_some() && a.pictures.len() == 1);
        // By itself, and the last seconds.
        let a = call("picture", json!({"view": "above", "size": "small"})).await;
        assert!(!a.error && a.pictures.len() == 1, "{}", a.text);
        let a = call("replay", json!({"seconds": 1})).await;
        assert!(a.text.starts_with("The last "), "{}", a.text);
        assert!(a.links[0].1.ends_with(".gif") && a.pictures.len() == 1);
        // Without: only words.
        let a = call("look", json!({})).await;
        assert!(a.pictures.is_empty() && a.links.is_empty());
        for (tool, args) in [
            ("look", json!({"picture": "maybe"})),
            ("picture", json!({"view": "inside"})),
            ("replay", json!({"moment": "kill"})),
        ] {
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
    async fn the_host_says_how_far_off_people_are_noticed() {
        let cfg = Config {
            bots: 12,
            ..quiet()
        };
        let (hub, terms) = host(cfg, 3);
        terms.range.store(0, Ordering::Relaxed);
        let a = hub.call("join", json!({}), None).await;
        assert!(a.text.contains("YOUR OWN EYES"), "{}", a.text);
        let key = key_in(&a.text).unwrap().to_string();
        let call = async |tool: &str, mut args: Value| {
            args["player"] = json!(key);
            hub.call(tool, args, None).await
        };
        // Guessing whom to fight leads nowhere.
        let a = call("act", json!({"fight": "#7777", "wait": 0})).await;
        assert!(
            a.error && a.text.contains("none of your pictures"),
            "{}",
            a.text
        );
        let a = call("act", json!({"fight": "#2222", "wait": 0})).await;
        assert!(a.error && a.text.contains("a moment ago"), "{}", a.text);
        // When there is somebody to be found, there is a picture to find
        // them in, unless it says it wants none.
        let mut found = false;
        for _ in 0..40 {
            let a = call(
                "act",
                json!({"go": "roam", "wait": 1.5, "until": ["enemy"]}),
            )
            .await;
            found = a.text.contains("FARTHER OFF");
            assert_eq!(a.pictures.len(), found as usize, "{}", a.text);
            if found {
                assert!(a.text.contains("360 degrees") && a.text.contains("IN SIGHT nobody"));
                break;
            }
        }
        assert!(found, "nobody in a minute");
        let a = call("act", json!({"wait": 0, "picture": false})).await;
        assert!(a.pictures.is_empty());
        // It may change at any time, and that is news.
        for (range, said) in [(25, "on this host, 25 m"), (250, "You notice everybody")] {
            terms.range.store(range, Ordering::Relaxed);
            let a = call("act", json!({"wait": 0.5, "until": [], "picture": false})).await;
            assert!(a.text.contains("The host has changed how"), "{}", a.text);
            assert!(a.text.contains(said), "{}", a.text);
        }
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
        let a = hub.call("join", json!({}), None).await;
        assert!(a.error && a.text.contains("password"), "{}", a.text);
        // With the address, or as an argument, bare or in the address.
        let a = hub.call("join", json!({}), Some("ひみつ".into())).await;
        assert!(!a.error && a.text.contains("LOBBY"), "{}", a.text);
        let a = hub.call("join", json!({"password": "ひみつ"}), None).await;
        assert!(a.error && a.text.contains("full"), "{}", a.text);
        let all = json!({"password": "http://x/#pw=ひみつ", "spectate": true, "name": "実況"});
        let key = enter(&hub, all).await;
        let a = hub
            .call(
                "control",
                json!({"player": key, "steps": [{"turn": 9}]}),
                None,
            )
            .await;
        assert!(a.error && a.text.contains("no body"), "{}", a.text);
        terms.skill.store(0, Ordering::Relaxed);
        let a = hub.call("join", json!({"password": "ひみつ"}), None).await;
        assert!(
            a.error && a.text.contains("does not let AI players in"),
            "{}",
            a.text
        );
    }
}
