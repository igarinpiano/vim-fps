//! Pictures for an AI that can see, and for the people it plays for: one of
//! the moment, and the last seconds again. MCP carries images but no video,
//! and few AIs would watch one: the last seconds go as nine images in one,
//! and as a moving picture (GIF) at an address of this host.

use super::canvas::{self, Image, base64, hex};
use super::field::{Field, bearing_of, point, yaw_of};
use super::pilot::{Look, Pilot};
use super::report::{clock, xy};
use super::scene::{self, Figure, How, Moment, Pin, Shot, Status, Tag, Words};
use super::sight::{Body, Kind, Point, Sight};
use super::world::{SIGHT, STEPS, Sound, Stage, World};
use super::{Answer, Picture, lock};
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::Semaphore;
use vimfps_core::ClientId;
use vimfps_core::math::Vec3;
use vimfps_core::protocol::PickupState;
use vimfps_core::sim::{TANK_EYE, eye_height};
use vimfps_core::weapons::Gun;

/// How often a moment is kept (s), and for how long.
const EVERY: f64 = 0.1;
pub const KEPT: f64 = 45.0;
/// In a crowd for less long: so many figures altogether, and so many for all
/// AI players of the host together (some 200 MB); but always BRIEFLY (s).
const FIGURES: usize = 40_000;
const FIGURES_ALL: usize = 4_000_000;
const BRIEFLY: f64 = 3.0;
/// An explosion stays in the picture for so long (s).
const BLAST: f64 = 0.5;
/// An image takes this much at most (bytes; a third more as text). Claude
/// takes some 150,000 characters in one answer.
const ROOM: usize = 100_000;
/// So much of it is for the spot where one pointed, which goes with another.
const SPOT_ROOM: usize = 25_000;
/// Longest stretch that can be seen again (s).
pub const LONGEST: f32 = 12.0;
/// How wide a picture is when nobody says (degrees), and may be at least.
pub const FOV: f32 = 360.0;
pub const NARROW: f32 = 10.0;
/// So long the compass shows where a shot came from (s), as on a player's
/// screen.
const HEARD: f64 = 3.5;

// ------------------------------------------------------------ what is asked

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Size {
    Small,
    Medium,
    Large,
}

impl Size {
    fn pick<T>(self, of: [T; 3]) -> T {
        let [s, m, l] = of;
        match self {
            Size::Small => s,
            Size::Medium => m,
            Size::Large => l,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum View {
    /// Out of the eyes: which way (as one looks oneself), and how wide
    /// (degrees).
    Out {
        toward: Option<Look>,
        fov: Option<f32>,
    },
    Above {
        mid: Option<Vec3>,
        radius: f32,
    },
}

/// One picture of the moment.
#[derive(Debug, Clone, PartialEq)]
pub struct Order {
    pub view: View,
    /// Through whose eyes (for those who only watch).
    pub of: Option<ClientId>,
    pub size: Size,
}

impl Default for Order {
    fn default() -> Order {
        Order {
            view: View::Out {
                toward: None,
                fov: None,
            },
            of: None,
            size: Size::Medium,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Until {
    Now,
    Kill,
    Death,
}

/// The last seconds again.
#[derive(Debug, Clone, PartialEq)]
pub struct Rerun {
    pub until: Until,
    pub secs: f32,
    pub of: Option<ClientId>,
}

// ------------------------------------------------------------ the reel

/// The last seconds, a moment every tenth of one.
#[derive(Default)]
pub struct Reel {
    /// How many AI players there are to share the room with.
    pub among: usize,
    moments: VecDeque<Moment>,
    next: f64,
    figures: usize,
    items: Arc<Vec<PickupState>>,
}

impl Reel {
    pub fn roll(&mut self, p: &Pilot) {
        let now = p.w.now;
        if now < self.next || p.w.stage != Stage::Live {
            return;
        }
        self.next = now + EVERY;
        let m = self.moment(p);
        self.figures += m.people.len();
        self.moments.push_back(m);
        let room = FIGURES.min(FIGURES_ALL / self.among.max(1));
        while let Some(old) = self.moments.front()
            && (now - old.now > KEPT || self.figures > room && now - old.now > BRIEFLY)
        {
            self.figures -= old.people.len();
            self.moments.pop_front();
        }
    }

    /// As it is now, from this player's own eyes.
    pub fn moment(&mut self, p: &Pilot) -> Moment {
        let w = &p.w;
        if *self.items != w.pickups {
            self.items = Arc::new(w.pickups.clone());
        }
        let (yaw, pitch) = p.angles();
        let mut people: Vec<Figure> = w
            .people
            .values()
            .filter(|q| q.alive)
            .map(|q| Figure {
                id: q.id,
                at: w.whereabouts(q),
                yaw: q.yaw,
                pitch: q.pitch,
                sneak: q.sneak,
                ads: q.ads,
                gun: q.gun,
                tank: q.tank,
                hp: q.hp,
                seen: q.visible,
                known: q.seen,
            })
            .collect();
        let alive = w.me.alive && !w.me.watching;
        let gun = w.me.inv.gun_index().map(|i| w.me.inv.guns[i]);
        let ads = p.aims();
        if alive {
            people.push(Figure {
                id: w.id,
                at: w.here(),
                yaw,
                pitch,
                sneak: w.me.sneak,
                ads,
                gun: gun.map(|g| g.gun),
                tank: w.me.tank,
                hp: Some(w.me.hp),
                seen: false,
                known: true,
            });
        }
        let status = (!w.me.watching).then(|| Status {
            hp: if w.me.alive { w.me.hp } else { 0.0 },
            gun: gun.map_or(String::new(), |g| {
                format!(
                    "{} {}/{}  medkit {}  grenade {}",
                    g.gun.stats().name,
                    g.ammo,
                    g.reserve,
                    w.me.inv.medkits,
                    w.me.inv.grenades
                )
            }),
            score: format!("{} kills {} deaths  {}", w.kills, w.deaths, clock(w.left)),
        });
        // (One dot for all that comes from one spot; as near as there are
        // hints, but for those who watch.)
        let mut heard: Vec<(Vec3, bool)> = Vec::new();
        let told = |at: Vec3| w.me.watching || w.tells(at);
        let near = |a: Vec3, b: Vec3| (a - b).length_xz() < 6.0;
        for n in w.noises.iter().rev() {
            if w.now - n.at < HEARD
                && n.sound != Sound::Blast
                && told(n.pos)
                && !heard.iter().any(|h| near(h.0, n.pos))
            {
                heard.push((n.pos, true));
            }
        }
        if alive {
            let near = |at: Vec3| at.distance(w.here()) < STEPS && told(at);
            let runs = |f: &&Figure| f.id != w.id && near(f.at);
            let runs = |f: &&Figure| runs(f) && w.people.get(&f.id).is_some_and(|q| q.running);
            heard.extend(people.iter().filter(runs).map(|f| (f.at, false)));
        }
        let mut m = Moment {
            now: w.now,
            left: w.left,
            eye: w.eye(),
            yaw,
            pitch,
            near: 1.0,
            own: w.id,
            own_tank: w.me.tank,
            alive,
            status,
            people,
            tanks: w.tanks.clone(),
            grenades: w
                .grenades
                .iter()
                .map(|g| Vec3::new(g.x, g.y, g.z))
                .collect(),
            items: self.items.clone(),
            streaks: w
                .streaks
                .iter()
                .filter(|s| s.flying(w.now))
                .copied()
                .collect(),
            blasts: w
                .blasts
                .iter()
                .filter(|b| w.now - b.0 < BLAST)
                .map(|b| (b.1, (w.now - b.0) as f32))
                .collect(),
            ring: w.ring.clone(),
            heard,
        };
        m.near = nearer(&m);
        m
    }
}

/// How much nearer the sights bring things in a picture: so that whom one
/// aims at can be made out.
fn nearer(m: &Moment) -> f32 {
    let Some(me) = m.people.iter().find(|f| f.id == m.own && f.ads) else {
        return 1.0;
    };
    let ahead = Vec3::from_angles(m.yaw, m.pitch);
    let target = m
        .people
        .iter()
        .filter(|f| f.seen && f.id != m.own)
        .map(|f| f.at + Vec3::new(0.0, 1.0, 0.0) - m.eye)
        .filter(|d| d.normalize().dot(ahead) > 0.995)
        .map(|d| d.length())
        .min_by(f32::total_cmp);
    let least = if me.gun == Some(Gun::Sr) { 3.0 } else { 1.5 };
    target.map_or(least, |d| (d / 9.0).clamp(least, 8.0))
}

/// The same moment through the eyes of a player on the field, for those who
/// watch. False: that one was down.
fn through(m: &mut Moment, id: ClientId, field: &Field, w: &HashMap<ClientId, Card>) -> bool {
    let Some(f) = m.people.iter().find(|f| f.id == id).cloned() else {
        return false;
    };
    let up = if f.tank.is_some() {
        TANK_EYE
    } else {
        eye_height(f.sneak)
    };
    m.eye = f.at + Vec3::new(0.0, up, 0.0);
    (m.yaw, m.pitch) = (f.yaw, f.pitch);
    (m.own, m.own_tank, m.alive) = (id, f.tank, true);
    // Watchers know where everyone is; a name goes only on whom these eyes
    // have in sight.
    let sees = |to: Vec3| to.distance(m.eye) < SIGHT && field.map.line_of_sight(m.eye, to);
    let seen: Vec<bool> = m
        .people
        .iter()
        .map(|p| [1.2, if p.sneak { 0.8 } else { 1.67 }].map(|y| p.at + Vec3::new(0.0, y, 0.0)))
        .map(|p| p.into_iter().any(sees))
        .collect();
    for (p, s) in m.people.iter_mut().zip(seen) {
        (p.seen, p.known) = (s, s);
    }
    m.near = nearer(m);
    let (kills, deaths) = w.get(&id).map_or((0, 0), |c| (c.kills, c.deaths));
    m.status = Some(Status {
        hp: f.hp.unwrap_or(100.0),
        gun: f.gun.map_or(String::new(), |g| g.stats().name.into()),
        score: format!("{kills} kills {deaths} deaths  {}", clock(m.left)),
    });
    true
}

// ------------------------------------------------------------ plans

/// What is known of a player besides where they are.
#[derive(Debug, Clone, Default)]
struct Card {
    name: String,
    kills: u32,
    deaths: u32,
}

/// Everything a picture takes, so that it can be drawn while the match goes
/// on.
#[derive(Clone)]
pub struct Plan {
    field: Arc<Field>,
    cards: HashMap<ClientId, Card>,
    /// Through whose eyes, when not one's own: who, and what they are called.
    of: Option<(ClientId, String)>,
    /// How far off things have their names (m).
    hints: f32,
    /// Whether words say, too, what is marked in it.
    pub tells: bool,
    /// It goes with a report: no word more than it takes.
    pub brief: bool,
    what: What,
}

/// Where to turn the eye.
#[derive(Clone, Copy)]
enum Toward {
    Ahead,
    Bearing(f32),
    Place(Vec3),
    /// Something seen in a picture: closer.
    Spot(Vec3),
    /// A player: so near that one can make them out.
    Person(Vec3),
}

#[derive(Clone)]
enum What {
    Out {
        m: Arc<Moment>,
        toward: Toward,
        fov: Option<f32>,
        size: Size,
    },
    /// Where one pointed at nobody, nearer: the point is in the middle.
    Spot {
        m: Arc<Moment>,
        view: scene::View,
    },
    Above {
        m: Box<Moment>,
        mid: Vec3,
        radius: f32,
        size: usize,
        me: Option<(Vec3, f32)>,
        pins: Vec<Pin>,
    },
    Again(Again),
}

/// A stretch of the reel.
#[derive(Clone)]
struct Again {
    moments: Vec<Moment>,
    /// What the times count to: when it happened, or the end.
    zero: f64,
    title: String,
    /// What was going on, and when.
    said: Vec<(f64, String)>,
}

/// How large each of the nine is (together as wide as an AI takes them in
/// without making them smaller), and the moving picture.
const CELL: (usize, usize) = (512, 288);
const FILM: (usize, usize) = (640, 360);

fn cards(w: &World) -> HashMap<ClientId, Card> {
    let own = Card {
        name: w.name.clone(),
        kills: w.kills,
        deaths: w.deaths,
    };
    w.people
        .values()
        .map(|p| {
            let c = Card {
                name: p.name.clone(),
                kills: p.kills,
                deaths: p.deaths,
            };
            (p.id, c)
        })
        .chain([(w.id, own)])
        .collect()
}

/// Whose eyes a watcher looks through when it does not say: the best one's.
fn star(w: &World) -> Option<ClientId> {
    w.people
        .values()
        .filter(|p| p.alive)
        .max_by_key(|p| {
            (
                p.kills,
                std::cmp::Reverse(p.deaths),
                std::cmp::Reverse(p.id),
            )
        })
        .map(|p| p.id)
}

const NOT_YOURS: &str =
    "you look through your own eyes: of is for those who only watch (join with spectate=true)";

/// One picture of the moment.
pub fn picture(o: &Order, p: &Pilot, reel: &mut Reel) -> Result<Plan, String> {
    let w = &p.w;
    let field = w.field.clone();
    let cards = cards(w);
    let m = reel.moment(p);
    let watching = w.me.watching;
    if o.of.is_some() && !watching {
        return Err(NOT_YOURS.into());
    }
    if let View::Above { mid, radius } = &o.view {
        let me = (!watching).then(|| (w.here(), m.yaw));
        // (A tank with somebody in it is like that one: there, or not there.)
        let mut m = Box::new(m);
        m.tanks.retain(|t| watching || w.knows_tank(t));
        let mid = mid.unwrap_or(match o.of.and_then(|id| w.people.get(&id)) {
            Some(q) => w.whereabouts(q),
            None if watching || *radius >= 199.0 => Vec3::ZERO,
            None => w.here(),
        });
        return Ok(Plan {
            what: What::Above {
                m,
                mid,
                radius: *radius,
                size: o.size.pick([600, 900, 1300]),
                me,
                pins: pins(p),
            },
            field,
            cards,
            of: None,
            hints: w.range,
            tells: true,
            brief: false,
        });
    }
    let of = if watching {
        let id =
            o.of.or_else(|| star(w))
                .ok_or("nobody is on the field now: view=above shows it")?;
        if !m.people.iter().any(|f| f.id == id) {
            return Err(format!("{} is down just now", w.name_of(id)));
        }
        Some((id, w.name_of(id)))
    } else {
        None
    };
    let View::Out { toward, fov } = &o.view else {
        return Err("there is no such view".into());
    };
    let toward = toward.as_ref();
    let what = What::Out {
        m: Arc::new(m),
        toward: toward.map_or(Ok(Toward::Ahead), |t| whither(t, w))?,
        fov: *fov,
        size: o.size,
    };
    Ok(Plan {
        field,
        cards,
        of,
        hints: if watching { f32::MAX } else { w.range },
        tells: true,
        brief: false,
        what,
    })
}

/// How much larger the spot is where one pointed at nobody, and how large a
/// picture that makes.
pub const CLOSER: f32 = 4.0;
const SPOT: (usize, usize) = (640, 480);

/// The spot of its last picture where it pointed at nobody, as it was in that
/// moment. Only thus can it tell (and the people it plays for) whether what it
/// took for somebody is somebody, or how far beside them it pointed.
pub fn closer(p: &Pilot, at: Point) -> Option<Plan> {
    let s = p.sight.as_ref()?;
    let what = What::Spot {
        m: s.moment.clone()?,
        view: s.closer(at, CLOSER, SPOT)?,
    };
    Some(Plan {
        field: p.w.field.clone(),
        cards: HashMap::new(),
        of: None,
        hints: 0.0,
        tells: false,
        brief: true,
        what,
    })
}

fn whither(to: &Look, w: &World) -> Result<Toward, String> {
    Ok(match to {
        Look::Bearing(deg) => Toward::Bearing(*deg),
        Look::Turn(_) => Toward::Ahead,
        Look::Point(at) => Toward::Place(*at + Vec3::new(0.0, 1.2, 0.0)),
        Look::Spot(at) => Toward::Spot(*at),
        Look::At(id) => {
            let q = w.people.get(id).ok_or("there is no such player here")?;
            let at = if w.me.watching || q.seen {
                w.whereabouts(q)
            } else if q.last_seen.is_some() {
                q.last_at
            } else {
                return Err(format!("you do not know where {} is", w.name_of(*id)));
            };
            Toward::Person(at + Vec3::new(0.0, 1.0, 0.0))
        }
    })
}

/// The picture out of someone's eyes; and whether it looks where their body
/// does. A player one turns to is about a quarter of it high.
fn out(m: &Moment, toward: Toward, fov: Option<f32>, size: Size) -> (scene::View, bool) {
    let sizes = |fov: f32| {
        if fov <= scene::FLAT {
            size.pick([(800, 450), (1280, 720), (1536, 864)])
        } else if fov <= scene::HALF {
            size.pick([(1024, 400), (1536, 600), (1536, 600)])
        } else {
            size.pick([(1024, 480), (1536, 720), (1536, 720)])
        }
    };
    let view = |yaw, pitch, fov| scene::View::new(m.eye, yaw, pitch, fov, sizes(fov));
    let (at, by_itself) = match toward {
        Toward::Ahead => return (view(m.yaw, m.pitch, fov.unwrap_or(FOV)), true),
        Toward::Bearing(deg) => return (view(yaw_of(deg), 0.0, fov.unwrap_or(FOV)), false),
        Toward::Place(at) => (at, 60.0),
        Toward::Spot(at) => (at, 20.0),
        Toward::Person(at) => {
            let (w, h) = sizes(60.0);
            let per = h as f32 * 0.25 * at.distance(m.eye) / 1.9;
            let wide = (w as f32 / 2.0 / per).atan().to_degrees() * 2.0;
            (at, wide.clamp(NARROW, 90.0))
        }
    };
    let d = at - m.eye;
    let (yaw, pitch) = ((-d.x).atan2(-d.z), d.y.atan2(d.length_xz()));
    (view(yaw, pitch, fov.unwrap_or(by_itself)), false)
}

/// Whom and what one knows of, for the picture from above.
fn pins(p: &Pilot) -> Vec<Pin> {
    let mut out: Vec<Pin> = Vec::new();
    for (what, at, _, ago) in p.sounds().into_iter().take(6) {
        out.push(Pin {
            at,
            text: format!("{} {ago:.0}s ago", what.trim_start_matches("a ")),
            how: How::Heard,
        });
    }
    for (v, ago) in p.memories() {
        out.push(Pin {
            at: v.at,
            text: format!("#{} {ago:.0}s ago", v.p.id),
            how: How::Gone,
        });
    }
    let views = p.views();
    // (In a crowd only the arrows: names would cover everything.)
    let crowd = views.len() > 40;
    for v in views {
        let hp = v.p.hp.map_or(String::new(), |h| format!(" HP {h:.0}"));
        let name = if v.p.name.is_ascii() { &v.p.name } else { "" };
        out.push(Pin {
            at: v.at,
            text: if crowd {
                String::new()
            } else {
                format!("#{} {name}{hp}", v.p.id)
            },
            how: How::Seen(v.p.yaw),
        });
    }
    out
}

/// The seconds up to now, or to the last kill or death.
pub fn again(o: &Rerun, p: &Pilot, reel: &Reel) -> Result<Plan, String> {
    let w = &p.w;
    let watching = w.me.watching && w.spectator;
    if o.of.is_some() && !watching {
        return Err(NOT_YOURS.into());
    }
    let cards = cards(w);
    let newest = reel.moments.back().map_or(0.0, |m| m.now);
    // (What came of it is worth a second.)
    let fall = |mine: &dyn Fn(ClientId, ClientId) -> bool| {
        w.falls
            .iter()
            .rev()
            .find(|f| mine(f.killer, f.victim) && w.now - f.at < KEPT)
    };
    let (zero, end, title, by) = match o.until {
        Until::Now => (newest, newest, "now".to_string(), None),
        Until::Kill => {
            let f = fall(&|k, v| {
                k != v
                    && if watching {
                        o.of.is_none_or(|id| id == k)
                    } else {
                        k == w.id
                    }
            })
            .ok_or("there was no kill in the last 45 s to show")?;
            (
                f.at,
                (f.at + 1.0).min(newest),
                f.text.clone(),
                Some(f.killer),
            )
        }
        Until::Death => {
            let f = fall(&|_, v| {
                if watching {
                    o.of.is_none_or(|id| id == v)
                } else {
                    v == w.id
                }
            })
            .ok_or("there was no death in the last 45 s to show")?;
            (
                f.at,
                (f.at + 0.5).min(newest),
                f.text.clone(),
                Some(f.victim),
            )
        }
    };
    let from = zero - o.secs.clamp(1.0, LONGEST) as f64;
    let moments: Vec<Moment> = reel
        .moments
        .iter()
        .filter(|m| m.now >= from - 1e-6 && m.now <= end + 1e-6)
        .cloned()
        .collect();
    if moments.len() < 2 {
        return Err("there is nothing to show yet: the match has just begun, or none is on".into());
    }
    let of = if watching {
        let id =
            o.of.or(by)
                .or_else(|| star(w))
                .ok_or("nobody is on the field")?;
        Some((id, w.name_of(id)))
    } else {
        None
    };
    let said = w
        .log
        .iter()
        .filter(|l| l.0 >= from - 1.5 && l.0 <= end)
        .cloned()
        .collect();
    Ok(Plan {
        field: w.field.clone(),
        cards,
        of,
        hints: w.range,
        tells: true,
        brief: false,
        what: What::Again(Again {
            moments,
            zero,
            title,
            said,
        }),
    })
}

// ------------------------------------------------------------ drawing

/// "-1.2", "0.0", "+0.5"
fn stamp(t: f64) -> String {
    if t.abs() < 0.05 {
        "0.0".into()
    } else {
        format!("{t:+.1}")
    }
}

/// "#7 bot-3 31 m at 412,230; ..."
fn list(tags: &[Tag]) -> String {
    let all: Vec<String> = tags
        .iter()
        .map(|t| format!("{} at {},{}", t.text, t.x, t.y))
        .collect();
    all.join("; ")
}

impl Again {
    /// The same through the eyes of someone on the field (while that one was
    /// down: from where they last looked). False: they never were up.
    fn through(&mut self, id: ClientId, field: &Field, w: &HashMap<ClientId, Card>) -> bool {
        let mut last: Option<(Vec3, f32, f32)> = None;
        self.moments.retain_mut(|m| {
            if through(m, id, field, w) {
                last = Some((m.eye, m.yaw, m.pitch));
            } else if let Some(l) = last {
                (m.eye, m.yaw, m.pitch) = l;
                m.alive = false;
            }
            last.is_some()
        });
        self.moments.len() > 1
    }

    /// The sights come up and go down in a few moments, not at once.
    fn steady(&mut self) {
        let mut near = self.moments[0].near;
        for m in &mut self.moments {
            near += (m.near - near) * 0.4;
            m.near = near;
        }
    }

    /// One moment of it, with its time and what was going on.
    fn frame(
        &self,
        m: &Moment,
        field: &Field,
        names: &dyn Fn(ClientId) -> String,
        size: (usize, usize),
    ) -> Image {
        // (Nearer while one aims down the sights.)
        let fov = (1.0 / m.near).atan().to_degrees() * 2.0;
        let shot = Shot {
            view: scene::View::new(m.eye, m.yaw, m.pitch, fov, size),
            own: true,
            words: Words::Names,
            hints: 0.0,
        };
        let (mut img, _) = scene::look(field, m, &shot, names);
        let tall = (size.1 as f32 / 26.0).max(10.0);
        let s = format!("{} s", stamp(m.now - self.zero));
        img.plate(0.0, tall * 0.9, tall, &s, hex(0xffe060));
        if let Some((_, text)) = self
            .said
            .iter()
            .rev()
            .find(|l| l.0 <= m.now && m.now - l.0 < 1.5)
        {
            let tall = (size.1 as f32 / 36.0).max(8.0);
            let (x, y) = (size.0 as f32 / 2.0, size.1 as f32 - tall * 3.6);
            img.plate(x, y, tall, text, hex(0xffffff));
        }
        img
    }

    /// Nine moments in one image, row by row, and when they were.
    fn sheet(&self, field: &Field, names: &dyn Fn(ClientId) -> String) -> (Image, Vec<f64>) {
        const GAP: usize = 6;
        let (w, h) = CELL;
        let mut sheet = Image::new(w * 3 + GAP * 2, h * 3 + GAP * 2, hex(0x101418));
        let (first, last) = (
            self.moments[0].now,
            self.moments[self.moments.len() - 1].now,
        );
        let mut times = Vec::new();
        for k in 0..9 {
            let t = first + (last - first) * k as f64 / 8.0;
            let near = |m: &&Moment| ((m.now - t).abs() * 1000.0) as u64;
            let Some(m) = self.moments.iter().min_by_key(near) else {
                continue;
            };
            let img = self.frame(m, field, names, CELL);
            sheet.put(&img, (k % 3) * (w + GAP), (k / 3) * (h + GAP));
            times.push(m.now - self.zero);
        }
        (sheet, times)
    }

    fn gif(&self, field: &Field, names: &dyn Fn(ClientId) -> String) -> Vec<u8> {
        let mut frames: Vec<Image> = self
            .moments
            .iter()
            .map(|m| self.frame(m, field, names, FILM))
            .collect();
        // The end stands for a while.
        if let Some(last) = frames.last().cloned() {
            frames.extend(std::iter::repeat_n(last, 10));
        }
        canvas::gif(&frames, (EVERY * 100.0).round() as u16)
    }
}

impl Plan {
    /// What is where in it, for those who point at something in it. (None:
    /// what was a while ago, or what others see.)
    pub fn sight(&self) -> Option<Sight> {
        if self.of.is_some() {
            return None;
        }
        let body = |f: &Figure| Body {
            id: f.id,
            at: f.at,
            tall: match (f.tank, f.sneak) {
                (Some(_), _) => 2.6,
                (_, true) => 1.45,
                _ => 1.92,
            },
            wide: if f.tank.is_some() { 3.0 } else { 0.62 },
            seen: f.seen,
        };
        let mut moment = None;
        let (m, kind, all) = match &self.what {
            What::Again(_) | What::Spot { .. } => return None,
            What::Out {
                m,
                toward,
                fov,
                size,
            } => {
                moment = Some(m.clone());
                (&**m, Kind::Out(out(m, *toward, *fov, *size).0), true)
            }
            What::Above {
                m,
                mid,
                radius,
                size,
                ..
            } => (&**m, Kind::Above(*mid, *radius, *size), false),
        };
        // (While one is down nobody counts as in sight, and yet the picture
        // shows them: who there is of all these is looked into later.)
        let there = |f: &&Figure| f.id != m.own && (all || (f.seen && f.known));
        Some(Sight {
            taken: m.now,
            kind,
            people: m.people.iter().filter(there).map(body).collect(),
            moment,
        })
    }

    pub fn draw(self, shelf: &Shelf) -> Answer {
        let Plan {
            field,
            cards,
            of,
            hints,
            tells,
            brief,
            mut what,
        } = self;
        if let Some((id, name)) = &of {
            let up = match &mut what {
                What::Out { m, .. } => through(Arc::make_mut(m), *id, &field, &cards),
                What::Above { .. } | What::Spot { .. } => true,
                What::Again(a) => a.through(*id, &field, &cards),
            };
            if !up {
                return Answer::err(format!("{name} was down then"));
            }
        }
        // (Those who watch have nobody to point out.)
        let brief = brief || of.is_some();
        let names = |id: ClientId| cards.get(&id).map_or(String::new(), |c| c.name.clone());
        let file = |png: Vec<u8>, about: &str, text: String| {
            let data = base64(&png);
            let name = shelf.put(Clip::Still(png));
            Answer {
                pictures: vec![Picture {
                    mime: "image/png".into(),
                    data,
                }],
                links: vec![(about.into(), name)],
                ..Answer::ok(text)
            }
        };
        // (One can point at what is in these: they are as large as they say.)
        let still = |img: &Image, text| {
            let png = canvas::png_as_large(img, ROOM - SPOT_ROOM);
            file(png, "This picture, for people to open", text)
        };
        let eyes = of.map_or("your eyes".to_string(), |(_, n)| format!("the eyes of {n}"));
        match what {
            What::Out {
                m,
                toward,
                fov,
                size,
            } => {
                let (view, own) = out(&m, toward, fov, size);
                let shot = Shot {
                    view,
                    own,
                    words: Words::All,
                    hints,
                };
                let (img, tags) = scene::look(&field, &m, &shot, &names);
                let way = |yaw: f32| {
                    let deg = bearing_of(yaw);
                    format!("{} ({deg:.0})", point(deg))
                };
                let (w, h) = (img.w, img.h);
                let mut text = if view.fov > scene::HALF {
                    format!(
                        "All the way round from {eyes}, {w} x {h} points in two halves: above what is ahead, {} in the middle, below what is behind, {}; each 180 degrees wide.",
                        way(view.yaw),
                        way(view.yaw + std::f32::consts::PI)
                    )
                } else {
                    format!(
                        "From {eyes}, looking {}, {:.0} degrees wide, {w} x {h} points.",
                        way(view.yaw),
                        view.fov
                    )
                };
                if tells && !tags.is_empty() {
                    text += &format!(
                        " Marked in it, by points from the left and from the top: {}.",
                        list(&tags)
                    );
                }
                if !brief {
                    text += " (What you find in it you can point at, as it is there: @412,230, or in percent @33%,42%. fight=@... takes on whoever is there, go=@... goes there, toward=@... looks closer.)";
                }
                still(&img, text)
            }
            What::Spot { m, view } => {
                let shot = Shot {
                    view,
                    own: false,
                    words: Words::None,
                    hints: 0.0,
                };
                let (mut img, _) = scene::look(&field, &m, &shot, &names);
                img.cross(SPOT.0 as f32 / 2.0, SPOT.1 as f32 / 2.0, 46.0);
                let png = canvas::png(&img, SPOT_ROOM);
                file(png, "Where it pointed, for people to open", String::new())
            }
            What::Above {
                m,
                mid,
                radius,
                size,
                me,
                pins,
            } => {
                let img = scene::above(&field, &m, mid, radius, size, me, &pins);
                let mut text = format!(
                    "From above, north up, {radius:.0} m each way around {}; the numbers at the edges are the x and y that go takes. Houses are open: dark walls, light windows (shoot through, no way in), gaps are doors. Dots are items (red medkit, yellow ammo, green grenade, blue gun), T a tank.",
                    xy(mid)
                );
                text += if me.is_some() {
                    " The blue arrow is you and where you look, with what is in front of you between the two lines. Red arrows are players in sight and where they look, red circles where someone was last seen, orange circles what was heard."
                } else {
                    " Red arrows are the players and where they look."
                };
                if m.ring.is_some() {
                    text += " The orange line is the ring, the white circle where it will be next.";
                }
                still(&img, text)
            }
            What::Again(mut a) => {
                a.steady();
                let (img, times) = a.sheet(&field, &names);
                let at: Vec<String> = times.iter().map(|t| stamp(*t)).collect();
                let first = &a.moments[0];
                let secs = a.moments[a.moments.len() - 1].now - first.now;
                let to = if a.title == "now" {
                    String::new()
                } else {
                    format!(" ({})", a.title)
                };
                let text = format!(
                    "The last {secs:.1} s from {eyes}{to}: nine moments in one image, row by row from the top left. Seconds {}: {}.",
                    if a.title == "now" {
                        "before now"
                    } else {
                        "before and after it"
                    },
                    at.join(", ")
                );
                let png = canvas::png(&img, ROOM);
                let mut out = file(png, "", text);
                let film = shelf.put(Clip::Moving(Box::new(Moving {
                    field: field.clone(),
                    names: cards.iter().map(|(k, c)| (*k, c.name.clone())).collect(),
                    again: a,
                    done: OnceLock::new(),
                })));
                out.links = vec![(
                    "The same as a moving picture (GIF), for people to open".into(),
                    film,
                )];
                out
            }
        }
    }
}

// ------------------------------------------------------------ the shelf

/// Pictures kept, and moving ones at most.
const STILLS: usize = 200;
const FILMS: usize = 8;

struct Moving {
    field: Arc<Field>,
    names: HashMap<ClientId, String>,
    again: Again,
    /// Made when somebody first opens it.
    done: OnceLock<Vec<u8>>,
}

enum Clip {
    Still(Vec<u8>),
    Moving(Box<Moving>),
}

/// The latest pictures, for people to open: an address has only who was
/// given it.
pub struct Shelf {
    clips: Mutex<VecDeque<(String, Arc<Clip>)>>,
    /// Only so many are made at a time: the match needs the machine, too.
    hands: Semaphore,
}

/// A picture being made, as long as this is there.
struct Busy;

static BUSY: AtomicUsize = AtomicUsize::new(0);

impl Busy {
    fn new() -> Busy {
        BUSY.fetch_add(1, Ordering::Relaxed);
        Busy
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.fetch_sub(1, Ordering::Relaxed);
    }
}

/// How many cores are not at a picture just now: the match may have them.
pub fn idle() -> usize {
    let busy = BUSY.load(Ordering::Relaxed);
    vimfps_core::crew::cores().saturating_sub(busy).max(1)
}

/// How many pictures are made at a time: three for every four cores. (The
/// match itself takes a tenth of one, with as many bots as a host takes.)
pub fn hands() -> usize {
    (vimfps_core::crew::cores() * 3 / 4).max(1)
}

impl Default for Shelf {
    fn default() -> Shelf {
        Shelf {
            clips: Mutex::default(),
            hands: Semaphore::new(hands()),
        }
    }
}

impl Shelf {
    /// Puts one there. Its name.
    fn put(&self, clip: Clip) -> String {
        let moving = matches!(clip, Clip::Moving(_));
        let (room, end) = if moving {
            (FILMS, "gif")
        } else {
            (STILLS, "png")
        };
        let name = format!("{}.{end}", crate::admin::new_key());
        let mut clips = lock(&self.clips);
        let alike = |c: &Arc<Clip>| matches!(**c, Clip::Moving(_)) == moving;
        if clips.iter().filter(|c| alike(&c.1)).count() >= room
            && let Some(i) = clips.iter().position(|c| alike(&c.1))
        {
            clips.remove(i);
        }
        clips.push_back((name.clone(), Arc::new(clip)));
        name
    }

    /// Draws what was planned, while the match goes on.
    pub async fn develop(self: &Arc<Self>, plan: Plan) -> Answer {
        let _hands = self.hands.acquire().await;
        let shelf = self.clone();
        let busy = Busy::new();
        let draw = move || {
            let _busy = busy;
            plan.draw(&shelf)
        };
        tokio::task::spawn_blocking(draw)
            .await
            .unwrap_or_else(|_| Answer::err("the picture could not be made"))
    }

    /// The file at an address given out before: its kind and what is in it.
    pub async fn fetch(self: &Arc<Self>, name: &str) -> Option<(&'static str, Vec<u8>)> {
        let clip = lock(&self.clips).iter().find(|c| c.0 == name)?.1.clone();
        if let Clip::Still(png) = &*clip {
            return Some(("image/png", png.clone()));
        }
        let _hands = self.hands.acquire().await;
        let busy = Busy::new();
        let gif = tokio::task::spawn_blocking(move || {
            let _busy = busy;
            let Clip::Moving(m) = &*clip else {
                return Vec::new();
            };
            let names = |id: ClientId| m.names.get(&id).cloned().unwrap_or_default();
            m.done.get_or_init(|| m.again.gif(&m.field, &names)).clone()
        });
        Some(("image/gif", gif.await.ok()?))
    }
}

#[cfg(test)]
mod tests {
    use super::super::arena::{enter, turn};
    use super::super::tools::{parse_picture, parse_replay};
    use super::*;
    use serde_json::{Value, json};
    use vimfps_core::{Config, Room};

    struct Match {
        room: Room,
        id: ClientId,
        p: Pilot,
        reel: Reel,
        shelf: Arc<Shelf>,
    }

    impl Match {
        fn new(bots: u32, watch: bool) -> Match {
            let mut room = Room::new(Config {
                seed: 2026,
                bots,
                bot_skill: 2,
                ring: false,
                ..Default::default()
            });
            let (id, p) = enter(&mut room, 4, 5, watch);
            Match {
                room,
                id,
                p,
                reel: Reel::default(),
                shelf: Arc::default(),
            }
        }

        /// Plays on until something is so, for `secs` at most.
        fn until(&mut self, secs: f32, so: impl Fn(&World) -> bool) -> bool {
            for _ in 0..(secs * 60.0) as usize {
                turn(&mut self.room, self.id, &mut self.p);
                self.reel.roll(&self.p);
                if so(&self.p.w) {
                    return true;
                }
            }
            false
        }

        fn picture(&mut self, args: Value) -> Result<Answer, String> {
            let o = parse_picture(&args, &self.p)?;
            Ok(picture(&o, &self.p, &mut self.reel)?.draw(&self.shelf))
        }

        fn replay(&mut self, args: Value) -> Result<Answer, String> {
            let o = parse_replay(&args, &self.p)?;
            Ok(again(&o, &self.p, &self.reel)?.draw(&self.shelf))
        }
    }

    /// Width and height, from the head of a PNG in base64.
    fn size(a: &Answer) -> (u32, u32) {
        let p = &a.pictures[0];
        assert_eq!(p.mime, "image/png");
        assert!(p.data.starts_with("iVBORw0KGgoAAAANSUhEUg"), "no PNG");
        let sextet = |c: u8| match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            _ => 63,
        };
        // No more than an AI takes in one answer.
        assert!(p.data.len() < 134_000, "{}", p.data.len());
        // (Bytes 16 to 24.)
        let bits = p.data.as_bytes()[20..32]
            .iter()
            .fold(0u128, |n, c| n << 6 | sextet(*c) as u128);
        let word = |from: u32| (bits >> (72 - 8 - 32 - from) & 0xffff_ffff) as u32;
        (word(0), word(32))
    }

    #[test]
    fn the_reel_keeps_the_last_seconds() {
        let mut m = Match::new(5, false);
        m.until(52.0, |_| false);
        let r = &m.reel;
        let (a, b) = (
            r.moments.front().unwrap().now,
            r.moments.back().unwrap().now,
        );
        assert!((44.5..=KEPT + 0.01).contains(&(b - a)), "{}", b - a);
        assert!(
            (380..=460).contains(&r.moments.len()),
            "{}",
            r.moments.len()
        );
        let n: usize = r.moments.iter().map(|m| m.people.len()).sum();
        assert_eq!(n, r.figures);
        // The list of items is one for all of them while it is the same.
        let last = &r.moments[r.moments.len() - 1].items;
        assert!(Arc::strong_count(last) > 3);
    }

    #[test]
    fn pictures_of_the_moment() {
        let mut m = Match::new(5, false);
        assert!(m.until(60.0, |w| w.in_sight().next().is_some()));
        let id = m.p.w.in_sight().next().unwrap().id;
        let a = m
            .picture(json!({"size": "small", "toward": format!("#{id}")}))
            .unwrap();
        assert_eq!(size(&a), (800, 450));
        assert!(a.text.starts_with("From your eyes, looking "), "{}", a.text);
        // Looked at, it is in the middle.
        let at = format!("#{id} ");
        let spot = a
            .text
            .split(&at)
            .nth(1)
            .unwrap()
            .split(" at ")
            .nth(1)
            .unwrap();
        let (x, y) = spot.split_once(',').unwrap();
        let y: String = y.chars().take_while(char::is_ascii_digit).collect();
        let (x, y): (i32, i32) = (x.parse().unwrap(), y.parse().unwrap());
        assert!((x - 400).abs() < 50 && (y - 225).abs() < 75, "{}", a.text);
        assert!(a.links[0].1.ends_with(".png"));
        for (fov, wide, about) in [
            (360, (1024, 480), "All the way round"),
            (200, (1024, 480), "All the way round"),
            (120, (1024, 400), ", 120 degrees wide"),
            (3, (800, 450), ", 10 degrees wide"),
        ] {
            let a = m.picture(json!({"size": "small", "fov": fov})).unwrap();
            assert_eq!(size(&a), wide, "{fov}");
            assert!(a.text.contains(about), "{}", a.text);
        }
        let a = m
            .picture(json!({"size": "small", "view": "above", "toward": "B1", "radius": 30}))
            .unwrap();
        assert_eq!(size(&a), (600, 600));
        assert!(a.text.contains("north up, 30 m each way"), "{}", a.text);
        for (bad, why) in [
            (json!({"view": "inside"}), "view is"),
            (json!({"size": "huge"}), "size is"),
            (json!({"toward": "the moon"}), "toward \"the moon\""),
            (json!({"toward": "T9"}), "no tank T9"),
            (json!({"toward": "#99"}), "no player #99"),
            (json!({"of": format!("#{id}")}), "your own eyes"),
        ] {
            let e = m.picture(bad.clone()).unwrap_err();
            assert!(e.contains(why), "{bad}: {e}");
        }
    }

    #[test]
    fn who_is_not_known_of_is_not_shown() {
        let mut m = Match::new(5, false);
        m.until(1.0, |_| false);
        let w = &m.p.w;
        let hidden = w.people.values().find(|p| p.alive && p.last_seen.is_none());
        let id = hidden.expect("someone never seen").id;
        for view in ["eyes", "above"] {
            let args = json!({"view": view, "toward": format!("#{id}")});
            let e = m.picture(args).unwrap_err();
            assert!(e.contains("you do not know where"), "{e}");
        }
        let marked = pins(&m.p);
        assert!(
            marked
                .iter()
                .all(|p| !p.text.starts_with(&format!("#{id}")))
        );
    }

    #[tokio::test]
    async fn a_kill_can_be_seen_again() {
        let mut m = Match::new(8, false);
        let e = m.replay(json!({})).unwrap_err();
        assert!(e.contains("nothing to show yet"), "{e}");
        assert!(m.until(2.0, |w| w.now > 1.0));
        assert!(m.replay(json!({"moment": "kill"})).is_err());
        assert!(m.until(300.0, |w| w.kills > 0), "no kill in five minutes");
        m.until(2.5, |_| false);
        let a = m.replay(json!({"moment": "kill", "seconds": 2})).unwrap();
        assert_eq!(size(&a), (512 * 3 + 12, 288 * 3 + 12));
        assert!(a.text.contains("(you killed #"), "{}", a.text);
        // Two seconds before it, and one after.
        let times = a.text.rsplit(": ").next().unwrap().trim_end_matches('.');
        let times: Vec<f32> = times.split(", ").map(|t| t.parse().unwrap()).collect();
        assert_eq!(times.len(), 9);
        assert!(times.is_sorted(), "{times:?}");
        assert!((times[0] + 2.0).abs() < 0.15 && (times[8] - 1.0).abs() < 0.15);
        // The moving picture is made when somebody opens it.
        let name = &a.links[0].1;
        assert!(name.ends_with(".gif"));
        let (mime, gif) = m.shelf.fetch(name).await.unwrap();
        assert_eq!((mime, &gif[..6]), ("image/gif", &b"GIF89a"[..]));
        assert_eq!(gif.last(), Some(&0x3b));
        assert!(m.shelf.fetch("nothing.gif").await.is_none());
    }

    #[test]
    fn who_watches_sees_through_the_eyes_of_others() {
        let mut m = Match::new(6, true);
        assert!(
            m.until(300.0, |w| w.falls.iter().any(|f| f.killer != f.victim)),
            "no kill"
        );
        m.until(1.5, |_| false);
        let f = m.p.w.falls.iter().rev().find(|f| f.killer != f.victim);
        let killer = f.unwrap().killer;
        let a = m.replay(json!({"moment": "kill", "seconds": 1})).unwrap();
        let eyes = format!("from the eyes of #{killer} ");
        assert!(a.text.contains(&eyes), "{}", a.text);
        let up = m.p.w.people.values().find(|p| p.alive).unwrap().id;
        let a = m
            .picture(json!({"size": "small", "fov": 90, "of": format!("#{up}")}))
            .unwrap();
        let eyes = format!("From the eyes of #{up} ");
        assert!(a.text.starts_with(&eyes), "{}", a.text);
        // All of the field, with everybody on it.
        let o = parse_picture(&json!({"view": "above"}), &m.p).unwrap();
        assert_eq!(
            o.view,
            View::Above {
                mid: None,
                radius: 200.0
            }
        );
        let here = m.p.w.people.values().filter(|p| p.alive).count();
        // (What was just heard has a pin as well.)
        let pins = pins(&m.p);
        let people = pins.iter().filter(|p| matches!(p.how, How::Seen(_)));
        assert_eq!(people.count(), here);
    }

    /// Whoever is to be seen in a picture can be pointed at: also in one taken
    /// while one is down, or in a tank, and in every half of it.
    #[test]
    fn whom_a_picture_shows_one_can_point_at() {
        use super::super::pilot::{Go, Orders};
        // (How many were pointed at: on foot, down, in a tank.)
        let mut met = [0; 3];
        for tank in [false, true] {
            let mut m = Match::new(if tank { 9 } else { 16 }, false);
            m.p.w.range = 0.0;
            if tank {
                m.p.order(Orders {
                    go: Go::Board(None),
                    ..Orders::default()
                });
                assert!(m.until(60.0, |w| w.me.tank.is_some()));
            }
            let mut left = [7, if tank { 0 } else { 9 }];
            for k in 0..900 {
                if left == [0, 0] {
                    break;
                }
                m.until(0.3, |_| false);
                let state = match (m.p.w.me.alive, tank) {
                    (false, _) => 1,
                    (_, true) if m.p.w.me.tank.is_some() => 2,
                    _ => 0,
                };
                let some = &mut left[(state == 1) as usize];
                if *some == 0 || (state == 0 && tank) {
                    continue;
                }
                let fov = [90, 360, 60, 150, 360][k % 5];
                let o = parse_picture(&json!({"size": "small", "fov": fov}), &m.p).unwrap();
                let plan = picture(&o, &m.p, &mut m.reel).unwrap();
                let What::Out {
                    m: now,
                    toward,
                    fov,
                    size,
                } = &plan.what
                else {
                    panic!("not out of the eyes");
                };
                let view = out(now, *toward, *fov, *size).0;
                // (Beyond that there is nothing but haze.)
                let near = |f: &&Figure| f.id != now.own && f.at.distance(now.eye) < 240.0;
                if !now
                    .people
                    .iter()
                    .filter(near)
                    .any(|f| view.place(f.at).is_some())
                {
                    continue;
                }
                let sight = plan.sight().unwrap();
                let shown = scene::shown_in(&plan.field, now, &view);
                *some -= !shown.is_empty() as u32;
                for (id, [x, y], much) in shown {
                    let q = now.people.iter().find(|f| f.id == id).unwrap();
                    if much < 4 || !near(&q) {
                        continue;
                    }
                    let at = Point::parse(&format!("@{x:.0},{y:.0}")).unwrap().unwrap();
                    let who = sight.who(&plan.field, at).unwrap();
                    let far = q.at.distance(now.eye);
                    assert!(who.is_some(), "{state}: {much} of 30, {far:.0} m, {at}");
                    met[state] += 1;
                }
            }
        }
        assert!(met.iter().all(|n| *n > 6), "{met:?}");
    }

    /// And by every point of them that is painted, not only by the middle: at
    /// the edges, low in the lower half, near and far.
    #[test]
    fn wherever_somebody_is_painted_somebody_is_found() {
        let mut m = Match::new(24, false);
        m.p.w.range = 0.0;
        let nobody = |_: ClientId| String::new();
        let (mut found, mut all) = (0, 0);
        for k in 0..12 {
            m.until(2.0, |_| false);
            let fov = [360, 90][k % 2];
            let o = parse_picture(&json!({"size": "small", "fov": fov}), &m.p).unwrap();
            let plan = picture(&o, &m.p, &mut m.reel).unwrap();
            let sight = plan.sight().unwrap();
            let (now, Kind::Out(view)) = (sight.moment.clone().unwrap(), sight.kind) else {
                panic!("not out of the eyes");
            };
            // (Farther off there is only haze, and nearer than that a gun
            // reaches far beyond whoever holds it.)
            let counts = |f: &Figure| (3.0..220.0).contains(&f.at.distance(now.eye));
            let mut some = (*now).clone();
            some.people.retain(|f| f.id != now.own && counts(f));
            let mut none = some.clone();
            none.people.clear();
            let [some, none] = [some, none].map(|m| {
                let shot = Shot {
                    view,
                    own: false,
                    words: Words::None,
                    hints: 0.0,
                };
                scene::look(&plan.field, &m, &shot, &nobody).0.px
            });
            let painted: Vec<usize> = (0..some.len())
                .filter(|i| (0..3).any(|c| some[*i][c].abs_diff(none[*i][c]) > 24))
                .collect();
            for i in painted.iter().step_by(painted.len() / 40 + 1) {
                let at = format!("@{},{}", i % view.w, i / view.w);
                let who = sight.who(&plan.field, Point::parse(&at).unwrap().unwrap());
                found += who.unwrap().is_some() as u32;
                all += 1;
            }
        }
        assert!(all > 100 && found * 100 >= all * 98, "{found} of {all}");
    }

    #[test]
    fn who_drives_a_tank_far_off_is_not_on_the_map() {
        let mut m = Match::new(3, false);
        m.until(1.0, |_| false);
        let other = *m.p.w.people.keys().next().unwrap();
        m.p.w.tanks[0].driver = Some(other);
        for (range, there) in [(0.0, false), (SIGHT, true)] {
            m.p.w.range = range;
            let o = parse_picture(&json!({"view": "above", "radius": 200}), &m.p).unwrap();
            let plan = picture(&o, &m.p, &mut m.reel).unwrap();
            let What::Above { m: shown, .. } = &plan.what else {
                panic!("not from above");
            };
            let driven = shown.tanks.iter().any(|t| t.driver == Some(other));
            assert_eq!(driven, there);
            // Empty ones are on everybody's map.
            assert_eq!(shown.tanks.len(), 2 + there as usize);
        }
    }

    #[test]
    fn names_are_for_whom_these_eyes_see() {
        let mut m = Match::new(12, true);
        m.until(3.0, |_| false);
        let w = &m.p.w;
        for q in w.people.values().filter(|p| p.alive) {
            let mut one = m.reel.moment(&m.p);
            assert!(through(&mut one, q.id, &w.field, &cards(w)));
            for f in one.people.iter().filter(|f| f.seen && f.id != q.id) {
                let clear = |y: f32| {
                    let to = f.at + Vec3::new(0.0, y, 0.0);
                    w.field.map.line_of_sight(one.eye, to)
                };
                assert!([0.8, 1.2, 1.67].into_iter().any(clear), "{f:?}");
            }
        }
    }

    #[test]
    fn the_shelf_keeps_the_latest() {
        let s = Shelf::default();
        let film = |s: &Shelf| {
            s.put(Clip::Moving(Box::new(Moving {
                field: Arc::new(Field::new(vimfps_core::map::Map::firing_range())),
                names: HashMap::new(),
                again: Again {
                    moments: Vec::new(),
                    zero: 0.0,
                    title: String::new(),
                    said: Vec::new(),
                },
                done: OnceLock::new(),
            })))
        };
        let first = film(&s);
        let stills: Vec<String> = (0..STILLS + 3)
            .map(|_| s.put(Clip::Still(vec![])))
            .collect();
        let has = |n: &String| lock(&s.clips).iter().any(|c| c.0 == *n);
        assert!(has(&first), "pictures do not push films out");
        assert!(!has(&stills[2]) && has(&stills[3]));
        for _ in 0..FILMS {
            film(&s);
        }
        assert!(!has(&first) && has(&stills[3]));
    }
}
