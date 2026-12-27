//! Matches of an AI player's body against the bots, with nobody giving orders
//! after the first ones: how well its hands and feet do.

use super::field::Field;
use super::pilot::{Fight, Go, Orders, Pilot, Step, Style};
use super::world::{Kind, World};
use std::collections::BTreeMap;
use std::sync::Arc;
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
    let mut r = Room::new(Config {
        seed,
        bots,
        bot_skill: skill,
        time_limit: secs,
        frag_limit: 1000,
        ..Default::default()
    });
    let (id, mut p) = join(&mut r, level, seed);
    p.order(orders);
    let mut s = Score::default();
    let mut doing = String::new();
    for _ in 0..(secs * 60.0) as usize - 30 {
        turn(&mut r, id, &mut p);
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
        let text = p.text(&[], true);
        for q in p.w.people.values().filter(|q| q.alive) {
            let at = p.w.whereabouts(q);
            let free = [0.3f32, 0.8, 1.2, 1.67, 2.2].iter().any(|h| {
                p.w.field
                    .map
                    .line_of_sight(eye, at + vimfps_core::math::Vec3::new(0.0, *h, 0.0))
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

/// Rounds that land on the dummy 50 m away, of those a player fires at it
/// in three minutes, told `how` again and again. (How many, how many land.)
fn at_the_range(
    level: u8,
    how: impl Fn(ClientId, vimfps_core::math::Vec3) -> Vec<Step>,
) -> [u32; 2] {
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

type How = fn(ClientId, vimfps_core::math::Vec3) -> Vec<Step>;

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
