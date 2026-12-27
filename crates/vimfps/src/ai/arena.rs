//! Matches of an AI player's body against the bots, with nobody giving orders
//! after the first ones: how well its hands and feet do.

use super::field::Field;
use super::pilot::{Fight, Go, Orders, Pilot, Step, Style};
use super::world::{Kind, News, Person, SIGHT, Stage, World};
use std::collections::BTreeMap;
use std::sync::Arc;
use vimfps_core::math::{Vec3, wrap_angle};
use vimfps_core::weapons::Gun;
use vimfps_core::{ClientId, Config, PROTOCOL, Room, ServerMsg, Target};

pub fn join(r: &mut Room, level: u8, seed: u64) -> (ClientId, Pilot) {
    enter(r, level, seed, false)
}

/// `watch`: only to watch.
pub fn enter(r: &mut Room, level: u8, seed: u64, watch: bool) -> (ClientId, Pilot) {
    let id = r.join_as("pilot", None, PROTOCOL, watch, true).unwrap();
    let mut pilot = None;
    for (to, m) in r.drain() {
        if to != Target::All && to != Target::One(id) {
            continue;
        }
        match (&mut pilot, m) {
            (None, m @ ServerMsg::Welcome { .. }) => {
                let w = World::new(m, |map| Arc::new(Field::new(map))).unwrap();
                pilot = Some(Pilot::new(w, level, seed));
            }
            (Some(p), m) => p.recv(m),
            _ => {}
        }
    }
    (id, pilot.unwrap())
}

pub fn turn(r: &mut Room, id: ClientId, p: &mut Pilot) {
    let dt = 1.0 / 60.0;
    r.tick(dt);
    for (to, m) in r.drain() {
        if to == Target::All || to == Target::One(id) {
            p.recv(m);
        }
    }
    for m in p.tick(dt) {
        r.handle(id, m);
    }
}

#[derive(Default)]
pub struct Score {
    pub kills: u32,
    pub deaths: u32,
    pub place: usize,
    /// What it was doing when it died, and what killed it.
    pub ends: BTreeMap<String, u32>,
}

pub fn play(bots: u32, skill: u8, level: u8, secs: f32, seed: u64, orders: Orders) -> Score {
    play_at(SIGHT, None, (bots, skill), level, secs, seed, orders)
}

/// Somebody who looks for people in one picture after the other. How well: it
/// makes out every other one who is so many points high in it. (Measured with
/// pictures out of `quiz`, of 1280 x 720 points, 90 and 60 degrees wide.)
#[derive(Clone, Copy, Debug)]
pub struct Looker {
    /// How long it thinks about each picture (s).
    pub think: f32,
    pub points: f32,
    /// How wide its pictures are (degrees).
    pub fov: f32,
    /// It never says which way to look: its pictures are of what is ahead.
    pub ahead: bool,
    /// No eyes at all: a script that has whoever the words tell of fought.
    pub echo: bool,
    /// Nor here: a script that reads where along the compass a dot is, looks
    /// there closely (or else ahead), and points at the middle if somebody's
    /// colour is there.
    pub middle: bool,
}

impl Looker {
    /// Which way it looks next: where it was hit from, where the last shot
    /// came from, or else on round.
    fn turn(&self, p: &Pilot, last: f32) -> f32 {
        let w = &p.w;
        if self.ahead {
            return p.facing().0;
        }
        if let Some((t, way)) = w.struck
            && w.now - t < 6.0
        {
            return super::field::bearing(way);
        }
        let shot = w.noises.iter().rev().find(|n| w.now - n.at < 3.5);
        match shot {
            Some(n) if (last * 0.37).fract() < 0.5 => super::field::bearing(n.pos - w.here()),
            _ => last + self.fov,
        }
    }

    /// Whom it finds in a picture taken now that way: the nearest one of those
    /// it makes out.
    fn finds(&self, p: &Pilot, deg: f32, rng: &mut vimfps_core::rng::Rng) -> Option<ClientId> {
        let half = (self.fov / 2.0).to_radians();
        let per = match self.fov {
            f if f > 180.0 => 1536.0 / std::f32::consts::PI,
            f if f > 100.0 => 1536.0 / f.to_radians(),
            _ => 640.0 / half.tan(),
        };
        let here = p.w.here();
        let mut best: Option<(f32, ClientId)> = None;
        for q in p.w.people.values() {
            if !q.alive || !q.visible || q.seen {
                continue;
            }
            let d = p.w.whereabouts(q) - here;
            let off = super::field::bearing(d) - deg;
            if wrap_angle(off.to_radians()).abs() > half {
                continue;
            }
            let tall = match (q.tank, q.head_only, q.sneak) {
                (Some(_), ..) => 2.6,
                (_, true, _) => 0.5,
                (_, _, true) => 1.45,
                _ => 1.92,
            };
            let high = tall * per / d.length();
            // (Half of those so high, nearly all twice as high, hardly any
            // half as high.)
            let sure = 1.0 / (1.0 + (self.points / high).powi(3));
            if rng.range(0.0, 1.0) < sure && best.is_none_or(|b| d.length() < b.0) {
                best = Some((d.length(), q.id));
            }
        }
        best.map(|b| b.1)
    }
}

/// What a `Looker` is at just now.
#[derive(Default)]
struct Looking {
    /// The picture it thinks about: since when, and whom it has found there.
    found: Option<(f64, Option<ClientId>)>,
    next: f64,
    deg: f32,
    reel: super::film::Reel,
}

impl Looking {
    /// A tick of it: takes the next picture, or orders what it has thought of.
    fn go(&mut self, l: &Looker, p: &mut Pilot, luck: &mut vimfps_core::rng::Rng) {
        let now = p.w.now;
        if l.middle {
            if now >= self.next && p.w.me.alive && !matches!(p.orders.fight, Fight::Only(_)) {
                self.next = now + l.think as f64;
                let dot = super::film::Reel::default()
                    .moment(p)
                    .heard
                    .first()
                    .copied();
                let toward = dot.map(|(at, _)| super::field::bearing(at - p.w.here()));
                let view = super::film::View::Out {
                    toward: toward.map(super::pilot::Look::Bearing),
                    fov: Some(10.0),
                };
                let order = super::film::Order {
                    view,
                    ..Default::default()
                };
                let plan = super::film::picture(&order, p, &mut self.reel);
                p.sight = plan.ok().and_then(|plan| plan.sight());
                // (Whether there is the colour of somebody it can tell, too: it
                // points at nobody in vain.)
                let middle = super::sight::Point::parse("@50%,50%").unwrap().unwrap();
                let who = p
                    .sight
                    .as_ref()
                    .and_then(|s| s.who(&p.w.field, middle).ok()?);
                if let Some(id) = who {
                    p.order(Orders {
                        fight: Fight::Only(id),
                        ..p.orders.clone()
                    });
                }
            }
            return;
        }
        if l.echo {
            if now >= self.next {
                self.next = now + l.think as f64;
                let far = |q: &Person| p.w.whereabouts(q).distance(p.w.here());
                let near = p.w.in_sight().min_by(|a, b| far(a).total_cmp(&far(b)));
                let fight = near.map_or(Fight::Free, |q| Fight::Only(q.id));
                if fight != p.orders.fight {
                    p.order(Orders {
                        fight,
                        ..p.orders.clone()
                    });
                }
            }
            return;
        }
        match self.found {
            Some((at, who)) if now > at + l.think as f64 => {
                let busy = matches!(p.orders.fight, Fight::Only(_));
                if let Some(id) = who
                    && !busy
                {
                    p.order(Orders {
                        fight: Fight::Only(id),
                        ..p.orders.clone()
                    });
                }
                // (The next picture comes a moment later.)
                (self.found, self.next) = (None, now + 0.5);
            }
            None if now >= self.next => {
                self.deg = l.turn(p, self.deg);
                self.found = Some((now, l.finds(p, self.deg, luck)));
            }
            _ => {}
        }
    }
}

/// `range`: how far off there are hints. `looker`: who looks for people
/// farther off, if anybody does.
pub fn play_at(
    range: f32,
    looker: Option<Looker>,
    (bots, skill): (u32, u8),
    level: u8,
    secs: f32,
    seed: u64,
    orders: Orders,
) -> Score {
    let mut r = Room::new(Config {
        seed,
        bots,
        bot_skill: skill,
        time_limit: secs,
        frag_limit: 1000,
        ..Default::default()
    });
    let (id, mut p) = join(&mut r, level, seed);
    p.w.range = range;
    p.order(orders);
    let mut s = Score::default();
    let mut doing = String::new();
    let mut looking = Looking::default();
    let mut luck = vimfps_core::rng::Rng::new(seed ^ 0x5eed);
    for _ in 0..(secs * 60.0) as usize - 30 {
        turn(&mut r, id, &mut p);
        if let Some(l) = &looker {
            looking.go(l, &mut p, &mut luck);
        }
        for n in p.w.news.drain(..) {
            if n.kind == Kind::Death {
                let words: Vec<&str> = doing
                    .split([',', '#', ':'])
                    .next()
                    .unwrap_or("")
                    .split_whitespace()
                    .take(7)
                    .collect();
                let by = if n.text.contains("tank") {
                    "tank"
                } else if n.text.contains("grenade") {
                    "grenade"
                } else if n.text.contains("ring") {
                    "ring"
                } else {
                    "gun"
                };
                *s.ends
                    .entry(format!("{by}: {}", words.join(" ")))
                    .or_default() += 1;
            }
        }
        if p.w.me.alive {
            doing = p.doing.clone();
        }
        (s.kills, s.deaths, s.place) = (p.w.kills, p.w.deaths, p.w.rank.0);
    }
    s
}

/// LOOK: "0" nobody looks, "5:13:60" five seconds a picture, 13 points to make
/// somebody out, 60 degrees; "5:13:120:ahead" never says which way; "echo" a
/// script that hands the words back; "middle" one that points at the middle of
/// where a dot on the compass is.
fn lookers(usual: &str) -> Vec<Option<Looker>> {
    let s = std::env::var("LOOK").unwrap_or(usual.into());
    s.split(',')
        .map(|l| {
            let v: Vec<f32> = l.split(':').filter_map(|v| v.parse().ok()).collect();
            let (echo, middle) = (l == "echo", l == "middle");
            (echo || middle || v.len() == 3).then(|| Looker {
                think: v.first().copied().unwrap_or(1.0),
                points: v.get(1).copied().unwrap_or(0.0),
                fov: v.get(2).copied().unwrap_or(0.0),
                ahead: l.ends_with("ahead"),
                echo,
                middle,
            })
        })
        .collect()
}

fn one(v: &str, d: u32) -> u32 {
    std::env::var(v)
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(d)
}

fn many(v: &str, d: &str) -> Vec<u8> {
    let s = std::env::var(v).unwrap_or(d.into());
    s.split(',').filter_map(|s| s.parse().ok()).collect()
}

/// How the body does against bots of each strength, by itself. Not a check:
/// `cargo test --release -p vimfps ai_score -- --ignored --nocapture`.
#[test]
#[ignore]
fn ai_score() {
    let (bots, secs, seeds) = (one("BOTS", 8), one("SECS", 120), one("SEEDS", 4));
    let style = match std::env::var("STYLE").as_deref() {
        Ok("push") => Style::Push,
        Ok("stand") => Style::Stand,
        Ok("evade") => Style::Evade,
        _ => Style::Auto,
    };
    let mut ends: BTreeMap<String, u32> = BTreeMap::new();
    for level in many("LEVELS", "4") {
        for skill in many("SKILLS", "3,4,5") {
            let mut r = Vec::new();
            let all: Vec<u32> = (0..seeds).collect();
            for part in all.chunks(4) {
                let hs: Vec<_> = part
                    .iter()
                    .map(|s| {
                        let seed = 100 + *s as u64 * 7;
                        let o = Orders {
                            style,
                            ..Default::default()
                        };
                        std::thread::spawn(move || play(bots, skill, level, secs as f32, seed, o))
                    })
                    .collect();
                r.extend(hs.into_iter().map(|h| h.join().unwrap()));
            }
            let (k, d) = r
                .iter()
                .fold((0, 0), |a, x| (a.0 + x.kills, a.1 + x.deaths));
            let places: Vec<usize> = r.iter().map(|x| x.place).collect();
            println!(
                "hands {level} vs bots {skill}: {k} kills, {d} deaths (K/D {:.2}), places {places:?}",
                k as f32 / d.max(1) as f32
            );
            for (e, n) in r.iter().flat_map(|x| &x.ends) {
                *ends.entry(e.clone()).or_default() += n;
            }
        }
    }
    let mut v: Vec<_> = ends.into_iter().collect();
    v.sort_by_key(|e| std::cmp::Reverse(e.1));
    for (e, n) in v.into_iter().take(14) {
        println!("arena {n:>4}  {e}");
    }
}

#[test]
fn holding_fire_nobody_dies_by_its_hand() {
    let o = Orders {
        fight: Fight::Hold,
        go: Go::Stay,
        grenades: false,
        ..Default::default()
    };
    let s = play(6, 2, 4, 30.0, 5, o);
    assert_eq!(s.kills, 0);
}

/// By itself it is a match for bots of its own strength.
#[test]
fn it_can_fight() {
    let s: Vec<Score> = (0..2)
        .map(|i| play(6, 3, 4, 60.0, 40 + i, Orders::default()))
        .collect();
    let kills: u32 = s.iter().map(|s| s.kills).sum();
    let deaths: u32 = s.iter().map(|s| s.deaths).sum();
    assert!(
        kills >= 4 && kills >= deaths,
        "{kills} kills, {deaths} deaths"
    );
}

/// A plan as an AI might follow it, thinking every few seconds: what to do
/// next, if anything.
type Plan = fn(&Pilot) -> Option<Go>;

fn near(p: &Pilot, kinds: &[vimfps_core::map::PickupKind], within: f32) -> Option<Go> {
    let here = p.w.here();
    p.w.pickups
        .iter()
        .filter(|i| kinds.contains(&i.kind))
        .map(|i| (i.kind, (i.x - here.x).hypot(i.z - here.z)))
        .filter(|(_, d)| *d < within)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(k, _)| Go::Fetch(k))
}

fn place(p: &Pilot, building: bool, within: f32) -> Option<Go> {
    let here = p.w.here();
    let ring =
        p.w.ring
            .as_ref()
            .map_or((0.0, 0.0, 300.0), |r| (r.nx, r.nz, r.nr));
    p.w.field
        .places()
        .iter()
        .filter(|b| b.size.is_some() == building)
        .filter(|b| (b.pos.x - ring.0).hypot(b.pos.z - ring.1) < ring.2)
        .map(|b| (b, (b.pos - here).length_xz()))
        .filter(|(_, d)| *d < within)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(b, _)| Go::To(b.pos, b.name.clone()))
}

const PLANS: [(&str, Plan); 7] = {
    use vimfps_core::map::PickupKind::{Sg, Smg, Sr};
    [
        ("roam", |_| None),
        ("SR first", |p| {
            (p.w.me.inv.guns.len() < 2)
                .then(|| near(p, &[Sr], 90.0))
                .flatten()
        }),
        ("any gun first", |p| {
            (p.w.me.inv.guns.len() < 2)
                .then(|| near(p, &[Sr, Smg, Sg], 60.0))
                .flatten()
        }),
        ("a building, and stay", |p| {
            if p.w.field.inside(p.w.here()).is_some() {
                Some(Go::Stay)
            } else {
                place(p, true, 150.0)
            }
        }),
        ("a hilltop, and stay", |p| {
            let there =
                p.w.field
                    .places()
                    .iter()
                    .any(|b| b.size.is_none() && (b.pos - p.w.here()).length_xz() < 5.0);
            if there {
                Some(Go::Stay)
            } else {
                place(p, false, 200.0)
            }
        }),
        ("a tank", |p| {
            let here = p.w.here();
            let free =
                p.w.tanks
                    .iter()
                    .any(|t| t.driver.is_none() && (t.x - here.x).hypot(t.z - here.z) < 120.0);
            (free && p.w.me.tank.is_none()).then_some(Go::Board(None))
        }),
        ("cover", |_| Some(Go::Cover)),
    ]
};

/// Which plans pay: `... ai_plans -- --ignored --nocapture`.
#[test]
#[ignore]
fn ai_plans() {
    let (bots, secs, seeds) = (one("BOTS", 8), one("SECS", 180), one("SEEDS", 8));
    let level = one("LEVELS", 3) as u8;
    for skill in many("SKILLS", "4") {
        for (name, plan) in PLANS {
            let all: Vec<u32> = (0..seeds).collect();
            let mut r: Vec<(u32, u32, usize)> = Vec::new();
            for part in all.chunks(4) {
                let hs: Vec<_> = part
                    .iter()
                    .map(|s| {
                        let seed = 300 + *s as u64 * 11;
                        std::thread::spawn(move || {
                            let mut r = Room::new(Config {
                                seed,
                                bots,
                                bot_skill: skill,
                                time_limit: secs as f32,
                                frag_limit: 1000,
                                ..Default::default()
                            });
                            let (id, mut p) = join(&mut r, level, seed);
                            let mut last = (0, 0, 0);
                            for t in 0..secs as usize * 60 - 30 {
                                turn(&mut r, id, &mut p);
                                p.w.news.clear();
                                // (A thought every 8 seconds.)
                                if t % 480 == 60 && p.w.me.alive {
                                    let o = Orders {
                                        go: plan(&p).unwrap_or(Go::Roam),
                                        ..p.orders.clone()
                                    };
                                    p.order(o);
                                }
                                last = (p.w.kills, p.w.deaths, p.w.rank.0);
                            }
                            last
                        })
                    })
                    .collect();
                r.extend(hs.into_iter().map(|h| h.join().unwrap()));
            }
            let (k, d) = r.iter().fold((0, 0), |a, x| (a.0 + x.0, a.1 + x.1));
            println!(
                "arena bots {skill}: {name:<22} {k:>4} kills {d:>4} deaths (K/D {:.2}), places {:?}",
                k as f32 / d.max(1) as f32,
                r.iter().map(|x| x.2).collect::<Vec<_>>()
            );
        }
    }
}

/// The firing range: dummies that stand still and never shoot.
fn range() -> (Room, ClientId, Pilot) {
    let mut r = Room::new(Config {
        range: true,
        ..Default::default()
    });
    let (id, mut p) = join(&mut r, 4, 1);
    p.order(Orders {
        go: Go::Stay,
        fight: Fight::Hold,
        ..Default::default()
    });
    for _ in 0..30 {
        turn(&mut r, id, &mut p);
    }
    (r, id, p)
}

/// Gives an order and lets time pass until it is done (or `secs` are over).
fn until(r: &mut Room, id: ClientId, p: &mut Pilot, o: Orders, secs: f32, kind: Kind) -> bool {
    p.w.news.clear();
    p.order(o);
    for _ in 0..(secs * 60.0) as usize {
        turn(r, id, p);
        if p.w.news.iter().any(|n| n.kind == kind) {
            return true;
        }
    }
    false
}

#[test]
fn orders_are_carried_out() {
    use vimfps_core::map::PickupKind;
    use vimfps_core::weapons::Gun;
    let (mut r, id, mut p) = range();
    let quiet = p.orders.clone();
    let go = |go: Go| Orders {
        go,
        ..quiet.clone()
    };
    // The rifle on the rack, and the gun it had is kept.
    assert!(until(
        &mut r,
        id,
        &mut p,
        go(Go::Fetch(PickupKind::Sr)),
        20.0,
        Kind::Arrived
    ));
    for _ in 0..10 {
        turn(&mut r, id, &mut p);
    }
    assert!(p.w.me.inv.guns.iter().any(|g| g.gun == Gun::Sr));
    // Behind the nearest dummy (it looks south, at the bench).
    let near =
        p.w.in_sight()
            .min_by(|a, b| a.last_at.z.total_cmp(&b.last_at.z).reverse())
            .map(|q| (q.id, q.last_at))
            .unwrap();
    assert!(until(
        &mut r,
        id,
        &mut p,
        go(Go::Flank(near.0)),
        30.0,
        Kind::Arrived
    ));
    assert!(
        p.w.here().z < near.1.z - 4.0,
        "{:?} {:?}",
        p.w.here(),
        near.1
    );
    // Only that one dies.
    let o = Orders {
        fight: Fight::Only(near.0),
        ..go(Go::Stay)
    };
    assert!(until(&mut r, id, &mut p, o, 10.0, Kind::Kill));
    assert!(
        p.w.news
            .iter()
            .all(|n| n.kind != Kind::Kill || n.text.contains(&format!("#{} ", near.0)))
    );
    // Into the tank, somewhere with it, and out.
    assert!(until(
        &mut r,
        id,
        &mut p,
        go(Go::Board(None)),
        60.0,
        Kind::Arrived
    ));
    assert!(p.w.me.tank.is_some());
    let to = p.w.field.ground(60.0, 120.0);
    assert!(until(
        &mut r,
        id,
        &mut p,
        go(Go::To(to, "there".into())),
        60.0,
        Kind::Arrived
    ));
    assert!((p.w.here() - to).length_xz() < 7.0);
    assert!(until(&mut r, id, &mut p, go(Go::Leave), 5.0, Kind::Arrived));
    for _ in 0..10 {
        turn(&mut r, id, &mut p);
    }
    assert!(p.w.me.tank.is_none());
    // What there is none of is said, and it does not just stand there.
    assert!(until(
        &mut r,
        id,
        &mut p,
        go(Go::Hunt(9999)),
        5.0,
        Kind::Stuck
    ));
    assert_eq!(p.orders.go, Go::Roam);
}

#[test]
fn hidden_people_are_not_told_of() {
    // A match of bots: whoever is told to be in sight can be seen.
    let mut r = Room::new(Config {
        seed: 9,
        bots: 10,
        ..Default::default()
    });
    let (id, mut p) = join(&mut r, 3, 9);
    p.order(Orders {
        fight: Fight::Hold,
        ..Default::default()
    });
    let mut met = 0;
    for t in 0..60 * 40 {
        turn(&mut r, id, &mut p);
        if t % 30 != 0 || !p.w.me.alive {
            continue;
        }
        let eye = p.w.eye();
        let text = p.text(&[], true, true);
        for q in p.w.people.values().filter(|q| q.alive) {
            let at = p.w.whereabouts(q);
            let free = [0.3f32, 0.8, 1.2, 1.67, 2.2].iter().any(|h| {
                p.w.field
                    .map
                    .line_of_sight(eye, at + Vec3::new(0.0, *h, 0.0))
            });
            if q.seen {
                met += 1;
            } else if !free {
                // Not a word of where it is now.
                let line = text.split("IN SIGHT").nth(1).unwrap_or("");
                let line = line.split("OUT OF SIGHT").next().unwrap_or("");
                assert!(!line.contains(&format!("#{} ", q.id)), "{text}");
            }
        }
    }
    assert!(met > 10, "{met}");
}

/// "31 m NE": 31.
fn metres(s: &str) -> Vec<f32> {
    let words: Vec<&str> = s.split_whitespace().collect();
    words
        .windows(2)
        .filter(|w| w[1].trim_end_matches([',', ';', ':', '.', ')']) == "m")
        .filter_map(|w| w[0].trim_start_matches('(').parse().ok())
        .collect()
}

/// Of a shot farther off than hints reach nobody tells an AI player, and its
/// body neither turns nor goes there: a picture of what is ahead would have
/// whoever fired in the middle.
#[test]
fn it_hears_as_far_as_hints_reach() {
    use super::field::heading;
    use super::world::{Noise, Sound};
    let shot = |p: &mut Pilot, pos: Vec3| {
        let (at, sound) = (p.w.now, Sound::Shot(Gun::Ar));
        p.w.noises.push_back(Noise { at, pos, sound });
    };
    for (range, hears) in [(0.0, false), (19.0, false), (21.0, true), (SIGHT, true)] {
        let mut r = Room::new(Config {
            seed: 3,
            bots: 0,
            ring: false,
            ..Default::default()
        });
        let (id, mut p) = join(&mut r, 3, 5);
        p.w.range = range;
        p.order(Orders {
            go: Go::Stay,
            ..Default::default()
        });
        for _ in 0..60 {
            turn(&mut r, id, &mut p);
        }
        let before = p.facing().0;
        let side = before + 100.0;
        let from = p.w.here() + heading(side) * 20.0;
        shot(&mut p, from);
        let m = super::film::Reel::default().moment(&p);
        assert_eq!(m.heard.len(), hears as usize, "{range}");
        assert_eq!(p.text(&[], true, true).contains("HEARD"), hears, "{range}");
        for _ in 0..100 {
            turn(&mut r, id, &mut p);
        }
        let off = |to: f32| wrap_angle((p.facing().0 - to).to_radians()).abs();
        assert!(off(if hears { side } else { before }) < 0.1, "{range}");
        // (Nothing else to go for.)
        p.w.pickups.clear();
        p.order(Orders::default());
        shot(&mut p, from);
        turn(&mut r, id, &mut p);
        assert_eq!(p.doing.contains("shots"), hears, "{range}: {}", p.doing);
    }
}

/// Of whoever is farther off than the host says, and of their shots and steps,
/// words tell nothing: in the report, the data, on the map; and to those who
/// watch (who might be playing, too) of nobody where they are. Nor does the
/// compass of a picture.
#[test]
fn words_tell_of_nobody_farther_off() {
    for (range, watch) in [(0.0, false), (40.0, false), (40.0, true)] {
        // (A short match: the ring brings them together soon.)
        let mut r = Room::new(Config {
            seed: 5,
            bots: 12,
            bot_skill: 4,
            time_limit: 60.0,
            ..Default::default()
        });
        let (id, mut p) = enter(&mut r, 3, 7, watch);
        p.w.range = range;
        // (Once noticed, somebody is not lost again for a step too far.)
        let most = if range > 0.0 {
            range * 1.15 + 3.0
        } else {
            -1.0
        };
        let (mut near, mut far) = (0, 0);
        for t in 0..60 * 60 {
            turn(&mut r, id, &mut p);
            if t % 20 != 0 || p.w.stage != Stage::Live {
                continue;
            }
            let news: Vec<News> = p.w.news.drain(..).collect();
            let text = p.text(&news, true, true);
            let data = p.json(&news);
            // (The chart takes a while to work out.)
            let map = (t % 300 == 0).then(|| p.map_text(Vec3::ZERO, 200.0));
            let list = |k: &str| data[k].as_array().unwrap().clone();
            let off = |v: &serde_json::Value| v["distance"].as_f64().map(|d| d as f32);
            for n in &news {
                let to_me = matches!(n.kind, Kind::Enemy | Kind::Hurt);
                for d in metres(&n.text).into_iter().filter(|_| to_me) {
                    assert!(d <= most, "{}", n.text);
                }
                // From where it was hit: with how far, or not at all.
                let from = n.kind == Kind::Hurt && n.text.contains(", from ");
                assert!(!from || !metres(&n.text).is_empty(), "{}", n.text);
            }
            let driven = list("tanks").into_iter().filter(|t| {
                t["driven"] == serde_json::json!(true) && t["yours"] != serde_json::json!(true)
            });
            if watch {
                let who = text.split("Players (").nth(1).unwrap_or("");
                let who = who.lines().next().unwrap_or("");
                assert!(!who.contains(" at "), "{who}");
                assert!(map.is_none_or(|m| !m.contains("in sight)") && !m.contains(" ago)")));
                assert!(list("in_sight").iter().all(|v| v["pos"].is_null()));
                assert!(list("heard").is_empty() && list("grenades").is_empty());
                assert_eq!(driven.count(), 0);
                near += list("in_sight").len();
                continue;
            }
            for line in text.lines().filter(|l| l.starts_with("  #")) {
                assert!(metres(line).iter().all(|d| *d <= most), "{text}");
            }
            let heard = text.lines().find(|l| l.starts_with("HEARD"));
            for one in heard.iter().flat_map(|l| l.split(';')) {
                let d = metres(one);
                assert!(d.len() == 1 && d[0] <= range + 1.0, "{text}");
            }
            let m = super::film::Reel::default().moment(&p);
            let here = p.w.here();
            assert!(m.heard.iter().all(|h| h.0.distance(here) <= range + 0.2));
            // Nor does its body tell, by what it does.
            assert!(range > 0.0 || !p.doing.contains("shots"), "{}", p.doing);
            for v in list("in_sight").iter().chain(&driven.collect::<Vec<_>>()) {
                assert!(off(v).is_some_and(|d| d <= most), "{v}");
            }
            for v in list("heard").iter().chain(&list("grenades")) {
                assert!(off(v).is_some_and(|d| d <= range + 0.2), "{v}");
            }
            near += p.views().len();
            let marked = map.map(|m| m.matches("(in sight)").count());
            assert!(marked.is_none_or(|n| n == p.views().len().min(9)));
            far += p.w.people.values().any(|q| q.visible && !q.seen) as usize;
            // In a report that goes with a picture alone there is not a word of
            // anybody's whereabouts, near or far.
            let bare = p.text(&news, true, false);
            for word in ["IN SIGHT", "OUT OF SIGHT", "HEARD", "AROUND", ", from "] {
                assert!(!bare.contains(word), "{bare}");
            }
            let mine = |l: &&str| !l.starts_with("RING") && !l.contains("killed");
            let bare: Vec<&str> = bare.lines().filter(mine).collect();
            for line in bare {
                let hint = line.starts_with("HINTS reach");
                assert!(hint || metres(line).is_empty(), "{line}");
            }
        }
        assert_eq!(near > 0, range > 0.0, "{near} near");
        assert!(watch || far > 20, "{far} far");
    }
}

/// Without hints it fights nobody but whom it points at in a picture; and
/// points at nobody without looking.
#[test]
fn without_hints_it_fights_whom_it_points_at() {
    let mut r = Room::new(Config {
        seed: 5,
        bots: 16,
        bot_skill: 2,
        ring: false,
        ..Default::default()
    });
    let (id, mut p) = join(&mut r, 5, 7);
    p.w.range = 0.0;
    let mut hid = 0;
    for fight in [Fight::Free, Fight::Return, Fight::Hold] {
        p.order(Orders {
            fight,
            ..Default::default()
        });
        for _ in 0..60 * 30 {
            turn(&mut r, id, &mut p);
            let struck = p.w.struck.is_some_and(|(t, _)| p.w.now - t < 1.0);
            hid += (struck && p.doing.contains("cover")) as u32;
        }
    }
    assert_eq!((p.w.me.shots, p.w.kills), (0, 0));
    // Shot at, it has got out of the way.
    assert!(hid > 30, "{hid}");
    let nearest = |p: &Pilot| {
        let far = |q: &Person| p.w.whereabouts(q).distance(p.w.here());
        let there = |q: &&Person| q.alive && q.visible && !q.seen && far(q) < 100.0;
        let all = p.w.people.values().filter(there);
        all.min_by(|a, b| far(a).total_cmp(&far(b))).map(|q| q.id)
    };
    let mut reel = super::film::Reel::default();
    let mut look = |p: &mut Pilot| {
        let plan = super::film::picture(&Default::default(), p, &mut reel).unwrap();
        p.sight = plan.sight();
    };
    let point = |p: &Pilot, id: ClientId| {
        let q = &p.w.people[&id];
        let at = p.w.whereabouts(q) + Vec3::new(0.0, 1.0, 0.0);
        let super::sight::Kind::Out(v) = p.sight.as_ref().unwrap().kind else {
            panic!("no picture out of its eyes");
        };
        let ([x, y], _) = v.place(at).expect("in the picture");
        super::sight::Point::parse(&format!("@{x:.0},{y:.0}"))
            .unwrap()
            .unwrap()
    };
    let mut left = 0;
    while nearest(&p).is_none() {
        turn(&mut r, id, &mut p);
        left += 1;
        assert!(left < 60 * 60);
    }
    let who = nearest(&p).unwrap();
    // By their number nobody can be picked out whom there are no hints of; and
    // to point at them takes a picture.
    assert!(p.named(who).unwrap_err().contains("you do not know where"));
    let nowhere = super::sight::Point::parse("@5,5").unwrap().unwrap();
    assert!(
        p.pointed(nowhere)
            .unwrap_err()
            .contains("no picture to point at")
    );
    look(&mut p);
    let there = point(&p, who);
    assert_eq!(p.pointed(there), Ok(who));
    // Whoever has fallen since the picture was taken is somewhere else.
    p.w.falls.push_back(super::world::Fall {
        at: p.w.now + 0.01,
        killer: id,
        victim: who,
        text: String::new(),
    });
    assert!(p.pointed(there).unwrap_err().contains("down by now"));
    p.w.falls.pop_back();
    // Guesses cost time, even for a point that is right; the first does not.
    assert!(p.pointed(nowhere).unwrap_err().contains("nobody at @5,5"));
    assert_eq!(p.pointed(there), Ok(who));
    // (In one call, to flank and to fight them, it is one miss.)
    assert!(p.pointed(nowhere).is_err() && p.pointed(there).is_ok());
    p.w.now += 0.5;
    assert!(p.pointed(nowhere).unwrap_err().contains(" s ago, looking"));
    assert!(p.pointed(there).unwrap_err().contains("nobody 2 times"));
    // Sent after them it knows where they are at once; or, when they are out
    // of sight by now, where they were in the picture.
    let there = p.w.whereabouts(&p.w.people[&who]);
    let hunt = Orders {
        go: Go::Hunt(who),
        fight: Fight::Hold,
        ..Default::default()
    };
    for hidden in [true, false] {
        p.order(Orders::default());
        let q = p.w.people.get_mut(&who).unwrap();
        (q.seen, q.last_seen, q.visible) = (false, None, !hidden);
        p.order(hunt.clone());
        let q = &p.w.people[&who];
        assert!(q.seen != hidden && q.last_at.distance(there) < 1.0);
        p.tick(1.0 / 60.0);
        assert_eq!(p.orders.go, Go::Hunt(who), "{}", p.doing);
    }
    // Whom it picks out it shoots at; that one down, nobody again.
    p.order(Orders::default());
    let (mut kills, mut shots) = (0, p.w.me.shots);
    for _ in 0..60 * 240 {
        turn(&mut r, id, &mut p);
        if let Fight::Only(_) = p.orders.fight {
            shots = p.w.me.shots;
        } else {
            assert!(p.w.me.shots <= shots + 1, "it fires at nobody it picked");
            if let Some(who) = nearest(&p) {
                look(&mut p);
                if let Ok(who) = p.pointed(point(&p, who)) {
                    p.order(Orders {
                        fight: Fight::Only(who),
                        ..p.orders.clone()
                    });
                    // Words tell of them from now on, and why.
                    if p.w.whereabouts(&p.w.people[&who]).distance(p.w.here()) > 10.0 {
                        assert!(p.text(&[], false, true).contains("you picked out: 1"));
                        p.w.range = 10.0;
                        let text = p.text(&[], false, true);
                        assert!(text.contains("10 m, or picked out by you: 1"), "{text}");
                        p.w.range = 0.0;
                    }
                }
            }
        }
        for n in p.w.news.drain(..) {
            kills += (n.kind == Kind::Kill) as u32;
        }
        if kills > 1 {
            return;
        }
    }
    panic!("{kills} kills in four minutes");
}

/// Rounds that land on the dummy 50 m away, of those a player fires at it
/// in three minutes, told `how` again and again. (How many, how many land.)
fn at_the_range(level: u8, how: impl Fn(ClientId, Vec3) -> Vec<Step>) -> [u32; 2] {
    let (mut r, id, mut p) = range();
    p.hands = super::body::hands(level);
    let far = |q: &&super::world::Person| (q.last_at.z - 150.0).abs() < 1.0 && q.last_at.x < 0.0;
    let (dummy, at) = p.w.in_sight().find(far).map(|q| (q.id, q.last_at)).unwrap();
    let (mut fired, mut hit, mut up) = (0, 0, 0);
    for _ in 0..60 * 180 {
        // (Shot down it is gone for a second, and then nothing hurts it for
        // three: there is nothing to fire at.)
        up = if p.w.people[&dummy].alive { up + 1 } else { 0 };
        if up < 60 * 3 + 30 {
            p.steps.clear();
        } else if p.steps.is_empty() {
            p.run_steps(how(dummy, at));
        }
        r.tick(1.0 / 60.0);
        for (to, m) in r.drain() {
            match &m {
                ServerMsg::Shot { id: by, .. } if *by == id && to == Target::All => fired += 1,
                ServerMsg::Hit { attacker, .. } if *attacker == id && to == Target::One(id) => {
                    hit += 1
                }
                _ => {}
            }
            if to == Target::All || to == Target::One(id) {
                p.recv(m);
            }
        }
        for m in p.tick(1.0 / 60.0) {
            r.handle(id, m);
        }
        // (Always loaded: this is about aiming.)
        let left = p.w.me.inv.guns[0].ammo;
        if left < if up == 0 { 30 } else { 4 } && p.w.me.reload < 0.0 {
            r.handle(id, vimfps_core::ClientMsg::Reload);
        }
    }
    [fired, hit]
}

#[test]
#[ignore = "prints numbers"]
fn ways_to_aim() {
    for level in 1..=5 {
        for (name, how) in ways() {
            let [fired, hit] = at_the_range(level, how);
            println!(
                "skill {level} {name:<28} {fired:>4} rounds, {hit:>4} land ({:.0}%)",
                hit as f32 * 100.0 / fired.max(1) as f32
            );
        }
    }
}

type How = fn(ClientId, Vec3) -> Vec<Step>;

/// Ways a program may have it shoot at somebody.
fn ways() -> [(&'static str, How); 4] {
    use super::pilot::Look;
    fn step(look: Option<Look>, fire: Option<u32>) -> Step {
        Step {
            secs: 3.0,
            timed: false,
            metres: None,
            go: None,
            look,
            pitch: None,
            ads: true,
            sneak: false,
            fire,
            act: None,
        }
    }
    [
        ("at #7", |id, _| vec![step(Some(Look::At(id)), Some(4))]),
        ("at the point it stands on", |_, at| {
            vec![step(Some(Look::Point(at)), Some(4))]
        }),
        ("looks there, then fires", |_, at| {
            vec![step(Some(Look::Point(at)), None), step(None, Some(4))]
        }),
        ("one long burst at the point", |_, at| {
            vec![step(Some(Look::Point(at)), Some(30))]
        }),
    ]
}

/// How good its hands are is the host's to say: working out where somebody
/// stands, and firing there, is no way round it.
#[test]
fn nobody_aims_better_than_the_host_says() {
    let lands = |level: u8, how: How| {
        let [fired, hit] = at_the_range(level, how);
        assert!(fired > 40, "{fired} rounds");
        hit as f32 / fired as f32
    };
    let [person, others @ ..] = ways();
    for level in [1, 3] {
        let fair = lands(level, person.1);
        for (name, how) in others {
            let got = lands(level, how);
            assert!(
                got < fair + 0.08,
                "skill {level}, {name}: {got:.2}, and {fair:.2} at a person"
            );
        }
    }
}

/// What a body gets by how far off there are hints: with nobody giving it a
/// thought, and with somebody who looks for people (LOOK: seconds a picture,
/// points it takes to make somebody out, degrees). `RANGES=0,25,250
/// LOOK=0,5:13:90,2:9:90 cargo test --release -p vimfps ai_range -- --ignored
/// --nocapture`.
#[test]
#[ignore = "prints numbers"]
fn ai_range() {
    let list = |v: &str, d: &str| -> Vec<f32> {
        let s = std::env::var(v).unwrap_or(d.into());
        s.split(',').filter_map(|r| r.parse().ok()).collect()
    };
    let (seeds, secs, level) = (one("SEEDS", 12), one("SECS", 120), one("LEVEL", 3) as u8);
    let seeds: Vec<u64> = (0..seeds as u64).map(|s| 100 + s * 7).collect();
    for skill in many("SKILLS", "3") {
        for range in list("RANGES", "0,15,25,40,250") {
            for looker in lookers("0,5:13:60") {
                let mut all: Vec<Score> = Vec::new();
                for part in seeds.chunks(4) {
                    let hs: Vec<_> = part
                        .iter()
                        .map(|s| {
                            let (s, o) = (*s, Orders::default());
                            std::thread::spawn(move || {
                                play_at(range, looker, (8, skill), level, secs as f32, s, o)
                            })
                        })
                        .collect();
                    all.extend(hs.into_iter().map(|h| h.join().unwrap()));
                }
                let (k, d) = all
                    .iter()
                    .fold((0, 0), |a, s| (a.0 + s.kills, a.1 + s.deaths));
                let place: usize = all.iter().map(|s| s.place).sum();
                println!(
                    "range bots {skill}: {range:>4} m, {}: {k:>4} kills {d:>4} deaths  K/D {:.2}  place {:.1} of 9",
                    looker.map_or("nobody looks".into(), |l| format!(
                        "{} s a picture of {} degrees, {} points",
                        l.think, l.fov, l.points
                    )),
                    k as f32 / d.max(1) as f32,
                    place as f32 / all.len() as f32
                );
            }
        }
    }
}

/// Pictures with nothing written in them, and apart from them who is where: how
/// well does somebody find people? `QUIZ=folder WIDE=360,90 cargo test
/// --release -p vimfps quiz -- --ignored --nocapture`.
#[test]
#[ignore = "writes files"]
fn quiz() {
    use super::{canvas, film, scene};
    let Ok(dir) = std::env::var("QUIZ") else {
        return;
    };
    let mut rng = vimfps_core::rng::Rng::new(one("SEED", 4711) as u64);
    let nobody = |_: ClientId| String::new();
    let wides = std::env::var("WIDE").unwrap_or("360,90".into());
    for wide in wides.split(',').filter_map(|w| w.parse::<f32>().ok()) {
        let mut truth = Vec::new();
        for n in 0..one("COUNT", 8) {
            // Some moment of some match; most often with somebody to be found.
            let seed = 1000 + rng.below(100_000) as u64;
            let mut r = Room::new(Config {
                seed,
                bots: 14,
                time_limit: 120.0,
                ..Default::default()
            });
            let (id, mut p) = join(&mut r, 3, seed);
            p.order(Orders {
                fight: Fight::Hold,
                ..Default::default()
            });
            for _ in 0..60 * (10 + rng.below(30)) {
                turn(&mut r, id, &mut p);
            }
            let there = |p: &Pilot| -> Vec<Vec3> {
                let far = |q: &Vec3| q.distance(p.w.here());
                let all = p.w.in_sight().map(|q| p.w.whereabouts(q));
                all.filter(|q| (15.0..140.0).contains(&far(q))).collect()
            };
            let someone = n % 4 != 3;
            while !p.w.me.alive || (someone && there(&p).is_empty()) {
                turn(&mut r, id, &mut p);
            }
            let mut m = film::Reel::default().moment(&p);
            (m.status, m.heard) = (None, Vec::new());
            let mut yaw = rng.range(-3.1, 3.1);
            let near = there(&p);
            if someone {
                let d = near[rng.below(near.len())] - p.w.here();
                let half = (wide / 2.0).to_radians();
                yaw = (-d.x).atan2(-d.z) + rng.range(-0.7, 0.7) * half;
            }
            let size = match wide {
                w if w <= scene::FLAT => (1280, 720),
                w if w <= scene::HALF => (1536, 600),
                _ => (1536, 720),
            };
            let shot = scene::Shot {
                view: scene::View::new(m.eye, yaw, 0.0, wide, size),
                own: false,
                words: scene::Words::None,
                hints: 0.0,
            };
            let name = format!("{wide}-{n}");
            let start = std::time::Instant::now();
            let (img, _) = scene::look(&p.w.field, &m, &shot, &nobody);
            let drawn = start.elapsed().as_millis();
            let save = |name: &str, img: &canvas::Image| {
                let png = canvas::png(img, 100_000);
                std::fs::write(format!("{dir}/{name}.png"), &png).unwrap();
                png.len() / 1024
            };
            let kb = save(&name, &img);
            let all = start.elapsed().as_millis();
            println!(
                "{name}: drawn in {drawn} ms, {} ms more to a PNG of {kb} KB",
                all - drawn
            );
            // The same with a mark and a name over everybody and everything.
            let marked = scene::Shot {
                words: scene::Words::All,
                hints: 250.0,
                ..shot
            };
            let (img, tags) = scene::look(&p.w.field, &m, &marked, &nobody);
            save(&format!("{name}-marked"), &img);
            let things: Vec<_> = tags.iter().map(|t| (&t.text, t.x, t.y)).collect();
            let people: Vec<_> = p
                .w
                .in_sight()
                .filter_map(|q| {
                    let at = p.w.whereabouts(q);
                    let (s, far) = shot.view.place(at + Vec3::new(0.0, 1.0, 0.0))?;
                    let tall = shot.view.per() * if q.sneak { 1.45 } else { 1.92 } / far;
                    Some(serde_json::json!({
                        "x": s[0].round(), "y": s[1].round(), "m": far.round(), "points": tall.round(),
                        "head": q.head_only, "tank": q.tank.is_some(),
                    }))
                })
                .collect();
            truth.push(serde_json::json!({"pic": name, "people": people, "things": things}));
        }
        let text = serde_json::to_string(&truth).unwrap();
        std::fs::write(format!("{dir}/truth-{wide}.json"), text).unwrap();
        println!("quiz {wide}: done");
    }
}

/// A match of AI players of all sorts against each other (LOOK, two of each,
/// the best last) and BOTS bots: kills and deaths of each sort.
fn league(range: f32, sorts: &[Option<Looker>], bots: u32, secs: f32, seed: u64) -> Vec<[f32; 3]> {
    use vimfps_core::rng::Rng;
    let mut r = Room::new(Config {
        seed,
        bots,
        time_limit: secs,
        frag_limit: 1000,
        ..Default::default()
    });
    struct One {
        id: ClientId,
        p: Pilot,
        sort: usize,
        looking: Looking,
        luck: Rng,
    }
    let mut all: Vec<One> = Vec::new();
    let hand_out = |r: &mut Room, all: &mut Vec<One>, new: Option<(ClientId, usize)>| {
        for (to, m) in r.drain() {
            for o in all.iter_mut() {
                if to == Target::All || to == Target::One(o.id) {
                    o.p.recv(m.clone());
                }
            }
            if let (Some((id, sort)), ServerMsg::Welcome { .. }) = (new, &m)
                && to == Target::One(id)
            {
                let w = World::new(m, |map| Arc::new(Field::new(map))).unwrap();
                let mut p = Pilot::new(w, 3, seed ^ (id as u64) << 9);
                p.w.range = range;
                let luck = Rng::new(seed ^ 0x5eed ^ (id as u64) << 20);
                all.push(One {
                    id,
                    p,
                    sort,
                    looking: Looking::default(),
                    luck,
                });
            }
        }
    };
    let count = sorts.len() * 2;
    for k in 0..count {
        // (Not one sort after the other: places are given in turn.)
        let sort = (k + seed as usize) % sorts.len();
        let id = r.join_as("pilot", None, PROTOCOL, false, true).unwrap();
        hand_out(&mut r, &mut all, Some((id, sort)));
    }
    let dt = 1.0 / 60.0;
    for _ in 0..(secs * 60.0) as usize - 30 {
        r.tick(dt);
        hand_out(&mut r, &mut all, None);
        for o in &mut all {
            if let Some(l) = &sorts[o.sort] {
                o.looking.go(l, &mut o.p, &mut o.luck);
            }
            o.p.w.news.clear();
            for m in o.p.tick(dt) {
                r.handle(o.id, m);
            }
        }
    }
    let mut out = vec![[0.0; 3]; sorts.len()];
    for o in &all {
        let v = &mut out[o.sort];
        v[0] += o.p.w.kills as f32;
        v[1] += o.p.w.deaths as f32;
        v[2] += o.p.w.rank.0 as f32 / 2.0;
    }
    out
}

/// How far off hints should reach, so that the better AI player ends up higher:
/// `RANGES=0,20,40 cargo test --release -p vimfps ai_league -- --ignored
/// --nocapture`.
#[test]
#[ignore = "prints numbers"]
fn ai_league() {
    let sorts = lookers("0,8:18:60,4:12:75,1.5:7:90");
    let (seeds, secs, bots) = (one("SEEDS", 8), one("SECS", 180), one("BOTS", 4));
    let ranges = std::env::var("RANGES").unwrap_or("0,10,15,20,25,30,40,250".into());
    for range in ranges.split(',').filter_map(|r| r.parse::<f32>().ok()) {
        let mut all: Vec<Vec<[f32; 3]>> = Vec::new();
        let seeds: Vec<u64> = (0..seeds as u64).map(|s| 300 + s * 13).collect();
        for part in seeds.chunks(4) {
            let hs: Vec<_> = part
                .iter()
                .map(|s| {
                    let (s, sorts) = (*s, sorts.clone());
                    std::thread::spawn(move || league(range, &sorts, bots, secs as f32, s))
                })
                .collect();
            all.extend(hs.into_iter().map(|h| h.join().unwrap()));
        }
        // How often the better of two sorts came out ahead, of all pairs.
        let (mut right, mut pairs) = (0.0, 0.0);
        for m in &all {
            for a in 0..sorts.len() {
                for b in a + 1..sorts.len() {
                    let ahead = m[b][2].partial_cmp(&m[a][2]).unwrap();
                    right += match ahead {
                        std::cmp::Ordering::Less => 1.0,
                        std::cmp::Ordering::Equal => 0.5,
                        _ => 0.0,
                    };
                    pairs += 1.0;
                }
            }
        }
        let mean = |k: usize, i: usize| all.iter().map(|m| m[k][i]).sum::<f32>() / all.len() as f32;
        let line: Vec<String> = (0..sorts.len())
            .map(|k| {
                format!(
                    "{:.1} ({:.1}/{:.1})",
                    mean(k, 2),
                    mean(k, 0) / 2.0,
                    mean(k, 1) / 2.0
                )
            })
            .collect();
        println!(
            "league {range:>4} m: places {}  the better one ahead {:.0}%",
            line.join("  "),
            100.0 * right / pairs
        );
    }
}

/// Whom it has lost it goes to look for where it knew of them last, though not
/// once they have been down; and what it wants of the field it wants in its
/// next life, too.
#[test]
fn it_goes_on_with_what_it_was_told() {
    use super::tools::parse_go;
    use vimfps_core::map::PickupKind;
    let mut r = Room::new(Config {
        seed: 10,
        bots: 16,
        bot_skill: 1,
        ring: false,
        ..Default::default()
    });
    let (id, mut p) = join(&mut r, 5, 7);
    p.w.range = 0.0;
    // Somebody it picks out, and keeps track of while they move on.
    let (mut who, mut there, mut from) = (0, Vec3::ZERO, None);
    for k in 0.. {
        assert!(k < 60 * 20, "nobody to follow");
        turn(&mut r, id, &mut p);
        let Some(first) = from else {
            if let Some(q) = p.w.people.values().find(|q| q.visible) {
                who = q.id;
                // (Nobody can be named whom it never picked out.)
                let known = q.trail.is_some();
                assert_eq!(parse_go(&format!("#{who}"), &p).is_ok(), known);
                from = Some(p.w.whereabouts(q));
                p.order(Orders {
                    go: Go::Hunt(who),
                    fight: Fight::Hold,
                    ..Default::default()
                });
            }
            continue;
        };
        let q = &p.w.people[&who];
        if !q.seen {
            from = None;
            p.order(Orders::default());
            continue;
        }
        there = p.w.whereabouts(q);
        if there.distance(first) > 6.0 {
            break;
        }
    }
    let named = format!("#{who}");
    assert_eq!(parse_go(&named, &p), Ok(Go::Hunt(who)));
    // Out of sight for long: to where they were, without being told where
    // they are; also from another life of its own.
    p.order(Orders::default());
    p.w.now += 60.0;
    for q in p.w.people.values_mut() {
        q.last_seen = None;
    }
    for s in [named.clone(), format!("flank {named}")] {
        let Ok(Go::To(at, label)) = parse_go(&s, &p) else {
            panic!("{s}: {:?}", parse_go(&s, &p));
        };
        assert!(
            at.distance(there) < 3.0 && label == format!("the spot where you last saw {named}")
        );
    }
    assert!(p.w.named.is_empty());
    assert!(p.named(who).unwrap_err().contains("by now"));
    p.w.apply(ServerMsg::Kill {
        killer: id,
        victim: who,
        cause: vimfps_core::protocol::Cause::Gun(Gun::Ar),
        head: false,
        dist: 9.0,
    });
    let e = parse_go(&named, &p).unwrap_err();
    assert!(e.contains(&format!("do not know where {named} is: hints")));
    // Back on the field.
    for (go, then) in [
        (Go::Board(Some(1)), Go::Board(None)),
        (Go::Fetch(PickupKind::Sr), Go::Fetch(PickupKind::Sr)),
        (Go::Fetch(PickupKind::Medkit), Go::Roam),
        (Go::Ring, Go::Ring),
        (Go::Stay, Go::Roam),
        (Go::Hunt(who), Go::Roam),
    ] {
        p.orders.go = go;
        p.recv(ServerMsg::Respawn {
            pos: there,
            yaw: 0.0,
        });
        assert_eq!(p.orders.go, then);
    }
}

/// Reports say whom its body takes on by itself, and what follows a match.
#[test]
fn reports_say_what_is_to_come() {
    let mut r = Room::new(Config {
        bots: 2,
        ..Default::default()
    });
    let (_, mut p) = join(&mut r, 3, 1);
    for (range, free) in [
        (0.0, "fight=free (nobody, until you point at somebody) "),
        (10.0, "fight=free (those near by) "),
        (SIGHT, "fight=free style"),
    ] {
        p.w.range = range;
        assert!(p.orders_text().contains(free), "{}", p.orders_text());
    }
    for (to_lobby, next) in [
        (true, "waits until the host starts"),
        (false, "call leave now"),
    ] {
        p.recv(ServerMsg::MatchEnd {
            ranking: Vec::new(),
            next_in: 8.0,
            to_lobby,
        });
        let text = p.text(&[], false, true);
        assert!(text.starts_with("MATCH OVER, 8 s") && text.contains(next));
    }
}
