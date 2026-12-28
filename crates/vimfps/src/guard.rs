//! Who may knock, and how often: guesses at a password or a key, joins of AI
//! players, connections that have not said who they are. All of it is counted
//! by where somebody comes from, so that whoever guesses or floods shuts out
//! nobody but themselves.

use axum::http::HeaderMap;
use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv6Addr};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Somebody at the door, as far as one can tell.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Visitor {
    pub ip: IpAddr,
    /// They are on this machine, or came through something on it (the port
    /// forwarding of Codespaces, an SSH tunnel): `ip` is what that says, if it
    /// says anything, and may be made up.
    unsure: bool,
}

impl Visitor {
    /// Behind `--tunnel` every connection comes from this machine; the real
    /// address is in CF-Connecting-IP. Headers count only from this machine
    /// (on the LAN anyone could send them).
    pub fn new(peer: IpAddr, headers: &HeaderMap, tunnel: bool) -> Visitor {
        let peer = peer.to_canonical();
        // (Each forwarder adds its own word at the end.)
        let told = |name: &str| {
            let v = headers.get(name)?.to_str().ok()?;
            let ip = v.rsplit(',').next()?.trim().parse::<IpAddr>().ok()?;
            Some(ip.to_canonical())
        };
        if !peer.is_loopback() {
            return Visitor {
                ip: peer,
                unsure: false,
            };
        }
        if tunnel && let Some(ip) = told("cf-connecting-ip") {
            return Visitor { ip, unsure: false };
        }
        Visitor {
            ip: told("x-forwarded-for").unwrap_or(peer),
            unsure: true,
        }
    }

    /// What it is counted under.
    fn places(&self) -> Vec<Place> {
        let mut out = Vec::with_capacity(4);
        match self.ip {
            ip if ip.is_loopback() => {}
            IpAddr::V4(_) => out.push(Place::One(self.ip)),
            IpAddr::V6(v6) => {
                let s = v6.segments();
                let net = Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0);
                out.push(Place::One(net.into()));
                out.push(Place::Area([s[0], s[1], s[2]]));
            }
        }
        if self.unsure {
            out.push(Place::Through);
        }
        out.push(Place::All);
        out
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Place {
    /// An address; of IPv6 a /64, for one line has as many as it likes.
    One(IpAddr),
    /// An IPv6 /48: neighbours, or one who has it all.
    Area([u16; 3]),
    /// Everybody who came through something on this machine.
    Through,
    All,
}

/// How many are fine of each.
#[derive(Clone, Copy)]
struct Most {
    one: u32,
    area: u32,
    through: u32,
    all: u32,
}

impl Most {
    fn of(&self, p: Place) -> u32 {
        match p {
            Place::One(_) => self.one,
            Place::Area(_) => self.area,
            Place::Through => self.through,
            Place::All => self.all,
        }
    }
}

/// So many a minute, and so many at once.
struct Tally {
    most: Most,
    by: Mutex<HashMap<Place, (f32, Instant)>>,
}

impl Tally {
    fn new(most: Most) -> Tally {
        Tally {
            most,
            by: Mutex::new(HashMap::new()),
        }
    }

    /// Does something that counts if it comes to nothing (`f` gives None),
    /// unless there was too much of that from there. Err: seconds to wait.
    fn attempt<T>(
        &self,
        who: Visitor,
        now: Instant,
        f: impl FnOnce() -> Option<T>,
    ) -> Result<Option<T>, u64> {
        let mut by = lock(&self.by);
        // What is left of what was counted: it runs off within a minute.
        by.retain(|p, (n, at)| {
            let each = self.most.of(*p) as f32 / 60.0;
            *n -= now.saturating_duration_since(*at).as_secs_f32() * each;
            *at = now;
            *n > 0.0
        });
        let places = who.places();
        let wait = places
            .iter()
            .filter_map(|p| {
                let most = self.most.of(*p) as f32;
                let over = by.get(p)?.0 + 1.0 - most;
                (over > 1e-3).then(|| (over * 60.0 / most).ceil() as u64)
            })
            .max();
        if let Some(secs) = wait {
            return Err(secs);
        }
        let got = f();
        if got.is_none() {
            for p in places {
                by.entry(p).or_insert((0.0, now)).0 += 1.0;
            }
        }
        Ok(got)
    }

    /// Counts one, if there is room for it.
    fn one(&self, who: Visitor) -> Result<(), u64> {
        self.attempt(who, Instant::now(), || None::<()>).map(|_| ())
    }
}

/// Why somebody does not get in.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum No {
    Wrong,
    /// Too many wrong ones: not even looked at, for so many seconds.
    Wait(u64),
}

/// Guesses at a secret, looked at only so often.
pub struct Guesses(Tally);

impl Guesses {
    pub fn new() -> Guesses {
        // (Through a forwarder on this machine there may be a whole class.)
        Guesses(Tally::new(Most {
            one: 5,
            area: 20,
            through: 30,
            all: u32::MAX,
        }))
    }

    pub fn look<T>(&self, who: Visitor, find: impl FnOnce() -> Option<T>) -> Result<T, No> {
        self.0
            .attempt(who, Instant::now(), find)
            .map_err(No::Wait)?
            .ok_or(No::Wrong)
    }
}

/// The door of a host.
pub struct Guard {
    /// The match's 合言葉.
    password: Option<String>,
    guesses: Guesses,
    /// Joins of AI players.
    ai: Tally,
    /// Lines in the terminal about those turned away.
    lines: Tally,
    hall: Mutex<Hall>,
}

/// Connections that have not said yet who they are, the oldest first. When
/// there are too many from somewhere the oldest have to go: whoever means it
/// says so at once.
#[derive(Default)]
struct Hall {
    next: u64,
    by: HashMap<Place, VecDeque<u64>>,
    who: HashMap<u64, Silent>,
}

struct Silent {
    since: Instant,
    /// What it is counted under.
    places: Vec<Place>,
    /// Dropped, it has to go.
    _bell: oneshot::Sender<()>,
}

impl Hall {
    /// Who has to go before one more may come in from there.
    fn must_go(&self, p: Place, now: Instant) -> Option<u64> {
        let line = self.by.get(&p)?;
        let oldest = *line.front()?;
        let waits = now.saturating_duration_since(self.who.get(&oldest)?.since);
        let most = if waits < MOMENT { CROWD } else { HALL };
        (line.len() >= most.of(p) as usize).then_some(oldest)
    }

    fn remove(&mut self, id: u64) {
        let Some(gone) = self.who.remove(&id) else {
            return;
        };
        for p in gone.places {
            if let Some(line) = self.by.get_mut(&p) {
                line.retain(|i| *i != id);
                if line.is_empty() {
                    self.by.remove(&p);
                }
            }
        }
    }
}

/// How many may wait at a time once they have had the time to say who they are.
const HALL: Most = Most {
    one: 32,
    area: 64,
    through: 128,
    all: 200,
};
/// That time: a round trip on a slow line, and more. (A whole school, behind
/// one address, may come in at the same moment, and nobody has said anything
/// yet.)
const MOMENT: Duration = Duration::from_secs(2);
/// How many may wait however short a time they have been here.
const CROWD: Most = Most {
    one: 400,
    area: 400,
    through: 800,
    all: 1000,
};

impl Guard {
    pub fn new(password: Option<String>) -> Guard {
        Guard {
            password,
            guesses: Guesses::new(),
            ai: Tally::new(Most {
                one: 20,
                area: 40,
                through: 60,
                all: 240,
            }),
            lines: Tally::new(Most {
                one: 5,
                area: 10,
                through: 20,
                all: 60,
            }),
            hall: Mutex::default(),
        }
    }

    /// Whether somebody has the password.
    pub fn password(&self, who: Visitor, said: Option<&str>) -> Result<(), No> {
        let Some(pw) = &self.password else {
            return Ok(());
        };
        // (None at all is no guess.)
        let Some(said) = said.filter(|s| !s.is_empty()) else {
            return Err(No::Wrong);
        };
        self.guesses
            .look(who, || crate::admin::same(pw, said).then_some(()))
    }

    /// Whether another AI player from there may come in. Err: seconds to wait.
    pub fn ai_may_join(&self, who: Visitor) -> Result<(), u64> {
        self.ai.one(who)
    }

    /// A line in the terminal about somebody turned away: not one for each,
    /// when there are many.
    pub fn turned_away(&self, who: Visitor, why: &str) {
        if self.lines.one(who).is_ok() {
            println!("[拒否] {}: {}", who.ip, vimfps_core::sim::printable(why));
        }
    }

    /// Room for a connection until it says who it is.
    pub fn enter(self: &Arc<Guard>, who: Visitor) -> Waiting {
        self.enter_at(who, Instant::now())
    }

    fn enter_at(self: &Arc<Guard>, who: Visitor, now: Instant) -> Waiting {
        let mut hall = lock(&self.hall);
        let places = who.places();
        for p in &places {
            while let Some(oldest) = hall.must_go(*p, now) {
                hall.remove(oldest);
            }
        }
        let id = hall.next;
        hall.next += 1;
        for p in &places {
            hall.by.entry(*p).or_default().push_back(id);
        }
        let (tx, bell) = oneshot::channel();
        let silent = Silent {
            since: now,
            places,
            _bell: tx,
        };
        hall.who.insert(id, silent);
        Waiting {
            guard: self.clone(),
            id,
            bell,
        }
    }
}

/// A place among those waiting; free again once this is dropped.
pub struct Waiting {
    guard: Arc<Guard>,
    id: u64,
    bell: oneshot::Receiver<()>,
}

impl Waiting {
    /// Comes back when somebody else needs the place.
    pub async fn sent_away(&mut self) {
        let _ = (&mut self.bell).await;
    }
}

impl Drop for Waiting {
    fn drop(&mut self) {
        lock(&self.guard.hall).remove(self.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn from(ip: &str) -> Visitor {
        Visitor::new(ip.parse().unwrap(), &HeaderMap::new(), false)
    }

    fn through(peer: &str, header: &'static str, says: &str, tunnel: bool) -> Visitor {
        let mut h = HeaderMap::new();
        h.insert(header, says.parse().unwrap());
        Visitor::new(peer.parse().unwrap(), &h, tunnel)
    }

    #[test]
    fn who_is_who() {
        let v = |ip: &str, unsure: bool| Visitor {
            ip: ip.parse().unwrap(),
            unsure,
        };
        assert_eq!(from("192.168.0.7"), v("192.168.0.7", false));
        assert_eq!(from("::ffff:192.168.0.7"), v("192.168.0.7", false));
        assert_eq!(from("::ffff:127.0.0.1"), v("127.0.0.1", true));
        let cf = "cf-connecting-ip";
        assert_eq!(
            through("127.0.0.1", cf, "203.0.113.9", true),
            v("203.0.113.9", false)
        );
        // Nobody can claim to be somebody else from the LAN, nor without a
        // tunnel.
        assert_eq!(
            through("192.168.0.7", cf, "203.0.113.9", true),
            v("192.168.0.7", false)
        );
        assert_eq!(
            through("127.0.0.1", cf, "203.0.113.9", false),
            v("127.0.0.1", true)
        );
        // What another forwarder says is its last word, and no certain one.
        let xff = "x-forwarded-for";
        assert_eq!(
            through("::1", xff, "10.0.0.1, 203.0.113.9", false),
            v("203.0.113.9", true)
        );
        assert_eq!(
            through("192.168.0.7", xff, "203.0.113.9", false),
            v("192.168.0.7", false)
        );
        assert_eq!(through("::1", xff, "nobody", false), v("::1", true));
    }

    #[test]
    fn whoever_guesses_shuts_out_only_themselves() {
        let g = Guard::new(Some("himitsu".into()));
        let (bad, good) = (from("203.0.113.9"), from("203.0.113.10"));
        for _ in 0..5 {
            assert_eq!(g.password(bad, Some("nope")), Err(No::Wrong));
        }
        // Now not even the right one is looked at, from there.
        for said in ["nope", "himitsu"] {
            let Err(No::Wait(secs)) = g.password(bad, Some(said)) else {
                panic!("{said}: looked at");
            };
            assert!((1..=12).contains(&secs), "{secs}");
        }
        assert_eq!(g.password(good, Some("himitsu")), Ok(()));
        // To have none is no guess.
        for said in [None, Some("")] {
            for _ in 0..20 {
                assert_eq!(g.password(good, said), Err(No::Wrong));
            }
        }
        assert_eq!(g.password(good, Some("himitsu")), Ok(()));
        assert_eq!(Guard::new(None).password(bad, Some("any")), Ok(()));
    }

    #[test]
    fn whoever_joins_again_and_again_keeps_nobody_out() {
        let g = Guard::new(None);
        let (one, other) = (from("203.0.113.9"), from("203.0.113.10"));
        let n = (0..100).filter(|_| g.ai_may_join(one).is_ok()).count();
        assert_eq!(n, 20);
        assert!((1..=3).contains(&g.ai_may_join(one).unwrap_err()));
        assert!(g.ai_may_join(other).is_ok());
    }

    #[test]
    fn it_runs_off_within_a_minute() {
        let t = Tally::new(Most {
            one: 5,
            area: 20,
            through: 30,
            all: 1000,
        });
        let (who, t0) = (from("203.0.113.9"), Instant::now());
        let at = |s: f32| t0 + Duration::from_secs_f32(s);
        let wrong = |s: f32| t.attempt(who, at(s), || None::<()>);
        for _ in 0..5 {
            assert_eq!(wrong(0.0), Ok(None));
        }
        assert_eq!(wrong(0.0), Err(12));
        assert_eq!(wrong(6.0), Err(6));
        assert_eq!(wrong(12.1), Ok(None));
        assert!(wrong(12.1).is_err());
        // A right one does not count, nor does one that was not looked at.
        for _ in 0..50 {
            assert_eq!(t.attempt(who, at(80.0), || Some(1)), Ok(Some(1)));
        }
        for _ in 0..5 {
            assert_eq!(wrong(80.0), Ok(None));
        }
        // In any day of guessing: some 5 a minute.
        let mut looked = 0;
        for s in (1000..4600).step_by(2) {
            looked += wrong(s as f32).is_ok() as u32;
        }
        assert!((290..=310).contains(&looked), "{looked} in an hour");
    }

    /// One line has as many IPv6 addresses as it likes.
    #[test]
    fn many_addresses_of_one_line_are_one() {
        let guess = |g: &Guard, ip: String| g.password(from(&ip), Some("nope")) == Err(No::Wrong);
        let g = Guard::new(Some("himitsu".into()));
        let n = (0..100).filter(|i| guess(&g, format!("2001:db8:1:1::{i:x}")));
        assert_eq!(n.count(), 5);
        let g = Guard::new(Some("himitsu".into()));
        let n = (0..100).filter(|i| guess(&g, format!("2001:db8:1:{i:x}::1")));
        assert_eq!(n.count(), 20);
        assert!(guess(&g, "2001:db8:2:1::1".into()));
    }

    /// Where everybody seems to come from this machine, what a forwarder says
    /// of them helps to tell them apart; made up, it does not help to guess.
    #[test]
    fn behind_a_forwarder() {
        let xff = |ip: String| through("127.0.0.1", "x-forwarded-for", &ip, false);
        let g = Guard::new(Some("himitsu".into()));
        for _ in 0..100 {
            let _ = g.password(xff("203.0.113.9".into()), Some("nope"));
        }
        let friend = xff("203.0.113.10".into());
        assert_eq!(g.password(friend, Some("himitsu")), Ok(()));
        let wrong = |i: &u32| {
            let who = xff(format!("198.51.100.{i}"));
            g.password(who, Some("nope")) == Err(No::Wrong)
        };
        assert_eq!((0..200).filter(wrong).count(), 25);
        // One that says nothing: all of them together.
        let g = Guard::new(Some("himitsu".into()));
        let wrong = |_: &u32| g.password(from("127.0.0.1"), Some("nope")) == Err(No::Wrong);
        assert_eq!((0..200).filter(wrong).count(), 30);
    }

    /// Which of them may stay.
    fn still(all: &mut [Waiting]) -> Vec<bool> {
        let empty = Err(oneshot::error::TryRecvError::Empty);
        let stays = |w: &mut Waiting| w.bell.try_recv() == empty;
        all.iter_mut().map(stays).collect()
    }

    fn count(all: &mut [Waiting]) -> usize {
        still(all).iter().filter(|s| **s).count()
    }

    /// Whoever leaves connections lying about loses the oldest of them, and
    /// nobody else has to go for them.
    #[test]
    fn the_hall_is_not_for_staying() {
        let g = Arc::new(Guard::new(None));
        let (t0, bad) = (Instant::now(), from("203.0.113.9"));
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut friend = vec![g.enter_at(from("203.0.113.10"), t0)];
        let mut all: Vec<Waiting> = (0..400).map(|i| g.enter_at(bad, at(i * 100))).collect();
        let s = still(&mut all);
        assert_eq!(s.iter().filter(|s| **s).count(), 32);
        assert!(s[368..].iter().all(|s| *s), "the last ones stay");
        assert_eq!(still(&mut friend), [true]);
        // Many from many places: at some point somebody has to.
        for i in 0..900 {
            let who = format!("198.51.100.{}", i / 9);
            all.push(g.enter_at(from(&who), at(40_000 + i * 100)));
        }
        assert_eq!(count(&mut all), 200);
        drop((all, friend));
        let hall = lock(&g.hall);
        assert!(hall.by.is_empty() && hall.who.is_empty());
    }

    /// A whole school comes in at the same moment, from one address: nobody is
    /// sent away before they could say who they are. Those who have been silent
    /// for long go first.
    #[test]
    fn a_school_comes_at_once() {
        let g = Arc::new(Guard::new(None));
        let (t0, school) = (Instant::now(), from("203.0.113.9"));
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut bad: Vec<Waiting> = (0..32).map(|_| g.enter_at(school, t0)).collect();
        let mut all: Vec<Waiting> = (0..300).map(|i| g.enter_at(school, at(5000 + i))).collect();
        assert_eq!((count(&mut bad), count(&mut all)), (0, 300));
        // All but a few have said it when the next ones come.
        all.truncate(10);
        let mut more: Vec<Waiting> = (0..100).map(|i| g.enter_at(school, at(8000 + i))).collect();
        assert_eq!((count(&mut all), count(&mut more)), (0, 100));
    }

    /// There is an end to a crowd, too, however fast it comes.
    #[test]
    fn a_crowd_has_an_end() {
        let g = Arc::new(Guard::new(None));
        let now = Instant::now();
        let many = |ip: &str, n: usize| -> Vec<Waiting> {
            (0..n).map(|_| g.enter_at(from(ip), now)).collect()
        };
        let mut friend = many("203.0.113.10", 1);
        let mut one = many("203.0.113.9", 3000);
        assert_eq!((count(&mut one), count(&mut friend)), (400, 1));
        let mut here = many("127.0.0.1", 3000);
        assert_eq!(count(&mut here), 800);
        let mut rest = many("198.51.100.1", 300);
        let all = count(&mut one) + count(&mut friend) + count(&mut here);
        assert_eq!((all, count(&mut rest)), (700, 300));
    }
}
