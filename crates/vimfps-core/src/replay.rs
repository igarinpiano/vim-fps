//! Replays: a whole match written down as it happened, tick by tick, to be
//! seen again from anywhere (web/js/replay.js reads it).
//!
//! What everybody did is written down, not what they pressed: the same
//! presses come to another match on another machine (its sines differ in the
//! last digit), and a few seconds later nobody is where they were.
//!
//! A file is `MAGIC`, then parts: a byte for what it is, its length (u32,
//! little end first) and its content, gzipped by whoever writes it. A reader
//! passes over parts it does not know.
//!
//! - `HEADER`: JSON. The welcome of the match (map, rules, the guns' numbers)
//!   and how the states are laid out (`layout`): a file explains itself, so
//!   that what is added later does not make the old ones unreadable.
//! - for every `BLOCK_MS`: `EVENTS` (JSON: what is said, who fell, who is in
//!   it, what lies about) and then `STATES`. Each such pair can be read on
//!   its own.
//! - `END`: JSON, when it came to an end properly.

use crate::protocol::{GrenadeState, PickupState, PlayerState, RingState, RosterEntry, TankState};
use crate::weapons::Inventory;
use crate::{ServerMsg, math::Vec3};
use serde_json::{Value, json};
use std::collections::HashMap;

pub const MAGIC: &[u8; 8] = b"VFREPLAY";
pub const FORMAT: u32 = 1;
pub const HEADER: u8 = 1;
pub const EVENTS: u8 = 2;
pub const STATES: u8 = 3;
pub const END: u8 = 9;
/// How much of the match is in one block (ms).
pub const BLOCK_MS: u32 = 5000;

/// A number that is not there.
const NONE: i64 = 10_000_000;

/// One moment of a match: all there is to see of it.
#[derive(Debug, Clone, PartialEq)]
pub struct Moment {
    pub left: f32,
    pub intermission: Option<f32>,
    pub players: Vec<(PlayerState, Inventory)>,
    pub tanks: Vec<TankState>,
    pub grenades: Vec<GrenadeState>,
    pub ring: Option<RingState>,
}

/// How one kind of thing is laid out: its numbers, each with what it is
/// multiplied by to be a whole one, and the groups of what is no number.
struct Kind {
    name: &'static str,
    cols: &'static [(&'static str, f64)],
    words: &'static [&'static [&'static str]],
}

const MATCH: Kind = Kind {
    name: "match",
    cols: &[
        ("left", 1.0),
        ("intermission", 1.0),
        ("ring.x", 100.0),
        ("ring.z", 100.0),
        ("ring.r", 100.0),
        ("ring.nx", 100.0),
        ("ring.nz", 100.0),
        ("ring.nr", 100.0),
        ("ring.t", 1.0),
        ("ring.dps", 100.0),
        ("ring.stage", 1.0),
    ],
    words: &[&["ring.shrinking"]],
};
const PLAYERS: Kind = Kind {
    name: "players",
    cols: &[
        ("x", 100.0),
        ("y", 100.0),
        ("z", 100.0),
        ("yaw", 10_000.0),
        ("pitch", 10_000.0),
        ("hp", 1.0),
        ("reload", 100.0),
        ("heal", 100.0),
    ],
    words: &[
        &[
            "alive", "sneak", "ads", "mv", "gun", "scope", "item", "tank",
        ],
        &["inv"],
    ],
};
const TANKS: Kind = Kind {
    name: "tanks",
    cols: &[
        ("x", 100.0),
        ("y", 100.0),
        ("z", 100.0),
        ("yaw", 10_000.0),
        ("aim", 10_000.0),
        ("pitch", 10_000.0),
        ("hp", 1.0),
        ("reload", 100.0),
    ],
    words: &[&["driver"]],
};
const GRENADES: Kind = Kind {
    name: "grenades",
    cols: &[("x", 100.0), ("y", 100.0), ("z", 100.0)],
    words: &[],
};
const KINDS: [Kind; 4] = [MATCH, PLAYERS, TANKS, GRENADES];

const SHOT: Kind = Kind {
    name: "shot",
    cols: &[
        ("id", 1.0),
        ("from.x", 100.0),
        ("from.y", 100.0),
        ("from.z", 100.0),
        ("to.x", 100.0),
        ("to.y", 100.0),
        ("to.z", 100.0),
        ("vel.x", 100.0),
        ("vel.y", 100.0),
        ("vel.z", 100.0),
    ],
    words: &[&["gun"]],
};
const HIT: Kind = Kind {
    name: "hit",
    cols: &[
        ("attacker", 1.0),
        ("victim", 1.0),
        ("dmg", 100.0),
        ("from.x", 100.0),
        ("from.y", 100.0),
        ("from.z", 100.0),
    ],
    words: &[&["head"]],
};
const TABLES: [Kind; 2] = [SHOT, HIT];

/// How the states are laid out, for the header.
pub fn layout() -> Value {
    let told = |k: &Kind| json!({"name": k.name, "cols": k.cols, "words": k.words});
    json!({
        "none": NONE,
        "kinds": KINDS.iter().map(told).collect::<Vec<_>>(),
        "tables": TABLES.iter().map(told).collect::<Vec<_>>(),
    })
}

/// One thing at one moment: its numbers, and its words by their place in the
/// block's list.
struct Row {
    id: u32,
    nums: Vec<i64>,
    words: Vec<usize>,
}

/// So many ms of a match.
pub struct Block {
    from: u32,
    times: Vec<u32>,
    /// By kind and moment.
    rows: [Vec<Vec<Row>>; 4],
    /// By table: when, and what.
    tables: [Vec<(u32, Row)>; 2],
    events: Vec<Value>,
    words: Vec<String>,
    known: HashMap<String, usize>,
}

/// A block, ready to be gzipped.
pub struct Packed {
    pub events: Vec<u8>,
    pub states: Vec<u8>,
}

/// The lists that are told whole each time they change: written down whole
/// at the start of a block, and as what is new or gone after that.
#[derive(Default)]
pub struct Lists {
    roster: Vec<RosterEntry>,
    pickups: Vec<PickupState>,
}

impl Lists {
    pub fn new(roster: Vec<RosterEntry>, pickups: Vec<PickupState>) -> Lists {
        Lists { roster, pickups }
    }
}

fn at(v: Vec3) -> [Option<f32>; 3] {
    [Some(v.x), Some(v.y), Some(v.z)]
}

/// (Whole ones first: 0.29 * 100 must not come to 28.)
fn whole(kind: &Kind, nums: &[Option<f32>]) -> Vec<i64> {
    let scaled = |(v, (_, by)): (&Option<f32>, &(&str, f64))| {
        v.filter(|v| v.is_finite())
            .map_or(NONE, |v| (f64::from(v) * by).round() as i64)
    };
    nums.iter().zip(kind.cols).map(scaled).collect()
}

/// What of `new` was not so in `old`, and the ids of what is no more.
fn changes<T: PartialEq + serde::Serialize>(
    old: &[T],
    new: &[T],
    id: fn(&T) -> u32,
) -> (Vec<Value>, Vec<u32>) {
    let was: HashMap<u32, &T> = old.iter().map(|x| (id(x), x)).collect();
    let is: HashMap<u32, &T> = new.iter().map(|x| (id(x), x)).collect();
    let fresh = new.iter().filter(|x| was.get(&id(x)) != Some(x));
    let gone = old.iter().map(id).filter(|i| !is.contains_key(i));
    (
        fresh
            .map(|x| serde_json::to_value(x).unwrap_or_default())
            .collect(),
        gone.collect(),
    )
}

impl Block {
    /// The block that begins at `from` (ms), with the lists as they are.
    pub fn new(from: u32, lists: &Lists) -> Block {
        Block {
            from,
            times: Vec::new(),
            rows: Default::default(),
            tables: Default::default(),
            events: vec![
                json!([from, {"t": "roster", "players": lists.roster}]),
                json!([from, {"t": "pickups", "list": lists.pickups}]),
            ],
            words: Vec::new(),
            known: HashMap::new(),
        }
    }

    /// Whether what happens at `at` (ms) goes into the next one.
    pub fn full(&self, at: u32) -> bool {
        at >= self.from + BLOCK_MS
    }

    fn word(&mut self, v: &Value) -> usize {
        let s = v.to_string();
        if let Some(i) = self.known.get(&s) {
            return *i;
        }
        self.words.push(s.clone());
        self.known.insert(s, self.words.len() - 1);
        self.words.len() - 1
    }

    fn row(&mut self, kind: &Kind, id: u32, nums: &[Option<f32>], words: &[Value]) -> Row {
        debug_assert_eq!(nums.len(), kind.cols.len());
        debug_assert_eq!(words.len(), kind.words.len());
        Row {
            id,
            nums: whole(kind, nums),
            words: words.iter().map(|w| self.word(w)).collect(),
        }
    }

    /// How everything is at `at` (ms).
    pub fn see(&mut self, at: u32, m: &Moment) {
        self.times.push(at);
        let r = m.ring.as_ref();
        let ring = [
            r.map(|r| r.x),
            r.map(|r| r.z),
            r.map(|r| r.r),
            r.map(|r| r.nx),
            r.map(|r| r.nz),
            r.map(|r| r.nr),
            r.map(|r| r.t),
            r.map(|r| r.dps),
            r.map(|r| r.stage as f32),
        ];
        let nums = [&[Some(m.left), m.intermission][..], &ring].concat();
        let one = self.row(&MATCH, 0, &nums, &[json!([r.map(|r| r.shrinking)])]);
        self.rows[0].push(vec![one]);
        let mut all = Vec::with_capacity(m.players.len());
        for (p, inv) in &m.players {
            let nums = [
                Some(p.x),
                Some(p.y),
                Some(p.z),
                Some(p.yaw),
                Some(p.pitch),
                p.hp,
                p.reload,
                p.heal,
            ];
            let is = json!([
                p.alive, p.sneak, p.ads, p.mv, p.gun, p.scope, p.item, p.tank
            ]);
            all.push(self.row(&PLAYERS, p.id, &nums, &[is, json!([inv])]));
        }
        self.rows[1].push(all);
        let mut all = Vec::with_capacity(m.tanks.len());
        for t in &m.tanks {
            let nums = [t.x, t.y, t.z, t.yaw, t.aim, t.pitch, t.hp, t.reload].map(Some);
            all.push(self.row(&TANKS, t.id, &nums, &[json!([t.driver])]));
        }
        self.rows[2].push(all);
        let mut all = Vec::with_capacity(m.grenades.len());
        for g in &m.grenades {
            all.push(self.row(&GRENADES, g.id, &[g.x, g.y, g.z].map(Some), &[]));
        }
        self.rows[3].push(all);
    }

    /// Something that was told to everybody (or to those who watch) at `at`.
    pub fn tell(&mut self, at_ms: u32, msg: ServerMsg, lists: &mut Lists) {
        match msg {
            ServerMsg::Shot {
                id,
                from,
                to,
                vel,
                gun,
            } => {
                let nums = [&[Some(id as f32)][..], &at(from), &at(to), &at(vel)].concat();
                let row = self.row(&SHOT, 0, &nums, &[json!([gun])]);
                self.tables[0].push((at_ms, row));
            }
            ServerMsg::Hit {
                attacker,
                victim,
                head,
                dmg,
                from,
            } => {
                let who = [Some(attacker as f32), Some(victim as f32), Some(dmg)];
                let nums = [&who[..], &at(from)].concat();
                let row = self.row(&HIT, 0, &nums, &[json!([head])]);
                self.tables[1].push((at_ms, row));
            }
            ServerMsg::Roster { players } => {
                let (new, gone) = changes(&lists.roster, &players, |p| p.id);
                // (The order is the ranking's.)
                let order: Vec<u32> = players.iter().map(|p| p.id).collect();
                lists.roster = players;
                self.events.push(
                    json!([at_ms, {"t": "roster+", "new": new, "gone": gone, "order": order}]),
                );
            }
            ServerMsg::Pickups { list } => {
                let (new, gone) = changes(&lists.pickups, &list, |p| p.id);
                lists.pickups = list;
                self.events
                    .push(json!([at_ms, {"t": "pickups+", "new": new, "gone": gone}]));
            }
            // What is for one alone, or not of the match.
            ServerMsg::Welcome { .. }
            | ServerMsg::Shared { .. }
            | ServerMsg::Error { .. }
            | ServerMsg::Snap { .. }
            | ServerMsg::Respawn { .. }
            | ServerMsg::Item { .. }
            | ServerMsg::Pong { .. } => {}
            m => self.events.push(json!([at_ms, m])),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.times.is_empty()
    }

    /// The states: whole numbers, column by column, each as the change of
    /// its change (of those who go on as they did nothing is left but zeros).
    pub fn pack(&self) -> Packed {
        let mut out = Nums::default();
        out.put(self.times.len() as i64);
        out.bends(
            self.times
                .iter()
                .map(|t| i64::from(*t) - i64::from(self.from)),
        );
        for (rows, kind) in self.rows.iter().zip(&KINDS) {
            // Who is there at all, and when.
            let mut ids: Vec<u32> = rows.iter().flatten().map(|r| r.id).collect();
            ids.sort_unstable();
            ids.dedup();
            let mut of: HashMap<u32, Vec<Option<&Row>>> =
                ids.iter().map(|id| (*id, vec![None; rows.len()])).collect();
            for (i, now) in rows.iter().enumerate() {
                for r in now {
                    if let Some(v) = of.get_mut(&r.id) {
                        v[i] = Some(r);
                    }
                }
            }
            out.put(ids.len() as i64);
            for id in &ids {
                out.put(i64::from(*id));
                let line = &of[id];
                let there = line.first().is_some_and(Option::is_some);
                out.put(i64::from(there));
                out.runs(line.iter().map(|r| usize::from(r.is_some())), false);
                let here: Vec<&Row> = line.iter().flatten().copied().collect();
                for c in 0..kind.cols.len() {
                    out.bends(here.iter().map(|r| r.nums[c]));
                }
                for g in 0..kind.words.len() {
                    out.runs(here.iter().map(|r| r.words[g]), true);
                }
            }
        }
        for (rows, kind) in self.tables.iter().zip(&TABLES) {
            out.put(rows.len() as i64);
            out.steps(
                rows.iter()
                    .map(|(t, _)| i64::from(*t) - i64::from(self.from)),
            );
            for c in 0..kind.cols.len() {
                out.steps(rows.iter().map(|(_, r)| r.nums[c]));
            }
            for g in 0..kind.words.len() {
                out.runs(rows.iter().map(|(_, r)| r.words[g]), true);
            }
        }
        let mut states = (out.0.len() as u32).to_le_bytes().to_vec();
        states.extend(out.0);
        states.extend(format!("[{}]", self.words.join(",")).bytes());
        let to = self.times.last().copied().unwrap_or(self.from);
        let events = json!({"from": self.from, "to": to, "events": self.events});
        Packed {
            events: events.to_string().into_bytes(),
            states,
        }
    }
}

/// Whole numbers, the small ones in few bytes.
#[derive(Default)]
struct Nums(Vec<u8>);

impl Nums {
    /// (0, -1, 1, -2, 2 ... as 0, 1, 2, 3, 4 ..., 7 bits to a byte.)
    fn put(&mut self, v: i64) {
        let mut z = ((v << 1) ^ (v >> 63)) as u64;
        while z >= 128 {
            self.0.push((z & 127) as u8 | 128);
            z >>= 7;
        }
        self.0.push(z as u8);
    }

    /// Each as what it differs by from the one before.
    fn steps(&mut self, all: impl Iterator<Item = i64>) {
        let mut was = 0;
        for v in all {
            self.put(v - was);
            was = v;
        }
    }

    /// Each as what it differs by from going on as before.
    fn bends(&mut self, all: impl Iterator<Item = i64>) {
        let (mut was, mut step) = (0, 0);
        for v in all {
            self.put(v - was - step);
            step = v - was;
            was = v;
        }
    }

    /// How long each lasts, `named`: and which it is.
    fn runs(&mut self, all: impl Iterator<Item = usize>, named: bool) {
        let mut now: Option<(usize, i64)> = None;
        for v in all {
            match &mut now {
                Some((is, n)) if *is == v => *n += 1,
                _ => {
                    if let Some(done) = now {
                        self.run(done, named);
                    }
                    now = Some((v, 1));
                }
            }
        }
        if let Some(done) = now {
            self.run(done, named);
        }
    }

    fn run(&mut self, (is, n): (usize, i64), named: bool) {
        if named {
            self.put(is as i64);
        }
        self.put(n);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Config, Room, Target};

    /// The numbers again, as web/js/replay.js reads them.
    struct Reader<'a>(&'a [u8]);

    impl Reader<'_> {
        fn get(&mut self) -> i64 {
            let (mut z, mut by) = (0u64, 0);
            loop {
                let b = self.0[0];
                self.0 = &self.0[1..];
                z |= u64::from(b & 127) << by;
                by += 7;
                if b & 128 == 0 {
                    return (z >> 1) as i64 ^ -((z & 1) as i64);
                }
            }
        }

        fn steps(&mut self, n: usize) -> Vec<i64> {
            let mut v = 0;
            (0..n)
                .map(|_| {
                    v += self.get();
                    v
                })
                .collect()
        }

        fn bends(&mut self, n: usize) -> Vec<i64> {
            let (mut v, mut step) = (0, 0);
            (0..n)
                .map(|_| {
                    step += self.get();
                    v += step;
                    v
                })
                .collect()
        }

        fn runs(&mut self, n: usize) -> Vec<usize> {
            let mut out = Vec::new();
            while out.len() < n {
                let v = self.get() as usize;
                out.extend(std::iter::repeat_n(v, self.get() as usize));
            }
            out
        }
    }

    /// (When, kind, id, numbers, words) of everything in a block's states.
    type Seen = (i64, &'static str, u32, Vec<i64>, Vec<String>);

    fn unpack(states: &[u8], from: u32) -> (Vec<Seen>, usize) {
        let len = u32::from_le_bytes(states[..4].try_into().unwrap()) as usize;
        let words: Vec<Value> = serde_json::from_slice(&states[4 + len..]).unwrap();
        let mut r = Reader(&states[4..4 + len]);
        let count = r.get() as usize;
        let times = r.bends(count);
        let mut out = Vec::new();
        for kind in &KINDS {
            for _ in 0..r.get() {
                let id = r.get() as u32;
                let mut there = r.get() == 1;
                let mut when = Vec::new();
                let mut i = 0;
                while i < count {
                    let n = r.get() as usize;
                    if there {
                        when.extend(i..i + n);
                    }
                    i += n;
                    there = !there;
                }
                let cols: Vec<_> = kind.cols.iter().map(|_| r.bends(when.len())).collect();
                let said: Vec<_> = kind.words.iter().map(|_| r.runs(when.len())).collect();
                for (k, i) in when.iter().enumerate() {
                    out.push((
                        times[*i] + i64::from(from),
                        kind.name,
                        id,
                        cols.iter().map(|c| c[k]).collect(),
                        said.iter().map(|s| words[s[k]].to_string()).collect(),
                    ));
                }
            }
        }
        let mut told = 0;
        for kind in &TABLES {
            let n = r.get() as usize;
            told += n;
            r.steps(n);
            for _ in kind.cols {
                r.steps(n);
            }
            for _ in kind.words {
                r.runs(n);
            }
        }
        assert!(r.0.is_empty(), "all of it is read");
        (out, told)
    }

    #[test]
    fn numbers_come_back() {
        let all = [0, 1, -1, 63, -64, 64, 5_000, -70_000, NONE, -NONE, 1 << 40];
        let mut n = Nums::default();
        n.steps(all.into_iter());
        n.bends(all.into_iter());
        n.runs([4, 4, 4, 0, 9, 9].into_iter(), true);
        let mut r = Reader(&n.0);
        assert_eq!(r.steps(all.len()), all);
        assert_eq!(r.bends(all.len()), all);
        assert_eq!(r.runs(6), [4, 4, 4, 0, 9, 9]);
        assert!(r.0.is_empty());
        // Whoever stands still, or walks on, takes a byte a time (all the
        // same one): the first two say where and how.
        let mut n = Nums::default();
        n.bends((0..300).map(|i| 700 + 8 * i));
        assert_eq!(n.0.len(), 2 + 2 + 298);
        assert!(n.0[4..].iter().all(|b| *b == 0));
    }

    /// A match of 24 s, block by block, against what was there at each tick.
    #[test]
    fn everything_comes_back() {
        let mut room = Room::new(Config {
            seed: 9,
            bots: 14,
            bot_skill: 4,
            ..Default::default()
        });
        let mut lists = Lists::new(room.roster(), room.lying());
        let mut block = Block::new(0, &lists);
        let (mut there, mut shots) = (Vec::new(), 0);
        let (mut back, mut told, mut blocks) = (Vec::new(), 0, 0);
        let mut close = |b: &Block, from: u32| {
            let p = b.pack();
            let (seen, n) = unpack(&p.states, from);
            back.extend(seen);
            told += n;
            blocks += 1;
            let e: Value = serde_json::from_slice(&p.events).unwrap();
            assert_eq!(e["from"], from);
            assert_eq!(e["events"][0][1]["t"], "roster");
            assert_eq!(e["events"][1][1]["t"], "pickups");
        };
        let mut from = 0;
        for i in 1..=24 * 60 {
            room.tick(1.0 / 60.0);
            let at = i * 1000 / 60;
            if block.full(at) {
                close(&block, from);
                from = at;
                block = Block::new(at, &lists);
            }
            for (to, m) in room.drain() {
                if !matches!(to, Target::One(_)) {
                    shots +=
                        usize::from(matches!(m, ServerMsg::Shot { .. } | ServerMsg::Hit { .. }));
                    block.tell(at, m, &mut lists);
                }
            }
            let m = room.moment();
            block.see(at, &m);
            let t = i64::from(at);
            for (p, inv) in &m.players {
                let nums = [
                    Some(p.x),
                    Some(p.y),
                    Some(p.z),
                    Some(p.yaw),
                    Some(p.pitch),
                    p.hp,
                    p.reload,
                    p.heal,
                ];
                let is = json!([
                    p.alive, p.sneak, p.ads, p.mv, p.gun, p.scope, p.item, p.tank
                ]);
                let words = vec![is.to_string(), json!([inv]).to_string()];
                there.push((t, "players", p.id, whole(&PLAYERS, &nums), words));
            }
            for k in &m.tanks {
                let nums = [k.x, k.y, k.z, k.yaw, k.aim, k.pitch, k.hp, k.reload].map(Some);
                let words = vec![json!([k.driver]).to_string()];
                there.push((t, "tanks", k.id, whole(&TANKS, &nums), words));
            }
            for g in &m.grenades {
                let nums = whole(&GRENADES, &[g.x, g.y, g.z].map(Some));
                there.push((t, "grenades", g.id, nums, Vec::new()));
            }
        }
        close(&block, from);
        assert_eq!(blocks, 5);
        assert!(shots > 100, "a fight: {shots}");
        assert_eq!(told, shots);
        back.retain(|s| s.1 != "match");
        back.sort();
        there.sort();
        assert_eq!(back.len(), there.len());
        assert!(back == there, "every one of them as it was");
    }

    #[test]
    fn lists_are_told_as_changes() {
        let one = |id, kills| RosterEntry {
            id,
            name: format!("p{id}"),
            kills,
            deaths: 0,
            bot: false,
            spectator: false,
            out: false,
            ai: false,
        };
        let mut lists = Lists::new(vec![one(1, 0), one(2, 0), one(3, 0)], Vec::new());
        let mut b = Block::new(0, &lists);
        let players = vec![one(3, 1), one(1, 0), one(4, 0)];
        b.tell(40, ServerMsg::Roster { players }, &mut lists);
        let e: Value = serde_json::from_slice(&b.pack().events).unwrap();
        let m = &e["events"][2];
        assert_eq!(m[0], 40);
        assert_eq!(m[1]["order"], json!([3, 1, 4]));
        assert_eq!(m[1]["gone"], json!([2]));
        assert_eq!(m[1]["new"].as_array().unwrap().len(), 2);
        assert_eq!(lists.roster.len(), 3);
    }
}
