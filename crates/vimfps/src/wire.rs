//! The short form of what goes out to players, for pages that can read it
//! (`wire` in their `join`; web/js/wire.js is the other end).
//!
//! Hundreds of people in one match are told nearly the same, and nearly the
//! same again a twentieth of a second later. So that is put into one stream
//! for all of them:
//!
//! - of the lists that go out again and again (who is where, the roster, what
//!   lies about) only what has changed since the last time
//! - what goes out at the same moment together, in one piece
//! - all of it packed (raw deflate), once for everybody
//!
//! Nothing is rounded or left out: what comes out at the other end is what
//! the long form says, number by number.
//!
//! A piece is one byte (1: the stream starts here, 0: it goes on) and packed
//! JSON: a list of messages, each as it is in the long form or as
//!
//! ```json
//! {"t": "short", "m": {"t": "snap", ...}, "lists": {"players":
//!   {"set": [{"id": 4, "x": 1.5, "-": ["item"]}], "ids": [1, 4, 7]}}}
//! ```
//!
//! which is the message `m` with its lists: each the one before, with new
//! values in what is `set` ("-": these are gone), and with these `ids` in this
//! order if that is not as it was.

use axum::body::Bytes;
use axum::extract::ws::{Message, Utf8Bytes};
use flate2::{Compress, Compression, FlushCompress};
use serde::ser::{Serialize, SerializeMap, SerializeSeq, Serializer};
use std::collections::HashMap;
use std::sync::Arc;
use vimfps_core::ServerMsg;
use vimfps_core::protocol::{
    AdminOut, AdminPlayer, AdminState, GrenadeState, PickupState, PlayerState, RosterEntry,
    TankState,
};

/// The form this host writes.
pub const WIRE: u32 = 1;

/// How hard it packs: a few hundredths of a millisecond at a time.
const PACK: u32 = 6;

/// What goes into a connection.
#[derive(Clone)]
pub enum Out {
    Text(Utf8Bytes),
    Packed(Bytes),
}

impl From<Out> for Message {
    fn from(out: Out) -> Message {
        match out {
            Out::Text(t) => Message::Text(t),
            Out::Packed(b) => Message::Binary(b),
        }
    }
}

pub fn json<T: Serialize>(v: &T) -> Option<Utf8Bytes> {
    serde_json::to_string(v).ok().map(Utf8Bytes::from)
}

// ------------------------------------------------------------ what changed

/// One of those in a list that goes out again and again.
trait Item: PartialEq {
    fn id(&self) -> u32;

    /// Writes down what is not as it `was`.
    fn changes<M: SerializeMap>(&self, was: Option<&Self>, to: &mut M) -> Result<(), M::Error>;
}

fn nothing<T: Default + PartialEq>(v: &T) -> bool {
    *v == T::default()
}

/// `always`: what every one of them has. `some`: what is left out when there is
/// nothing to say (as in protocol.rs: skip_serializing_if).
macro_rules! items {
    ($($item:ident { always: $($a:ident)*; some: $($s:ident)*; })*) => {$(
        impl Item for $item {
            fn id(&self) -> u32 {
                self.id
            }

            fn changes<M: SerializeMap>(
                &self,
                was: Option<&Self>,
                to: &mut M,
            ) -> Result<(), M::Error> {
                // (One that is missing here does not compile.)
                let $item { id, $($a,)* $($s,)* } = self;
                to.serialize_entry("id", id)?;
                $(if was.is_none_or(|w| w.$a != *$a) {
                    to.serialize_entry(stringify!($a), $a)?;
                })*
                #[allow(unused_mut)]
                let mut gone: Vec<&str> = Vec::new();
                $(if nothing($s) {
                    if was.is_some_and(|w| w.$s != *$s) {
                        gone.push(stringify!($s));
                    }
                } else if was.is_none_or(|w| w.$s != *$s) {
                    to.serialize_entry(stringify!($s), $s)?;
                })*
                if gone.is_empty() {
                    Ok(())
                } else {
                    to.serialize_entry("-", &gone)
                }
            }
        }
    )*};
}

items! {
    PlayerState {
        always: x y z yaw pitch alive sneak ads mv gun;
        some: hp scope item reload heal tank;
    }
    TankState { always: x y z yaw aim pitch hp driver reload; some: ; }
    GrenadeState { always: x y z; some: ; }
    PickupState { always: kind x z; some: ; }
    RosterEntry { always: name kills deaths bot spectator out; some: ai; }
    AdminPlayer {
        always: name bot spectator out alive hp kills deaths x y z yaw pitch sneak ads zoom gun
            tank respawn ping level own_level;
        some: item reload heal ai;
    }
}

/// A list as it is now, by what it was.
struct Changes<'a, T> {
    now: &'a [T],
    was: &'a [T],
}

impl<T> Changes<'_, T> {
    /// (Nothing in it: the message itself says so.)
    fn none(&self) -> bool {
        self.now.is_empty()
    }
}

struct Changed<'a, T>(&'a T, Option<&'a T>);

impl<T: Item> Serialize for Changed<'_, T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(None)?;
        self.0.changes(self.1, &mut m)?;
        m.end()
    }
}

struct Set<'a, T>(&'a Changes<'a, T>, &'a dyn Fn(usize) -> Option<&'a T>);

impl<T: Item> Serialize for Set<'_, T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut all = s.serialize_seq(None)?;
        for (i, now) in self.0.now.iter().enumerate() {
            let was = (self.1)(i);
            if was != Some(now) {
                all.serialize_element(&Changed(now, was))?;
            }
        }
        all.end()
    }
}

impl<T: Item> Serialize for Changes<'_, T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let Changes { now, was } = self;
        let mut m = s.serialize_map(None)?;
        if now.iter().map(T::id).eq(was.iter().map(T::id)) {
            m.serialize_entry("set", &Set(self, &|i| was.get(i)))?;
        } else {
            let by_id: HashMap<u32, &T> = was.iter().map(|w| (w.id(), w)).collect();
            let before = |i: usize| by_id.get(&now[i].id()).copied();
            m.serialize_entry("set", &Set(self, &before))?;
            m.serialize_entry("ids", &now.iter().map(T::id).collect::<Vec<_>>())?;
        }
        m.end()
    }
}

/// The lists of a message, by the names they have there.
#[derive(serde::Serialize)]
#[serde(bound = "P: Item")]
struct Lists<'a, P: Item> {
    #[serde(skip_serializing_if = "Changes::none")]
    players: Changes<'a, P>,
    #[serde(skip_serializing_if = "Changes::none")]
    list: Changes<'a, PickupState>,
    #[serde(skip_serializing_if = "Changes::none")]
    grenades: Changes<'a, GrenadeState>,
    #[serde(skip_serializing_if = "Changes::none")]
    tanks: Changes<'a, TankState>,
}

#[derive(serde::Serialize)]
#[serde(bound = "M: Serialize, P: Item")]
struct Short<'a, M, P: Item> {
    t: &'static str,
    m: &'a M,
    lists: Lists<'a, P>,
}

fn of<T>(now: &[T]) -> Changes<'_, T> {
    Changes { now, was: &[] }
}

fn short<M: Serialize, P: Item>(m: &M, lists: Lists<P>) -> Option<String> {
    let t = "short";
    serde_json::to_string(&Short { t, m, lists }).ok()
}

// ------------------------------------------------------------ the stream

/// What many are told alike, on its way to all of them.
pub struct Stream {
    pack: Compress,
    /// Said, and not sent yet.
    words: Vec<u8>,
    /// Nothing of it has been sent since it started.
    fresh: bool,
    /// What was said last of what goes out again and again.
    snap: Option<Arc<ServerMsg>>,
    roster: Option<Arc<ServerMsg>>,
    pickups: Option<Arc<ServerMsg>>,
    admin: Option<Box<AdminState>>,
}

impl Default for Stream {
    fn default() -> Stream {
        Stream {
            pack: Compress::new(Compression::new(PACK), false),
            words: Vec::new(),
            fresh: true,
            snap: None,
            roster: None,
            pickups: None,
            admin: None,
        }
    }
}

impl Stream {
    /// Starts over: somebody new listens, who knows nothing of what was said.
    /// (Who listened before starts over, too.)
    pub fn restart(&mut self) {
        self.pack.reset();
        self.words.clear();
        self.fresh = true;
        (self.snap, self.roster, self.pickups, self.admin) = (None, None, None, None);
    }

    fn say(&mut self, json: &str) {
        self.words
            .push(if self.words.is_empty() { b'[' } else { b',' });
        self.words.extend_from_slice(json.as_bytes());
    }

    /// The next message. `long`: the long form, for those that have no other.
    pub fn tell(&mut self, m: &Arc<ServerMsg>, long: impl FnOnce() -> Option<Utf8Bytes>) {
        let said = match &**m {
            ServerMsg::Snap {
                players,
                grenades,
                tanks,
                ..
            } => {
                let mut bare = (**m).clone();
                if let ServerMsg::Snap {
                    players,
                    grenades,
                    me,
                    tanks,
                    ..
                } = &mut bare
                {
                    (*players, *me) = (Arc::new([]), None);
                    grenades.clear();
                    tanks.clear();
                }
                let mut lists = Lists {
                    players: of(players),
                    list: of(&[]),
                    grenades: of(grenades),
                    tanks: of(tanks),
                };
                if let Some(ServerMsg::Snap {
                    players,
                    grenades,
                    tanks,
                    ..
                }) = self.snap.as_deref()
                {
                    lists.players.was = players;
                    lists.grenades.was = grenades;
                    lists.tanks.was = tanks;
                }
                let said = short(&bare, lists);
                self.snap = Some(m.clone());
                said
            }
            ServerMsg::Roster { players } => {
                let mut lists = Lists {
                    players: of(players),
                    list: of(&[]),
                    grenades: of(&[]),
                    tanks: of(&[]),
                };
                if let Some(ServerMsg::Roster { players }) = self.roster.as_deref() {
                    lists.players.was = players;
                }
                let players = Vec::new();
                let said = short(&ServerMsg::Roster { players }, lists);
                self.roster = Some(m.clone());
                said
            }
            ServerMsg::Pickups { list } => {
                let mut lists = Lists::<PlayerState> {
                    players: of(&[]),
                    list: of(list),
                    grenades: of(&[]),
                    tanks: of(&[]),
                };
                if let Some(ServerMsg::Pickups { list }) = self.pickups.as_deref() {
                    lists.list.was = list;
                }
                let list = Vec::new();
                let said = short(&ServerMsg::Pickups { list }, lists);
                self.pickups = Some(m.clone());
                said
            }
            _ => {
                if let Some(text) = long() {
                    self.say(&text);
                }
                return;
            }
        };
        if let Some(text) = said {
            self.say(&text);
        }
    }

    /// The same of the whole state, for admins.
    pub fn tell_state(&mut self, state: Box<AdminState>) {
        let mut all = state;
        let players = std::mem::take(&mut all.players);
        let grenades = std::mem::take(&mut all.grenades);
        let tanks = std::mem::take(&mut all.tanks);
        let mut lists = Lists {
            players: of(&players),
            list: of(&[]),
            grenades: of(&grenades),
            tanks: of(&tanks),
        };
        if let Some(was) = &self.admin {
            lists.players.was = &was.players;
            lists.grenades.was = &was.grenades;
            lists.tanks.was = &was.tanks;
        }
        let m = AdminOut::AdminState { state: all };
        let said = short(&m, lists);
        if let AdminOut::AdminState { mut state } = m {
            (state.players, state.grenades, state.tanks) = (players, grenades, tanks);
            self.admin = Some(state);
        }
        if let Some(text) = said {
            self.say(&text);
        }
    }

    /// All that was said since the last time, in one piece. None: nothing.
    pub fn take(&mut self) -> Option<Out> {
        if self.words.is_empty() {
            return None;
        }
        self.words.push(b']');
        let mut out = vec![self.fresh as u8];
        self.fresh = false;
        let start = self.pack.total_in();
        loop {
            out.reserve(self.words.len() / 4 + 64);
            let done = (self.pack.total_in() - start) as usize;
            // (In memory, and the stream never ends: this does not fail.)
            let _ = self
                .pack
                .compress_vec(&self.words[done..], &mut out, FlushCompress::Sync);
            let done = (self.pack.total_in() - start) as usize;
            if done == self.words.len() && out.len() < out.capacity() {
                break;
            }
        }
        self.words.clear();
        Some(Out::Packed(out.into()))
    }
}

/// The other end, as web/js/wire.js has it.
#[cfg(test)]
pub mod other_end {
    use super::*;
    use flate2::{Decompress, FlushDecompress};
    use serde_json::Value;

    pub struct Reader {
        unpack: Decompress,
        /// The lists of the last message of each kind.
        lists: HashMap<String, HashMap<String, Vec<Value>>>,
        me: Value,
    }

    impl Default for Reader {
        fn default() -> Reader {
            Reader {
                unpack: Decompress::new(false),
                lists: HashMap::new(),
                me: Value::Null,
            }
        }
    }

    impl Reader {
        pub fn read(&mut self, out: Out) -> Vec<Value> {
            let b = match out {
                Out::Text(t) => {
                    let m: Value = serde_json::from_str(&t).unwrap();
                    if m["t"] == "me" {
                        self.me = m["me"].clone();
                        return Vec::new();
                    }
                    return vec![m];
                }
                Out::Packed(b) => b,
            };
            if b[0] == 1 {
                self.unpack.reset(false);
                self.lists.clear();
            }
            let (mut text, start) = (Vec::new(), self.unpack.total_in());
            loop {
                text.reserve(1 << 16);
                let done = (self.unpack.total_in() - start) as usize;
                let (from, room) = (&b[1 + done..], text.len());
                let sync = FlushDecompress::Sync;
                self.unpack.decompress_vec(from, &mut text, sync).unwrap();
                if from.is_empty() && text.len() == room {
                    break;
                }
            }
            let all: Vec<Value> = serde_json::from_slice(&text).unwrap();
            all.into_iter().map(|m| self.long(m)).collect()
        }

        fn long(&mut self, mut said: Value) -> Value {
            if said["t"] != "short" {
                return said;
            }
            let mut m = said["m"].take();
            let kind = m["t"].as_str().unwrap().to_string();
            let was = self.lists.remove(&kind).unwrap_or_default();
            let mut lists = HashMap::new();
            for (name, l) in said["lists"].as_object().unwrap() {
                let before = was.get(name).cloned().unwrap_or_default();
                let order: Vec<Value> = match l["ids"].as_array() {
                    Some(ids) => ids.clone(),
                    None => before.iter().map(|o| o["id"].clone()).collect(),
                };
                let mut all: HashMap<u64, Value> = before
                    .into_iter()
                    .map(|o| (o["id"].as_u64().unwrap(), o))
                    .collect();
                for set in l["set"].as_array().unwrap() {
                    let id = set["id"].as_u64().unwrap();
                    let o = all.entry(id).or_insert_with(|| serde_json::json!({}));
                    for (k, v) in set.as_object().unwrap() {
                        o[k] = v.clone();
                    }
                    let o = o.as_object_mut().unwrap();
                    for k in o
                        .remove("-")
                        .into_iter()
                        .flat_map(|g| g.as_array().cloned().unwrap())
                    {
                        o.remove(k.as_str().unwrap()).unwrap();
                    }
                }
                let now: Vec<Value> = order
                    .iter()
                    .map(|id| all[&id.as_u64().unwrap()].clone())
                    .collect();
                m[name] = Value::from(now.clone());
                lists.insert(name.clone(), now);
            }
            self.lists.insert(kind.clone(), lists);
            if kind == "snap" && m["watching"] == false {
                m["me"] = self.me.clone();
            }
            m
        }
    }
}
