//! What a player knows of the match, kept from the very messages a browser
//! gets. A person at the screen sees whoever stands in a clear line of sight
//! (all round them with `:set fov=360`), hears shots and running steps, has
//! the items, the tanks and the ring on the map, and remembers. That, in
//! numbers, is what is kept here. (The messages also say where someone
//! behind a wall is. The screen does not show it, so it is left out.)

use super::field::{Field, bearing};
use super::scene::Streak;
use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;
use vimfps_core::map::Screen;
use vimfps_core::math::{Aabb, Vec3};
use vimfps_core::protocol::{
    Cause, GrenadeState, PickupState, PlayerState, RingState, RosterEntry, Specs, TankState,
};
use vimfps_core::sim::{
    CROWD, RUN_SPEED, SNEAK_SPEED, TANK_EYE, TANK_HEIGHT, TANK_RADIUS, TANK_SPEED, eye_height,
};
use vimfps_core::weapons::{Gun, Inventory};
use vimfps_core::{ClientId, ServerMsg};

/// How far anyone is made out (m).
pub const SIGHT: f32 = 250.0;
/// More players than this are a great crowd (see `World::place`).
const GREAT: usize = 500;
/// Running steps are heard this far, as on the compass.
pub const STEPS: f32 = 35.0;
/// Shots and blasts are remembered this long (s).
pub const HEARD: f64 = 8.0;
/// Someone who went out of sight comes as news again after this long (s),
/// and only when nearer than this (m): far off, people flicker in and out of
/// sight all the time.
const NEW_AGAIN: f64 = 4.0;
const NEW_NEAR: f32 = 100.0;
/// News kept for the next report.
const NEWS: usize = 80;

/// The rules of the match, as the host tells them.
#[derive(Debug, Clone)]
pub struct Rules {
    pub time_limit: f32,
    pub frag_limit: u32,
    pub respawn: bool,
    pub ring: bool,
    pub bot_skill: u8,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Stage {
    /// Waiting for the host to start the match.
    Lobby,
    /// It starts in so many seconds.
    Countdown(f32),
    Live,
    /// The results, for so many seconds more.
    Results(f32),
}

/// The player itself.
#[derive(Debug, Clone)]
pub struct Me {
    pub alive: bool,
    /// Without a body: a spectator, out of the round, or no match on.
    pub watching: bool,
    /// Where the last snapshot had it.
    at: Vec3,
    pub vel: Vec3,
    pub hp: f32,
    pub inv: Inventory,
    /// 0..1 while reloading / healing, -1 otherwise.
    pub reload: f32,
    pub heal: f32,
    pub protect: bool,
    /// Seconds until it is back on the field.
    pub respawn: f32,
    pub sneak: bool,
    pub tank: Option<u32>,
    /// When it was last hit, and last shot at (a bullet close by).
    pub hurt_at: f64,
    pub shot_at: f64,
    /// Its own last shot, and how many it has fired.
    pub fired_at: f64,
    pub shots: u32,
}

/// Someone else.
#[derive(Debug, Clone)]
pub struct Person {
    pub id: ClientId,
    pub name: String,
    pub bot: bool,
    pub ai: bool,
    pub kills: u32,
    pub deaths: u32,
    pub spectator: bool,
    pub out: bool,
    pub alive: bool,
    at: Vec3,
    pub vel: Vec3,
    pub yaw: f32,
    pub pitch: f32,
    pub sneak: bool,
    pub ads: bool,
    pub running: bool,
    pub gun: Option<Gun>,
    pub tank: Option<u32>,
    /// Told only to those watching.
    pub hp: Option<f32>,
    /// In a clear line of sight now, however far off: a picture shows it.
    pub visible: bool,
    /// In sight now (its head or its body), and near enough to be told of (see
    /// `World::range`) or picked out; and only the head of it.
    pub seen: bool,
    pub head_only: bool,
    /// When it came into sight, and was last in sight.
    pub since: f64,
    pub last_seen: Option<f64>,
    /// Where that was, and how it was moving.
    pub last_at: Vec3,
    pub last_vel: Vec3,
    /// When and where it knew of them last, to go there and look for them. (A
    /// memory of its player's, which outlasts its own death; not theirs: they
    /// come back somewhere else.)
    pub trail: Option<(f64, Vec3)>,
    /// Damage done to it since it last appeared on the field.
    pub dealt: f32,
    /// When it last hit this player, and last fired in sight.
    pub hit_me_at: f64,
    pub fired_at: f64,
    /// (For someone never met.)
    fresh: bool,
    /// That it came into sight has been told.
    told: bool,
    /// What was between them and this player when that was looked at last.
    screen: Option<Screen>,
    /// The last roster they were in.
    listed: u32,
}

impl Person {
    fn new(id: ClientId) -> Person {
        Person {
            id,
            name: format!("#{id}"),
            bot: false,
            ai: false,
            kills: 0,
            deaths: 0,
            spectator: false,
            out: false,
            alive: false,
            at: Vec3::ZERO,
            vel: Vec3::ZERO,
            yaw: 0.0,
            pitch: 0.0,
            sneak: false,
            ads: false,
            running: false,
            gun: None,
            tank: None,
            hp: None,
            visible: false,
            seen: false,
            head_only: false,
            since: 0.0,
            last_seen: None,
            last_at: Vec3::ZERO,
            last_vel: Vec3::ZERO,
            trail: None,
            dealt: 0.0,
            hit_me_at: f64::MIN,
            fired_at: f64::MIN,
            fresh: true,
            told: false,
            screen: None,
            listed: 0,
        }
    }

    /// The health it has left, as far as this player can tell.
    pub fn hp_guess(&self) -> f32 {
        self.hp
            .unwrap_or_else(|| (100.0 - self.dealt).clamp(1.0, 100.0))
    }

    /// The middle of the head and of the chest, over its feet.
    pub fn head(&self) -> f32 {
        if self.sneak { 1.22 } else { 1.67 }
    }

    pub fn chest(&self) -> f32 {
        if self.sneak { 0.8 } else { 1.2 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Sound {
    Shot(Gun),
    Cannon,
    Blast,
}

/// Something heard whose source was not in sight.
#[derive(Debug, Clone)]
pub struct Noise {
    pub at: f64,
    pub pos: Vec3,
    pub sound: Sound,
}

/// What kind of news it is: what a waiting player may ask to be woken for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Someone came into sight.
    Enemy,
    /// Nobody has been in sight for a while, after a fight.
    Clear,
    /// Lost health.
    Hurt,
    /// Little health left.
    Low,
    /// A hit on someone.
    Hit,
    /// A kill of this player's.
    Kill,
    Death,
    Respawn,
    /// At the place it was sent to (or the item taken).
    Arrived,
    /// It cannot get there, or cannot do what it was told.
    Stuck,
    Item,
    Ring,
    Chat,
    /// The match: about to start, started, over.
    Phase,
    /// Others' kills, who came and went.
    Feed,
}

impl Kind {
    pub const NAMES: [(&'static str, Kind); 15] = [
        ("enemy", Kind::Enemy),
        ("clear", Kind::Clear),
        ("hurt", Kind::Hurt),
        ("low", Kind::Low),
        ("hit", Kind::Hit),
        ("kill", Kind::Kill),
        ("death", Kind::Death),
        ("respawn", Kind::Respawn),
        ("arrived", Kind::Arrived),
        ("stuck", Kind::Stuck),
        ("item", Kind::Item),
        ("ring", Kind::Ring),
        ("chat", Kind::Chat),
        ("phase", Kind::Phase),
        ("feed", Kind::Feed),
    ];

    pub fn name(self) -> &'static str {
        Kind::NAMES
            .iter()
            .find(|(_, k)| *k == self)
            .map_or("", |(n, _)| n)
    }

    pub fn parse(s: &str) -> Option<Kind> {
        Kind::NAMES.iter().find(|(n, _)| *n == s).map(|(_, k)| *k)
    }
}

/// Something that happened, for the next report.
#[derive(Debug, Clone)]
pub struct News {
    pub at: f64,
    pub kind: Kind,
    pub text: String,
    /// Hits in quick succession are one piece of news: whose, how many, how
    /// much altogether, and whether the head was hit.
    pub hits: Option<(ClientId, u32, f32, bool)>,
}

/// Someone went down.
#[derive(Debug, Clone)]
pub struct Fall {
    pub at: f64,
    pub killer: ClientId,
    pub victim: ClientId,
    pub text: String,
}

/// Lines and falls kept to be written over the last seconds (film.rs).
const LOG: usize = 200;

pub struct World {
    pub field: Arc<Field>,
    pub id: ClientId,
    pub name: String,
    pub rules: Rules,
    pub specs: Specs,
    /// It came only to watch.
    pub spectator: bool,
    /// How far off there are hints (m), which is the host's to say, the same
    /// for every AI player: whoever is nearer it is told of, in words, by marks
    /// in its pictures and on its maps, and its body fights them by itself; and
    /// so it hears shots and steps. Farther off there are none: people are
    /// there to be seen in its pictures, and it knows only of whom it has
    /// picked out itself.
    pub range: f32,
    pub named: Vec<ClientId>,
    /// When somebody it does not know of hit it last, and from which way.
    pub struck: Option<(f64, Vec3)>,
    /// Seconds since this player joined.
    pub now: f64,
    pub stage: Stage,
    /// Seconds left in the match.
    pub left: f32,
    pub me: Me,
    /// This player's own line in the ranking.
    pub kills: u32,
    pub deaths: u32,
    /// Place in the ranking (1 is first), and how many are in it.
    pub rank: (usize, usize),
    /// The best of the others: name and kills.
    pub leader: Option<(String, u32)>,
    pub people: BTreeMap<ClientId, Person>,
    pub tanks: Vec<TankState>,
    pub grenades: Vec<GrenadeState>,
    pub pickups: Vec<PickupState>,
    pub ring: Option<RingState>,
    pub noises: VecDeque<Noise>,
    pub news: VecDeque<News>,
    /// Shots and explosions of the last moments, to be drawn.
    pub streaks: VecDeque<Streak>,
    pub blasts: VecDeque<(f64, Vec3)>,
    /// Hits, kills and deaths, as they were told.
    pub log: VecDeque<(f64, String)>,
    pub falls: VecDeque<Fall>,
    /// The ranking of the last match.
    pub result: Option<Vec<RosterEntry>>,
    /// After these results everyone waits for the host to start the next
    /// match; else it begins by itself.
    pub to_lobby: bool,
    snap_at: f64,
    snaps: u32,
    rosters: u32,
}

impl World {
    /// `welcome`: the host's first message to this player.
    pub fn new(
        welcome: ServerMsg,
        field: impl FnOnce(vimfps_core::map::Map) -> Arc<Field>,
    ) -> Option<World> {
        let ServerMsg::Welcome {
            id,
            map,
            time_limit,
            frag_limit,
            specs,
            respawn,
            spectator,
            bot_skill,
            ring,
            ..
        } = welcome
        else {
            return None;
        };
        Some(World {
            field: field(*map),
            id,
            name: String::new(),
            rules: Rules {
                time_limit,
                frag_limit,
                respawn,
                ring,
                bot_skill,
            },
            specs: *specs,
            spectator,
            range: SIGHT,
            named: Vec::new(),
            struck: None,
            now: 0.0,
            stage: Stage::Lobby,
            left: time_limit,
            me: Me {
                alive: false,
                watching: spectator,
                at: Vec3::ZERO,
                vel: Vec3::ZERO,
                hp: 100.0,
                inv: Inventory::spawn(),
                reload: -1.0,
                heal: -1.0,
                protect: false,
                respawn: 0.0,
                sneak: false,
                tank: None,
                hurt_at: f64::MIN,
                shot_at: f64::MIN,
                fired_at: f64::MIN,
                shots: 0,
            },
            kills: 0,
            deaths: 0,
            rank: (0, 0),
            leader: None,
            people: BTreeMap::new(),
            tanks: Vec::new(),
            grenades: Vec::new(),
            pickups: Vec::new(),
            ring: None,
            noises: VecDeque::new(),
            news: VecDeque::new(),
            streaks: VecDeque::new(),
            blasts: VecDeque::new(),
            log: VecDeque::new(),
            falls: VecDeque::new(),
            result: None,
            to_lobby: false,
            snap_at: 0.0,
            snaps: 0,
            rosters: 0,
        })
    }

    pub fn advance(&mut self, dt: f32) {
        self.now += dt as f64;
        while self.noises.front().is_some_and(|n| self.now - n.at > HEARD) {
            self.noises.pop_front();
        }
        self.streaks.retain(|s| s.flying(self.now));
        while self.blasts.front().is_some_and(|b| self.now - b.0 > 1.0) {
            self.blasts.pop_front();
        }
    }

    /// How old the last snapshot is (s): positions are carried on over it.
    fn age(&self) -> f32 {
        ((self.now - self.snap_at) as f32).clamp(0.0, 0.15)
    }

    /// Where this player is now.
    pub fn here(&self) -> Vec3 {
        self.me.at + self.me.vel * self.age()
    }

    pub fn eye(&self) -> Vec3 {
        let up = if self.me.tank.is_some() {
            TANK_EYE
        } else {
            eye_height(self.me.sneak)
        };
        self.here() + Vec3::new(0.0, up, 0.0)
    }

    /// Where someone in sight is now.
    pub fn whereabouts(&self, p: &Person) -> Vec3 {
        p.at + p.vel * self.age()
    }

    /// Whether there are hints of everybody in sight.
    pub fn sees_all(&self) -> bool {
        self.range >= SIGHT
    }

    /// Whether words tell how far off something there is. (Those who watch
    /// are told as little as those who play: they might be one.)
    pub fn tells(&self, at: Vec3) -> bool {
        self.sees_all() || (!self.me.watching && at.distance(self.here()) <= self.range)
    }

    /// What was heard, as near as there are hints: of what is farther off
    /// neither words nor marks tell, nor does its body go by it.
    pub fn heard(&self) -> impl DoubleEndedIterator<Item = &Noise> {
        self.noises.iter().filter(|n| self.tells(n.pos))
    }

    /// Whether it would know of someone there.
    pub fn knows(&self, id: ClientId, at: Vec3) -> bool {
        self.tells(at) || (!self.me.watching && self.named.contains(&id))
    }

    /// Whom it has just picked out it knows of at once; or, out of sight by
    /// now, from where a picture had them (when, and where).
    pub fn meet(&mut self, id: ClientId, shown: Option<(f64, Vec3)>) {
        let now = self.now;
        let Some(p) = self.people.get_mut(&id).filter(|p| !p.seen) else {
            return;
        };
        if p.visible {
            (p.seen, p.told) = (true, true);
            (p.since, p.last_seen) = (now, Some(now));
            (p.last_at, p.last_vel) = (p.at, p.vel);
            p.trail = Some((now, p.at));
        } else if let Some((at, pos)) = shown
            && p.last_seen.is_none_or(|t| t < at)
        {
            p.last_seen = Some(at);
            (p.last_at, p.last_vel) = (pos, Vec3::ZERO);
            p.trail = Some((at, pos));
        }
    }

    /// Whether it knows where a tank is: an empty one from the map, one with
    /// somebody in it like that one.
    pub fn knows_tank(&self, t: &TankState) -> bool {
        t.driver
            .is_none_or(|id| id == self.id || self.knows(id, Vec3::new(t.x, t.y, t.z)))
    }

    /// Everyone in sight.
    pub fn in_sight(&self) -> impl Iterator<Item = &Person> {
        self.people.values().filter(|p| p.seen && p.alive)
    }

    pub fn my_tank(&self) -> Option<&TankState> {
        self.me
            .tank
            .and_then(|id| self.tanks.iter().find(|t| t.id == id))
    }

    pub fn name_of(&self, id: ClientId) -> String {
        if id == self.id {
            "you".into()
        } else {
            self.people
                .get(&id)
                .map_or_else(|| format!("#{id}"), |p| format!("#{id} {}", p.name))
        }
    }

    pub fn tell(&mut self, kind: Kind, text: impl Into<String>) {
        let text = text.into();
        if matches!(kind, Kind::Hit | Kind::Hurt | Kind::Kill | Kind::Death) {
            self.note(&text);
        }
        // The same said twice (by the host, and as an order fulfilled) is
        // one piece of news.
        let now = self.now;
        if let Some(n) = self
            .news
            .iter_mut()
            .rev()
            .take(4)
            .find(|n| now - n.at < 1.0 && n.text == text)
        {
            if n.kind == Kind::Item {
                n.kind = kind;
                n.at = now;
            }
            return;
        }
        self.news.push_back(News {
            at: self.now,
            kind,
            text,
            hits: None,
        });
        if self.news.len() > NEWS {
            self.news.pop_front();
        }
    }

    /// Keeps a line to be written over the last seconds.
    fn note(&mut self, text: &str) {
        self.log.push_back((self.now, text.into()));
        if self.log.len() > LOG {
            self.log.pop_front();
        }
    }

    /// Hits on (or by) the same one in quick succession are told as one.
    fn tell_hit(&mut self, kind: Kind, id: ClientId, dmg: f32, head: bool, more: &str) {
        let now = self.now;
        let merged = self
            .news
            .iter_mut()
            .rev()
            .take(6)
            .find(|n| n.kind == kind && now - n.at < 1.2 && n.hits.is_some_and(|h| h.0 == id));
        let (n, sum, any_head) = match merged.as_ref().and_then(|m| m.hits) {
            Some((_, n, sum, h)) => (n + 1, sum + dmg, h || head),
            None => (1, dmg, head),
        };
        let times = if n > 1 {
            format!(" ({n} hits)")
        } else {
            String::new()
        };
        let part = if any_head { ", head" } else { "" };
        let text = if kind == Kind::Hit {
            format!(
                "you hit {}: -{:.0}{times}{part}{more}",
                self.name_of(id),
                sum
            )
        } else {
            let from = self.people.get(&id).map_or(Vec3::ZERO, |p| p.at);
            let who = if self.knows(id, from) {
                self.name_of(id)
            } else {
                "somebody".into()
            };
            format!("{who} hit you: -{sum:.0}{times}{part}{more}")
        };
        let hits = Some((id, n, sum, any_head));
        if n > 1 {
            self.note(&text);
        }
        // (Looked up again: the text above needed all of `self`.)
        if n > 1
            && let Some(m) = self
                .news
                .iter_mut()
                .rev()
                .take(6)
                .find(|m| m.kind == kind && m.hits.is_some_and(|h| h.0 == id))
        {
            m.text = text;
            m.hits = hits;
            return;
        }
        self.tell(kind, text);
        if let Some(last) = self.news.back_mut() {
            last.hits = hits;
        }
    }

    /// What the host says. (Everybody is told the same one: hundreds of copies
    /// of it would keep the machine busy.)
    pub fn apply(&mut self, msg: &ServerMsg) {
        match msg {
            ServerMsg::Snap {
                left,
                intermission,
                players,
                grenades,
                me,
                watching,
                tanks,
                ring,
                lobby,
                countdown,
                to_lobby,
                ..
            } => {
                self.left = *left;
                self.to_lobby = *to_lobby;
                self.stage = match (*lobby, *countdown, *intermission) {
                    (true, Some(t), _) => Stage::Countdown(t),
                    (true, None, _) => Stage::Lobby,
                    (_, _, Some(t)) => Stage::Results(t),
                    _ => Stage::Live,
                };
                self.me.watching = *watching;
                if let Some(m) = me {
                    self.me.hp = m.hp;
                    self.me.inv = m.inv.clone();
                    self.me.reload = m.reload;
                    self.me.heal = m.heal;
                    self.me.protect = m.protect;
                    self.me.respawn = m.respawn;
                }
                self.grenades.clone_from(grenades);
                self.tanks.clone_from(tanks);
                self.ring.clone_from(ring);
                self.place(players);
            }
            ServerMsg::Roster { players } => self.roster(players),
            ServerMsg::Pickups { list } => self.pickups.clone_from(list),
            ServerMsg::Shot {
                id,
                from,
                to,
                vel,
                gun,
            } => self.fired(*id, [*from, *to, *vel], Sound::Shot(*gun)),
            ServerMsg::Shell { id, from, to, vel } => {
                self.fired(*id, [*from, *to, *vel], Sound::Cannon);
            }
            ServerMsg::Explode { pos } => {
                self.blasts.push_back((self.now, *pos));
                self.noise(*pos, Sound::Blast);
            }
            ServerMsg::Hit {
                attacker,
                victim,
                head,
                dmg,
                from,
            } => self.hit(*attacker, *victim, *head, *dmg, *from),
            ServerMsg::Kill {
                killer,
                victim,
                cause,
                head,
                dist,
            } => self.killed(*killer, *victim, cause, *head, *dist),
            ServerMsg::Respawn { pos, .. } => {
                let was_out = !self.me.alive && self.deaths > 0;
                self.me.alive = true;
                self.me.at = *pos;
                self.me.vel = Vec3::ZERO;
                self.me.hp = 100.0;
                self.me.inv = Inventory::spawn();
                self.me.tank = None;
                for p in self.people.values_mut() {
                    p.last_seen = None;
                    p.hit_me_at = f64::MIN;
                }
                if was_out && self.stage == Stage::Live {
                    let (x, y) = (pos.x.round(), -pos.z.round());
                    self.tell(
                        Kind::Respawn,
                        format!("you are back on the field at {x},{y}"),
                    );
                }
            }
            ServerMsg::Item { text } => self.tell(Kind::Item, item_text(text)),
            ServerMsg::Chat { from, name, text } => {
                if *from != self.id {
                    self.tell(Kind::Chat, format!("{name} says in the chat: \"{text}\""));
                }
            }
            ServerMsg::Sys { text } => {
                let kind = if text.starts_with("リング") {
                    Kind::Ring
                } else {
                    Kind::Feed
                };
                self.tell(kind, sys_text(text));
            }
            ServerMsg::MatchStart {
                respawn,
                ring,
                time_limit,
                frag_limit,
                bot_skill,
            } => {
                self.rules = Rules {
                    time_limit: *time_limit,
                    frag_limit: *frag_limit,
                    respawn: *respawn,
                    ring: *ring,
                    bot_skill: *bot_skill,
                };
                self.result = None;
                self.stage = Stage::Live;
                for p in self.people.values_mut() {
                    p.dealt = 0.0;
                    p.last_seen = None;
                    p.trail = None;
                    p.seen = false;
                }
                self.noises.clear();
                self.tell(Kind::Phase, "the match has started");
            }
            ServerMsg::MatchEnd {
                ranking,
                next_in,
                to_lobby,
            } => {
                self.to_lobby = *to_lobby;
                let place = ranking
                    .iter()
                    .filter(|r| !r.spectator)
                    .position(|r| r.id == self.id);
                let first = ranking.first().map_or("", |r| r.name.as_str()).to_string();
                let text = match place {
                    Some(0) => "the match is over: you won".to_string(),
                    Some(i) => format!("the match is over: you came {}, {first} won", i + 1),
                    None => format!("the match is over: {first} won"),
                };
                self.stage = Stage::Results(*next_in);
                self.result = Some(ranking.clone());
                self.tell(Kind::Phase, text);
            }
            ServerMsg::Welcome { .. }
            | ServerMsg::Shared { .. }
            | ServerMsg::Error { .. }
            | ServerMsg::Pong { .. } => {}
        }
    }

    /// Everyone's places from a snapshot, and who of them is in sight.
    fn place(&mut self, players: &[PlayerState]) {
        let dt = ((self.now - self.snap_at) as f32).clamp(0.03, 0.5);
        self.snap_at = self.now;
        self.snaps = self.snaps.wrapping_add(1);
        for p in players {
            let at = Vec3::new(p.x, p.y, p.z);
            if p.id == self.id {
                let step = at - self.me.at;
                self.me.vel = steady(step, dt, p.mv, p.sneak, p.tank.is_some());
                self.me.at = at;
                self.me.alive = p.alive;
                self.me.sneak = p.sneak;
                self.me.tank = p.tank;
            }
        }
        let crowd = players.len() > CROWD;
        // (Each looks at each: in a great one less often, and at those near by
        // in turns, too, but for whom this player has picked out.)
        let great = players.len() > GREAT;
        let turns = (players.len() as u32 / 32).clamp(3, if great { 30 } else { 12 });
        let near = if great { players.len() as u32 / 400 } else { 1 };
        let eye = self.eye();
        let all = self.me.watching;
        let blind = !all && !self.me.alive;
        let mut met = Vec::new();
        let now = self.now;
        let mut people = std::mem::take(&mut self.people);
        // (new: nobody had told of them yet.)
        let mut look = |p: &PlayerState, e: &mut Person, new: bool| {
            let at = Vec3::new(p.x, p.y, p.z);
            // In a crowd those far away are not looked at every time.
            let far = (at - eye).length() > 80.0;
            let every = if far { turns } else { near };
            let skip = crowd
                && !(self.snaps + p.id).is_multiple_of(every)
                && (far || !self.named.contains(&p.id));
            let (head, body) = if all {
                (p.alive, p.alive)
            } else if blind || !p.alive {
                (false, false)
            } else if skip && !new {
                (e.visible, e.visible && !e.head_only)
            } else {
                self.can_see(eye, at, p, &mut e.screen)
            };
            if p.alive && !e.alive {
                // On the field (again): a new life.
                e.dealt = 0.0;
                e.last_seen = None;
                e.trail = None;
                e.seen = false;
                e.visible = false;
                e.told = false;
                e.at = at;
            }
            let step = if e.fresh { Vec3::ZERO } else { at - e.at };
            e.fresh = false;
            e.vel = steady(step, dt, p.mv, p.sneak, p.tank.is_some());
            e.at = at;
            e.alive = p.alive;
            e.yaw = p.yaw;
            e.pitch = p.pitch;
            e.sneak = p.sneak;
            e.ads = p.ads;
            e.running = p.mv && !p.sneak;
            e.gun = p.gun;
            e.tank = p.tank;
            e.hp = p.hp;
            let visible = head || body;
            let dist = at.distance(eye);
            // (Once told of, one is not lost again for a step too far.)
            let range = if e.seen && self.range > 0.0 {
                self.range * 1.15 + 2.0
            } else {
                self.range
            };
            let seen = visible && (all || dist <= range || self.named.contains(&p.id));
            if seen && !e.seen {
                e.since = now;
            }
            e.visible = visible;
            if seen && !all && !e.told && at.distance(eye) < NEW_NEAR {
                e.told = true;
                met.push(p.id);
            } else if !seen && e.last_seen.is_none_or(|t| now - t > NEW_AGAIN) {
                e.told = false;
            }
            e.seen = seen;
            e.head_only = head && !body;
            if seen {
                e.last_seen = Some(now);
                e.last_at = at;
                e.last_vel = e.vel;
                e.trail = Some((now, at));
            }
        };
        // (Both are in the order of their numbers.)
        let mut known = people.iter_mut().peekable();
        let mut new = Vec::new();
        for p in players.iter().filter(|p| p.id != self.id) {
            while known.next_if(|(id, _)| **id < p.id).is_some() {}
            match known.next_if(|(id, _)| **id == p.id) {
                Some((_, e)) => look(p, e, false),
                None => new.push(p),
            }
        }
        for p in new {
            let there = people.contains_key(&p.id);
            let e = people.entry(p.id).or_insert_with(|| Person::new(p.id));
            look(p, e, !there);
        }
        self.people = people;
        met.sort_unstable();
        for id in met {
            let here = self.here();
            let p = &self.people[&id];
            let d = p.at - here;
            let text = format!(
                "{} came into sight, {:.0} m {}",
                self.name_of(id),
                d.length(),
                super::field::point(bearing(d))
            );
            self.tell(Kind::Enemy, text);
        }
    }

    /// Whether the head and the body of someone at `at` are in a clear line
    /// from `eye` (no wall, no hill, no tank in between): the head only matters
    /// when the body is not. `screen`: what was in between the last time.
    fn can_see(
        &self,
        eye: Vec3,
        at: Vec3,
        p: &PlayerState,
        screen: &mut Option<Screen>,
    ) -> (bool, bool) {
        if at.distance(eye) > SIGHT {
            return (false, false);
        }
        let map = &self.field.map;
        let mut clear = |to: Vec3| {
            map.line_of_sight_past(eye, to, screen)
                && !self.tank_between(eye, to, [self.me.tank, p.tank])
        };
        if p.tank.is_some() {
            let any = clear(at + Vec3::new(0.0, 2.2, 0.0)) || clear(at + Vec3::new(0.0, 1.2, 0.0));
            return (any, any);
        }
        let (head, chest) = if p.sneak { (1.22, 0.8) } else { (1.67, 1.2) };
        let body = clear(at + Vec3::new(0.0, chest, 0.0));
        (body || clear(at + Vec3::new(0.0, head, 0.0)), body)
    }

    /// Whether a tank's hull stands between two points (`skip`: the tanks
    /// the two sit in).
    pub fn tank_between(&self, a: Vec3, b: Vec3, skip: [Option<u32>; 2]) -> bool {
        let d = b - a;
        let len = d.length();
        if len < 1e-4 {
            return false;
        }
        let r = TANK_RADIUS * 0.85;
        self.tanks
            .iter()
            .filter(|t| !skip.contains(&Some(t.id)))
            .any(|t| {
                let c = Vec3::new(t.x, t.y, t.z);
                Aabb::new(c + Vec3::new(-r, 0.0, -r), c + Vec3::new(r, TANK_HEIGHT, r))
                    .ray(a, d * (1.0 / len), len)
                    .is_some()
            })
    }

    fn roster(&mut self, players: &[RosterEntry]) {
        let playing = || players.iter().filter(|p| !p.spectator);
        self.rank = (
            playing().position(|p| p.id == self.id).map_or(0, |i| i + 1),
            playing().count(),
        );
        self.leader = playing()
            .find(|p| p.id != self.id)
            .map(|p| (p.name.clone(), p.kills));
        self.rosters = self.rosters.wrapping_add(1);
        for r in players {
            if r.id == self.id {
                self.name.clone_from(&r.name);
                self.kills = r.kills;
                self.deaths = r.deaths;
                continue;
            }
            let e = self.people.entry(r.id).or_insert_with(|| Person::new(r.id));
            e.listed = self.rosters;
            e.name.clone_from(&r.name);
            e.bot = r.bot;
            e.ai = r.ai;
            e.kills = r.kills;
            e.deaths = r.deaths;
            e.spectator = r.spectator;
            e.out = r.out;
        }
        // Who is not in it is gone.
        self.people.retain(|_, p| p.listed == self.rosters);
    }

    fn noise(&mut self, pos: Vec3, sound: Sound) {
        self.noises.push_back(Noise {
            at: self.now,
            pos,
            sound,
        });
        if self.noises.len() > 200 {
            self.noises.pop_front();
        }
    }

    /// A shot: this player's own, one seen, or one only heard (the map
    /// shows where that came from).
    fn fired(&mut self, id: ClientId, [from, to, vel]: [Vec3; 3], sound: Sound) {
        self.streaks.push_back(Streak {
            at: self.now,
            by: id,
            from,
            to,
            vel,
            shell: sound == Sound::Cannon,
        });
        if id == self.id {
            self.me.fired_at = self.now;
            self.me.shots += 1;
            return;
        }
        let now = self.now;
        let seen = self.people.get_mut(&id).is_some_and(|p| {
            if p.seen {
                p.fired_at = now;
            }
            p.seen
        });
        if !seen {
            self.noise(from, sound);
        }
        if self.me.alive && passes(from, to, self.eye()) < 2.0 {
            self.me.shot_at = now;
        }
    }

    fn hit(&mut self, attacker: ClientId, victim: ClientId, head: bool, dmg: f32, from: Vec3) {
        if attacker == victim {
            if victim == self.id {
                self.me.hurt_at = self.now;
            }
            return;
        }
        if victim == self.id {
            self.me.hurt_at = self.now;
            self.me.shot_at = self.now;
            let (now, seen) = (self.now, self.people.get(&attacker).is_some_and(|p| p.seen));
            let known = self.knows(attacker, from);
            if let Some(p) = self.people.get_mut(&attacker) {
                p.hit_me_at = now;
                // Whoever shoots shows where they are (if not too far off).
                if !seen && known {
                    p.last_seen = Some(now);
                    p.last_at = Vec3::new(from.x, self.field.map.height(from.x, from.z), from.z);
                    p.last_vel = Vec3::ZERO;
                }
            }
            let d = from - self.here();
            let more = if known {
                let way = super::field::point(bearing(d));
                format!(", from {way} {:.0} m", d.length())
            } else {
                // (Its body gets out of the way. From where it was hit its
                // player has to see.)
                self.struck = Some((now, Vec3::new(d.x, 0.0, d.z).normalize()));
                String::new()
            };
            self.tell_hit(Kind::Hurt, attacker, dmg, head, &more);
        } else if attacker == self.id {
            let mut more = String::new();
            if let Some(p) = self.people.get_mut(&victim) {
                if p.tank.is_some() {
                    more = " (its tank)".into();
                } else {
                    p.dealt += dmg;
                }
            } else {
                // (Nobody in it: 0.)
                more = " (an empty tank)".into();
            }
            self.tell_hit(Kind::Hit, victim, dmg, head, &more);
        }
    }

    fn killed(&mut self, killer: ClientId, victim: ClientId, cause: &Cause, head: bool, dist: f32) {
        let with = match cause {
            Cause::Gun(g) => g.stats().name.to_string(),
            Cause::Grenade => "a grenade".into(),
            Cause::Tank => "a tank".into(),
            Cause::Ring => "the ring".into(),
        };
        let far = if dist > 0.0 {
            format!(", {dist:.0} m")
        } else {
            String::new()
        };
        let part = if head { ", head" } else { "" };
        let text;
        if victim == self.id {
            let by = if *cause == Cause::Ring {
                "the ring killed you".to_string()
            } else if killer == self.id {
                format!("you killed yourself with {with}")
            } else {
                format!("{} killed you with {with}{far}{part}", self.name_of(killer))
            };
            self.me.alive = false;
            text = by.clone();
            self.tell(Kind::Death, by);
        } else if killer == self.id {
            text = format!("you killed {} with {with}{far}{part}", self.name_of(victim));
            self.tell(Kind::Kill, text.clone());
        } else {
            text = if killer == victim {
                format!("{} died ({with})", self.name_of(victim))
            } else {
                format!(
                    "{} killed {} with {with}{far}",
                    self.name_of(killer),
                    self.name_of(victim)
                )
            };
            if self.me.watching {
                self.note(&text);
            }
            self.tell(Kind::Feed, text.clone());
        }
        self.falls.push_back(Fall {
            at: self.now,
            killer,
            victim,
            text,
        });
        if self.falls.len() > LOG {
            self.falls.pop_front();
        }
        if let Some(p) = self.people.get_mut(&victim) {
            p.alive = false;
            p.seen = false;
            p.last_seen = None;
            p.trail = None;
            p.dealt = 0.0;
        }
    }
}

/// A velocity from one step between two snapshots. How long the step took is
/// known only roughly; how fast people walk is known well.
fn steady(step: Vec3, dt: f32, moving: bool, sneak: bool, tank: bool) -> Vec3 {
    let v = Vec3::new(step.x / dt, 0.0, step.z / dt);
    let speed = v.length_xz();
    let top = if tank {
        TANK_SPEED
    } else if !moving {
        return Vec3::ZERO;
    } else if sneak {
        SNEAK_SPEED
    } else {
        RUN_SPEED
    };
    // (A new life somewhere else is not a step.)
    if speed < 0.2 || step.length_xz() > 5.0 {
        return Vec3::ZERO;
    }
    v * ((speed * 1.25).min(top) / speed)
}

/// How close the line from `a` to `b` passes by `p` (m; far away when it
/// ends before it gets there).
fn passes(a: Vec3, b: Vec3, p: Vec3) -> f32 {
    let d = b - a;
    let len = d.length();
    if len < 1.0 {
        return f32::MAX;
    }
    let dir = d * (1.0 / len);
    let along = (p - a).dot(dir);
    if along < 0.0 || along > len + 1.0 {
        return f32::MAX;
    }
    (a + dir * along).distance(p)
}

/// The host's words to a player are Japanese; the common ones in English,
/// like the rest of what an AI reads.
fn item_text(text: &str) -> String {
    for (ja, en) in [
        ("回復キットを拾いました", "you picked up a medkit"),
        ("グレネードを拾いました", "you picked up a grenade"),
        (
            "弾薬を補充しました",
            "you picked up ammo: every gun's spare rounds are full",
        ),
        ("戦車を降りました", "you are out of the tank"),
    ] {
        if text == ja {
            return en.into();
        }
    }
    if let Some(gun) = text.strip_suffix(" を拾いました") {
        return format!("you have the {gun}");
    }
    if text.starts_with("戦車に乗りました") {
        return "you are in the tank".into();
    }
    text.into()
}

fn sys_text(text: &str) -> String {
    if let Some(rest) = text.strip_prefix("リングが縮み始めました") {
        return format!(
            "the ring has begun to shrink{}",
            rest.replace("第 ", "stage ").replace(" 段階", "")
        );
    }
    if text.starts_with("リングは最後の大きさ") {
        return "the ring has reached its last size".into();
    }
    if let Some(who) = text.strip_suffix(" が参加しました") {
        return format!("{who} joined");
    }
    if let Some(who) = text.strip_suffix(" が退出しました") {
        return format!("{who} left");
    }
    for (ja, en) in [
        (" が観戦に来ました", "came to watch"),
        (" が観戦に回りました", "only watches now"),
        (" が試合に参加しました", "plays now"),
    ] {
        if let Some(who) = text.strip_suffix(ja) {
            return format!("{who} {en}");
        }
    }
    if let Some(rest) = text.strip_prefix("管理者が試合を開始しました: ") {
        let secs: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        return format!("the host has started the match: it begins in {secs} s");
    }
    for (ja, en) in [
        ("待機中", "waiting for the host to start the match"),
        (
            "試合の開始が取り消されました",
            "the host has called the start off",
        ),
        ("管理者が試合を終了しました", "the host has ended the match"),
        (
            "管理者が試合を中止しました",
            "the host has stopped the match",
        ),
        (
            "ラウンドの途中です",
            "a round is under way: you play from the next one, and watch until then",
        ),
        ("満員", "the match is full"),
        (
            "この試合はリプレイとして",
            "this match is recorded: the host keeps a replay of it, names and chat included",
        ),
        (
            "ここからリプレイとして",
            "from here on this match is recorded: the host keeps a replay of it, names and chat included",
        ),
        (
            "リプレイの記録を止めました",
            "this match is no longer recorded (the host keeps what there is so far)",
        ),
    ] {
        if text.starts_with(ja) {
            return en.into();
        }
    }
    text.into()
}

#[cfg(test)]
mod tests {
    use super::sys_text;
    use crate::replay::{FROM_HERE, RECORDED, STOPPED};

    #[test]
    fn that_a_match_is_recorded_is_said_in_english() {
        for (text, word) in [
            (RECORDED, "this match is recorded"),
            (FROM_HERE, "from here on"),
            (STOPPED, "no longer recorded"),
        ] {
            let said = sys_text(text);
            assert!(said.is_ascii() && said.contains(word), "{said}");
        }
    }
}
