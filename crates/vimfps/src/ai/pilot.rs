//! Plays an AI player's body between the AI's decisions. An AI thinks for
//! seconds; a fight is over in one. So the AI gives orders (where to be, whom
//! to fight and how), and the pilot carries them out tick by tick; or it
//! moves the body exactly as told, step by step. All it goes by is what
//! `World` knows, and all it sends is what a browser sends.

use super::body::{
    Aim, Hands, Walker, Way, hands, hip_range, keys, look_at, obstacles, throw_at, turn,
};
use super::field::{bearing, bearing_of, heading, point, yaw_of};
use super::world::{Kind, Person, Sound, Stage, World};
use vimfps_core::map::PickupKind;
use vimfps_core::math::{Vec3, wrap_angle};
use vimfps_core::rng::Rng;
use vimfps_core::sim::{GRAVITY, RUN_SPEED, SHELL_SPEED, TANK_ENTER, TANK_EYE, TANK_PITCH};
use vimfps_core::weapons::{Gun, MAX_GRENADES, MAX_GUNS, MAX_MEDKITS, Slot};
use vimfps_core::{ClientId, ClientMsg, ServerMsg};

/// Where to be.
#[derive(Debug, Clone, PartialEq)]
pub enum Go {
    /// Here.
    Stay,
    /// Wherever there is something to do: toward shots and people seen, for
    /// what it needs, from place to place otherwise.
    Roam,
    /// The nearest spot out of sight of everyone it knows of.
    Cover,
    /// Well inside the ring's next circle.
    Ring,
    /// A place, as the AI called it.
    To(Vec3, String),
    /// After someone.
    Hunt(ClientId),
    /// Behind someone.
    Flank(ClientId),
    /// The nearest of these items.
    Fetch(PickupKind),
    /// Into the nearest empty tank (or this one).
    Board(Option<u32>),
    /// Out of the tank.
    Leave,
}

/// Whom to shoot at.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Fight {
    Free,
    /// Only those who shot at it lately.
    Return,
    Hold,
    Only(ClientId),
}

/// How to fight.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Style {
    /// Stops and aims at a distance, dodges and fires from the hip up close.
    Auto,
    /// Closes in.
    Push,
    /// Stops and aims, whatever the distance.
    Stand,
    /// Goes on its way, firing from the hip.
    Move,
    /// Breaks off: out of sight.
    Evade,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Orders {
    pub go: Go,
    pub fight: Fight,
    pub style: Style,
    pub sneak: bool,
    pub weapon: Option<Gun>,
    pub heal_below: f32,
    pub retreat_below: f32,
    pub grenades: bool,
    /// Off: it only goes where it is told and does what the steps say; no
    /// fighting, healing or reloading by itself.
    pub autopilot: bool,
}

impl Default for Orders {
    fn default() -> Self {
        Orders {
            go: Go::Roam,
            fight: Fight::Free,
            style: Style::Auto,
            sneak: false,
            weapon: None,
            heal_below: 75.0,
            retreat_below: 20.0,
            grenades: true,
            autopilot: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Move {
    /// Degrees from where it looks: 0 forward, 90 to the right.
    Rel(f32),
    /// A compass bearing.
    Abs(f32),
    /// By the way round to a point.
    To(Vec3),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Look {
    At(ClientId),
    Point(Vec3),
    Bearing(f32),
    /// Degrees to the right of where it looked.
    Turn(f32),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Act {
    Reload,
    Select(Slot),
    /// With this power, or as hard as it takes to get to what it looks at.
    Throw(Option<u32>),
    Pickup,
    /// Into or out of a tank.
    Use,
    /// Takes a medkit out and uses it.
    Heal,
}

/// Keys held for a while, like a person's.
#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    /// It lasts this long, or (not `timed`) until it is done, this long at
    /// the most.
    pub secs: f32,
    pub timed: bool,
    pub metres: Option<f32>,
    pub go: Option<Move>,
    pub look: Option<Look>,
    pub pitch: Option<f32>,
    pub ads: bool,
    pub sneak: bool,
    /// So many rounds (u32::MAX: for as long as the step lasts).
    pub fire: Option<u32>,
    pub act: Option<Act>,
}

/// A number written over somebody in a picture is good for so long (s): an
/// AI takes its time. After one that was in none, it names nobody for a
/// moment, so that looking is quicker than going through them all.
const SHOWN: f64 = 30.0;
const UNSURE: f64 = 3.0;

/// What somebody it has not noticed is called in its pictures. It is made up
/// for these: nobody can name them who has not looked.
struct Mark {
    number: u32,
    id: ClientId,
    /// When a picture had them last, and where.
    at: f64,
    pos: Vec3,
}

/// Aimed at in place of a person: a spot.
const SPOT: ClientId = ClientId::MAX;

/// What is held down this tick.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Keys {
    mx: i8,
    mz: i8,
    sneak: bool,
    ads: bool,
    fire: bool,
}

pub struct Pilot {
    pub w: World,
    pub orders: Orders,
    pub hands: Hands,
    marks: Vec<Mark>,
    /// It names nobody by a number before then.
    unsure: std::cell::Cell<f64>,
    /// How it fought before it named somebody, and when it did.
    before: Fight,
    named_at: f64,
    /// What it is doing, in words.
    pub doing: String,
    /// Metres of the way left, when it is on one.
    pub way_left: Option<f32>,
    pub steps: std::collections::VecDeque<Step>,
    rng: Rng,
    yaw: f32,
    pitch: f32,
    walker: Walker,
    aim: Aim,
    out: Vec<ClientMsg>,
    /// Since the step began: seconds, metres, rounds, and where it began.
    step_t: f32,
    step_m: f32,
    step_yaw: f32,
    step_pitch: f32,
    step_shots: u32,
    /// When, in the step, the grenade was thrown.
    step_threw: Option<f32>,
    /// Where to look for the grenade of this step, and how hard to throw it.
    step_throw: Option<(f32, f32, u32)>,
    last_here: Vec3,
    sent: Option<(Keys, f32, f32)>,
    sent_t: f32,
    /// Until the next command about the things in its hands.
    busy: f32,
    /// Dodging: which way, for how long.
    dodge: (f32, f32),
    /// A spot to get out of sight at, and for how long it is good.
    cover: Option<(Vec3, f32)>,
    /// Hurt or out of rounds, it stays out of the fight for so long.
    shy: f32,
    /// Where it wanders to, why, and for how long.
    wander: Option<(Vec3, String, f32)>,
    /// A grenade about to be thrown: (yaw, pitch, power).
    lob: Option<(f32, f32, u32)>,
    lob_cd: f32,
    /// When someone was last in sight, and whether that has been told.
    foe_at: f64,
    fought: bool,
    low_told: bool,
    /// Trying to get somewhere without coming closer: for how long, and the
    /// least there was left.
    tries: (f32, f32),
    /// Crouching keeps the enemy in sight (looked at now and then).
    crouch: (bool, f32),
}

impl Pilot {
    pub fn new(w: World, level: u8, seed: u64) -> Pilot {
        Pilot {
            w,
            orders: Orders::default(),
            hands: hands(level),
            marks: Vec::new(),
            unsure: std::cell::Cell::new(f64::MIN),
            before: Fight::Free,
            named_at: f64::MIN,
            doing: String::new(),
            way_left: None,
            steps: Default::default(),
            rng: Rng::new(seed),
            yaw: 0.0,
            pitch: 0.0,
            walker: Walker::default(),
            aim: Aim::default(),
            out: Vec::new(),
            step_t: 0.0,
            step_m: 0.0,
            step_yaw: 0.0,
            step_pitch: 0.0,
            step_shots: 0,
            step_threw: None,
            step_throw: None,
            last_here: Vec3::ZERO,
            sent: None,
            sent_t: 0.0,
            busy: 0.0,
            dodge: (1.0, 0.0),
            cover: None,
            shy: 0.0,
            wander: None,
            lob: None,
            lob_cd: 0.0,
            foe_at: f64::MIN,
            fought: false,
            low_told: false,
            tries: (0.0, f32::MAX),
            crouch: (false, 0.0),
        }
    }

    /// Where it looks, in the game's own angles.
    pub fn angles(&self) -> (f32, f32) {
        (self.yaw, self.pitch)
    }

    /// Whether it aims down the sights.
    pub fn aims(&self) -> bool {
        self.sent.as_ref().is_some_and(|s| s.0.ads)
    }

    /// Where it looks: a compass bearing, and degrees up.
    pub fn facing(&self) -> (f32, f32) {
        (bearing_of(self.yaw), self.pitch.to_degrees())
    }

    pub fn recv(&mut self, msg: ServerMsg) {
        if let ServerMsg::Respawn { yaw, .. } = &msg {
            self.yaw = *yaw;
            self.pitch = 0.0;
            self.fresh();
        }
        let started = matches!(msg, ServerMsg::MatchStart { .. });
        self.w.apply(msg);
        if started {
            self.fresh();
        }
        let me = &self.w.me;
        if me.hp < 35.0 && me.alive && !me.watching && !self.low_told {
            self.low_told = true;
            let hp = me.hp;
            self.w.tell(Kind::Low, format!("only {hp:.0} health left"));
        } else if me.hp > 60.0 {
            self.low_told = false;
        }
    }

    /// A new life: what it was told about the old place no longer holds.
    fn fresh(&mut self) {
        if !matches!(self.orders.go, Go::Roam | Go::Ring) {
            self.orders.go = Go::Roam;
        }
        self.steps.clear();
        self.walker.stop();
        self.aim.rest();
        self.cover = None;
        self.shy = 0.0;
        self.wander = None;
        self.lob = None;
        self.fought = false;
        self.sent = None;
    }

    pub fn order(&mut self, o: Orders) {
        if o.go != self.orders.go {
            self.walker.stop();
            self.wander = None;
            self.cover = None;
            self.tries = (0.0, f32::MAX);
        }
        if !matches!(o.fight, Fight::Only(_)) {
            self.before = o.fight;
        } else if o.fight != self.orders.fight {
            self.named_at = self.w.now;
        }
        self.orders = o;
        self.name();
    }

    /// Whom its orders and steps are about, it knows of wherever it sees
    /// them.
    fn name(&mut self) {
        let fight = match self.orders.fight {
            Fight::Only(id) => Some(id),
            _ => None,
        };
        let go = match self.orders.go {
            Go::Hunt(id) | Go::Flank(id) => Some(id),
            _ => None,
        };
        let step = match self.steps.front().and_then(|s| s.look.as_ref()) {
            Some(Look::At(id)) => Some(*id),
            _ => None,
        };
        let named: Vec<ClientId> = [fight, go, step].into_iter().flatten().collect();
        for id in &named {
            if !self.w.named.contains(id) {
                let shown = self.marks.iter().find(|m| m.id == *id);
                self.w.meet(*id, shown.map(|m| (m.at, m.pos)));
            }
        }
        self.w.named = named;
    }

    /// Before a picture: everybody in sight whom it has not noticed gets a
    /// number to be named by.
    pub fn number(&mut self) {
        if self.w.sees_all() || self.w.me.watching {
            return;
        }
        let here = self.w.here();
        let mut far: Vec<(f32, ClientId)> = self
            .w
            .people
            .values()
            .filter(|p| p.alive && p.visible && !p.seen)
            .map(|p| (self.w.whereabouts(p).distance(here), p.id))
            .collect();
        far.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (_, id) in far.into_iter().take(40) {
            let (at, pos) = (self.w.now, self.w.whereabouts(&self.w.people[&id]));
            if let Some(m) = self.marks.iter_mut().find(|m| m.id == id) {
                (m.at, m.pos) = (at, pos);
                continue;
            }
            // (Digits that are not easily taken for one another, and not a
            // number somebody has.)
            const DIGITS: [u32; 6] = [2, 3, 4, 6, 7, 9];
            for n in 0..200 {
                let digits = if n < 100 { 3 } else { 4 };
                let number = (0..digits).fold(0, |v, _| v * 10 + DIGITS[self.rng.below(6)]);
                if !self.w.people.contains_key(&number)
                    && number != self.w.id
                    && self.marks.iter().all(|m| m.number != number)
                {
                    self.marks.push(Mark {
                        number,
                        id,
                        at,
                        pos,
                    });
                    break;
                }
            }
        }
    }

    /// What somebody it has not noticed is called in a picture (0: nothing).
    pub fn mark_of(&self, id: ClientId) -> u32 {
        self.marks
            .iter()
            .find(|m| m.id == id)
            .map_or(0, |m| m.number)
    }

    /// Whom it may mean by a number, to fight, follow or look at them: those
    /// it has noticed lately, and those it has found in a picture.
    pub fn named(&self, n: u32) -> Result<ClientId, String> {
        let w = &self.w;
        let lately = |t: Option<f64>| t.is_some_and(|t| w.now - t < SHOWN);
        let there = w.people.get(&n);
        let none = || Err(format!("there is no player #{n} here"));
        if w.sees_all() || w.me.watching {
            return there.map_or_else(none, |p| Ok(p.id));
        }
        if there.is_some_and(|p| w.named.contains(&n) || lately(p.last_seen)) {
            return Ok(n);
        }
        if there.is_some() {
            return Err(format!(
                "you have not noticed #{n}, so you do not know where they are. Farther off you name people by the number of three digits written over them in a picture (view=around)"
            ));
        }
        if w.now < self.unsure.get() {
            return Err(format!(
                "#{n}: a moment ago you gave a number that was in none of your pictures. Look at the latest one, and try again in a few seconds"
            ));
        }
        if let Some(m) = self.marks.iter().find(|m| m.number == n) {
            return Ok(m.id);
        }
        self.unsure.set(w.now + UNSURE);
        Err(format!(
            "none of your pictures of the last {SHOWN:.0} s has a #{n}: look again at the numbers over the red marks"
        ))
    }

    /// Where it does not notice everybody: once whom it named is down, or
    /// gone for a while, it fights as it did before.
    fn let_go(&mut self) {
        let now = self.w.now;
        let named = std::mem::take(&mut self.w.named);
        self.marks.retain_mut(|m| {
            if named.contains(&m.id) {
                m.at = now;
            }
            now - m.at < SHOWN && self.w.people.get(&m.id).is_some_and(|p| p.alive)
        });
        self.w.named = named;
        let Fight::Only(id) = self.orders.fight else {
            return;
        };
        let lately = |t: f64| now - t < 12.0;
        let there =
            |p: &Person| p.alive && (lately(self.named_at) || p.last_seen.is_some_and(lately));
        if self.w.sees_all() || self.w.people.get(&id).is_some_and(there) {
            return;
        }
        self.orders.fight = self.before;
        let next = match self.before {
            Fight::Free if self.w.range > 0.0 => "you fight whom you notice, as before",
            Fight::Return if self.w.range > 0.0 => "you only shoot back, as before",
            _ => "you fight nobody until you name the next one",
        };
        self.w
            .tell(Kind::Clear, format!("#{id} is down or gone: {next}"));
    }

    pub fn run_steps(&mut self, steps: Vec<Step>) {
        self.steps = steps.into();
        self.begin_step();
    }

    /// One tick: what to send to the host.
    pub fn tick(&mut self, dt: f32) -> Vec<ClientMsg> {
        self.w.advance(dt);
        self.busy = (self.busy - dt).max(0.0);
        self.lob_cd = (self.lob_cd - dt).max(0.0);
        self.shy = (self.shy - dt).max(0.0);
        self.sent_t += dt;
        self.way_left = None;
        let mut k = Keys::default();
        let on = self.w.stage == Stage::Live && self.w.me.alive && !self.w.me.watching;
        self.let_go();
        self.name();
        if on {
            if self.steps.is_empty() {
                self.auto(dt, &mut k);
            } else {
                self.step(dt, &mut k);
            }
        } else {
            self.steps.clear();
            self.aim.rest();
            self.doing = match self.w.stage {
                Stage::Lobby => "waiting for the host to start the match".into(),
                Stage::Countdown(t) => format!("the match starts in {t:.0} s"),
                Stage::Results(t) => format!("the match is over; {t:.0} s of results left"),
                Stage::Live if self.w.me.watching => "watching".into(),
                Stage::Live => format!("down; back in {:.1} s", self.w.me.respawn),
            };
        }
        self.last_here = self.w.here();
        self.send(k);
        std::mem::take(&mut self.out)
    }

    /// The held keys and the view, when they change (and now and then).
    fn send(&mut self, k: Keys) {
        let now = (k, self.yaw, self.pitch);
        if self.sent == Some(now) && self.sent_t < 0.25 {
            return;
        }
        self.sent = Some(now);
        self.sent_t = 0.0;
        self.w.me.sneak = k.sneak;
        self.out.push(ClientMsg::Input {
            mx: k.mx,
            mz: k.mz,
            sneak: k.sneak,
            yaw: self.yaw,
            pitch: self.pitch,
            ads: k.ads,
            zoom: if k.ads { 2 } else { 0 },
            fire: k.fire,
            instant: true,
        });
    }

    fn tell(&mut self, kind: Kind, text: impl Into<String>) {
        self.w.tell(kind, text);
    }

    // -------------------------------------------------- by itself

    fn auto(&mut self, dt: f32, k: &mut Keys) {
        k.sneak = self.orders.sneak;
        if !self.orders.autopilot {
            self.aim.rest();
            return self.travel(dt, k);
        }
        let foe = self.pick();
        if foe.is_some() {
            self.foe_at = self.w.now;
            self.fought = true;
        } else if self.fought && self.w.now - self.foe_at > 2.5 {
            self.fought = false;
            self.tell(Kind::Clear, "nobody in sight any more");
        }
        if self.w.me.tank.is_some() {
            return self.drive(foe, dt, k);
        }
        // A grenade at its feet: away from it, whatever else.
        if let Some(away) = self.grenade_near() {
            self.doing = "running from a grenade".into();
            let dir = self.free_way(away);
            if let Some(id) = foe {
                self.aim_at(id, dt, k);
            }
            self.walk(dir, k);
            return;
        }
        if let Some(id) = foe {
            return self.fight(id, dt, k);
        }
        self.aim.rest();
        if self.lob(dt) {
            return;
        }
        self.tend();
        // Shot at by somebody it has not noticed: out of their sight. Who
        // that is, its player has to find out.
        if !matches!(self.orders.style, Style::Push | Style::Stand)
            && self.w.struck.is_some_and(|(t, _)| self.w.now - t < 3.0)
        {
            self.shy = self.shy.max(1.0);
            self.hide(dt);
        }
        if let Some((goal, dist)) = self.ring_calls() {
            self.doing = format!("back into the ring, {dist:.0} m");
            self.toward(goal, 1.0, dt, k);
            return;
        }
        // Hurt or empty: out of sight first, and back to its orders once
        // that is seen to.
        if (self.shy > 0.0 || self.w.me.heal >= 0.0)
            && !matches!(self.orders.go, Go::Stay | Go::Cover)
        {
            if let Some((spot, _)) = self.cover {
                let way = self.toward(spot, 0.7, dt, k);
                self.doing = if way.there {
                    k.sneak = true;
                    self.busy_with("in cover")
                } else {
                    self.busy_with("running to cover")
                };
                self.face_danger(dt);
                return;
            }
            if self.w.me.heal >= 0.0 {
                self.doing = "healing on the way".into();
            }
        } else if self.shy <= 0.0 {
            self.cover = None;
        }
        self.travel(dt, k);
    }

    fn busy_with(&self, what: &str) -> String {
        if self.w.me.heal >= 0.0 {
            format!("{what}, healing")
        } else if self.w.me.reload >= 0.0 {
            format!("{what}, reloading")
        } else {
            what.into()
        }
    }

    /// Whether the orders let it shoot at someone.
    fn may_shoot(&self, p: &Person) -> bool {
        // (Whom it has named it takes on besides those who come near, where
        // it does not notice everybody.)
        let too = matches!(self.orders.fight, Fight::Only(_)) && !self.w.sees_all();
        self.lets(self.orders.fight, p) || (too && self.lets(self.before, p))
    }

    fn lets(&self, how: Fight, p: &Person) -> bool {
        match how {
            Fight::Free => true,
            Fight::Hold => false,
            Fight::Return => {
                self.w.now - p.hit_me_at < 8.0
                    || (self.w.now - self.w.me.shot_at < 2.0 && self.faces_me(p))
            }
            Fight::Only(id) => p.id == id,
        }
    }

    /// Whether someone looks this way (within 20 degrees).
    pub fn faces_me(&self, p: &Person) -> bool {
        let (yaw, _) = look_at(self.w.whereabouts(p), self.w.here());
        wrap_angle(yaw - p.yaw).abs() < 0.35
    }

    /// How far off someone in sight is, whether it has noticed them or not.
    pub fn how_far(&self, id: ClientId) -> Option<f32> {
        let p = self.w.people.get(&id).filter(|p| p.visible)?;
        Some(self.w.whereabouts(p).distance(self.w.here()))
    }

    /// How far its best gun is of use (m).
    pub fn reach(&self) -> f32 {
        self.w
            .me
            .inv
            .guns
            .iter()
            .filter(|g| g.ammo + g.reserve > 0)
            .map(|g| match g.gun {
                Gun::Sr => 250.0,
                Gun::Ar => 110.0,
                Gun::Smg => 60.0,
                Gun::Sg => 22.0,
            })
            .fold(0.0, f32::max)
    }

    /// Whom to take on, of those in sight.
    fn pick(&self) -> Option<ClientId> {
        let here = self.w.here();
        let driving = self.w.me.tank.is_some();
        let reach = if driving {
            220.0
        } else {
            self.reach().max(12.0)
        };
        self.w
            .in_sight()
            .filter(|p| self.may_shoot(p))
            .filter_map(|p| {
                let d = (self.w.whereabouts(p) - here).length();
                let hot = self.w.now - p.hit_me_at < 3.0;
                if d > reach && !hot {
                    return None;
                }
                let mut s = 200.0 - d;
                if hot {
                    s += 40.0;
                }
                if self.faces_me(p) {
                    s += 25.0;
                }
                s += p.dealt * 0.5;
                if self.aim.on == Some(p.id) {
                    s += 25.0;
                }
                if self.orders.fight == Fight::Only(p.id) {
                    s += 60.0;
                }
                if p.tank.is_some() && !driving {
                    s -= 80.0;
                }
                if p.head_only {
                    s -= 10.0;
                }
                Some((p.id, s))
            })
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(id, _)| id)
    }

    /// Away from the nearest live grenade, when it is close and in the open.
    fn grenade_near(&self) -> Option<Vec3> {
        let here = self.w.here();
        self.w
            .grenades
            .iter()
            .map(|g| Vec3::new(g.x, g.y, g.z))
            .filter(|g| {
                g.distance(here) < 7.5
                    && self.w.field.map.line_of_sight(
                        *g + Vec3::new(0.0, 0.3, 0.0),
                        here + Vec3::new(0.0, 1.0, 0.0),
                    )
            })
            .min_by(|a, b| a.distance(here).total_cmp(&b.distance(here)))
            .map(|g| {
                let d = Vec3::new(here.x - g.x, 0.0, here.z - g.z);
                if d.length_xz() < 0.2 {
                    heading(bearing_of(self.yaw) + 180.0)
                } else {
                    d.normalize()
                }
            })
    }

    /// The open way nearest to a direction.
    fn free_way(&self, dir: Vec3) -> Vec3 {
        let here = self.w.here();
        let deg = bearing(dir);
        for t in [0.0f32, 25.0, -25.0, 50.0, -50.0, 80.0, -80.0, 110.0, -110.0] {
            let d = heading(deg + t);
            if self.w.field.foot().clear_line(here, here + d * 3.0) {
                return d;
            }
        }
        dir
    }

    fn walk(&self, dir: Vec3, k: &mut Keys) {
        (k.mx, k.mz) = keys(self.yaw, dir);
    }

    /// Walks toward a point by the way round, looking where it goes (or
    /// where danger is).
    fn toward(&mut self, goal: Vec3, near: f32, dt: f32, k: &mut Keys) -> Way {
        let but = match self.orders.go {
            Go::Board(_) => self.nearest_tank().map(|t| t.0),
            _ => None,
        };
        let round = obstacles(&self.w.tanks, but);
        let field = self.w.field.clone();
        let here = self.w.here();
        let way = self
            .walker
            .go(field.foot(), here, goal, near, &round, &mut self.rng, dt);
        self.way_left = Some(way.left);
        if !way.there {
            if !self.face_danger(dt) {
                let deg = bearing(way.dir);
                self.yaw = turn(self.yaw, yaw_of(deg), self.hands.turn.max(4.0) * dt);
                self.pitch *= 1.0 - (dt * 4.0).min(1.0);
            }
            self.walk(way.dir, k);
        }
        way
    }

    /// Looks to where someone was seen or heard a moment ago.
    fn face_danger(&mut self, dt: f32) -> bool {
        let here = self.w.here();
        let now = self.w.now;
        let seen = self
            .w
            .people
            .values()
            .filter(|p| p.alive && p.last_seen.is_some_and(|t| now - t < 4.0))
            .map(|p| (p.last_at + p.last_vel * 0.6, (p.last_at - here).length()))
            .filter(|(_, d)| *d < 90.0)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(p, _)| p);
        let at = seen.or_else(|| {
            self.w
                .noises
                .iter()
                .rev()
                .find(|n| {
                    now - n.at < 2.0 && n.sound != Sound::Blast && (n.pos - here).length() < 45.0
                })
                .map(|n| n.pos)
        });
        let Some(at) = at else { return false };
        let (yaw, pitch) = look_at(self.w.eye(), at + Vec3::new(0.0, 1.3, 0.0));
        let step = self.hands.turn * dt;
        self.yaw = turn(self.yaw, yaw, step);
        self.pitch += (pitch - self.pitch).clamp(-step, step);
        true
    }

    // -------------------------------------------------- fighting

    /// Turns to someone, and fires when on target. Whether it fired (or
    /// would, with rounds in the gun).
    fn aim_at(&mut self, id: ClientId, dt: f32, k: &mut Keys) -> bool {
        let Some(p) = self.w.people.get(&id).cloned() else {
            return false;
        };
        let at = self.w.whereabouts(&p);
        let eye = self.w.eye();
        let dist = (at - eye).length().max(0.5);
        let gun = self.w.me.inv.gun_index().map(|i| self.w.me.inv.guns[i]);
        let speed = gun.map_or(880.0, |g| g.gun.stats().muzzle_velocity);
        let t = dist / speed;
        let mut to = at;
        if self.hands.lead {
            to += (p.vel - self.w.me.vel) * t;
            to.y += 0.5 * GRAVITY * t * t;
        }
        let side = Vec3::new(-(at.z - eye.z), 0.0, at.x - eye.x).normalize();
        let across = (p.vel - self.w.me.vel).dot(side) / dist;
        let off = self
            .aim
            .at(id, dist, across, &self.hands, &mut self.rng, dt);
        // The head once the aim is good enough for it, or when there is
        // nothing else to see.
        let fine = off.0.hypot(off.1).max(self.hands.fine) * dist;
        let up = if p.tank.is_some() {
            1.2
        } else if p.head_only || (fine < 0.25 && gun.is_none_or(|g| g.gun != Gun::Sg)) {
            p.head()
        } else {
            p.chest() + 0.12
        };
        to.y += up;
        let (yaw, pitch) = look_at(eye, to);
        let (yaw, pitch) = (yaw + off.0, pitch + off.1);
        let step = self.hands.turn * dt;
        self.yaw = turn(self.yaw, yaw, step);
        self.pitch = (self.pitch + (pitch - self.pitch).clamp(-step, step)).clamp(-1.45, 1.45);
        let err = wrap_angle(yaw - self.yaw).hypot(pitch - self.pitch);
        let wide = if p.tank.is_some() { 1.5 } else { 0.3 };
        let on = p.seen && self.aim.wait <= 0.0 && err < (wide / dist).max(0.006);
        if !on {
            return false;
        }
        let Some(g) = gun else { return false };
        if g.ammo == 0 || self.w.me.reload >= 0.0 || self.w.me.heal >= 0.0 {
            return true;
        }
        let st = g.gun.stats();
        if st.auto {
            k.fire = true;
        } else if self.w.now - self.w.me.fired_at >= st.interval as f64 - 0.02 {
            self.out.push(ClientMsg::Trigger);
        }
        true
    }

    /// The gun for a distance: takes it in hand. None: not a round left.
    fn arm(&mut self, dist: f32) -> Option<Gun> {
        let inv = &self.w.me.inv;
        let h = &self.hands;
        let near_gun = |g: Gun| 3.0 - h.time_to_kill(g, dist, h.usual()).min(6.0);
        let held = inv.gun_index();
        let (i, g) = inv
            .guns
            .iter()
            .enumerate()
            .filter(|(_, g)| g.ammo + g.reserve > 0)
            .map(|(i, g)| {
                let mut s: f32 = near_gun(g.gun);
                if self.orders.weapon == Some(g.gun) {
                    s += 10.0;
                }
                if held == Some(i) {
                    s += 0.3;
                }
                if g.ammo == 0 {
                    s -= 20.0;
                }
                (i, *g, s)
            })
            .max_by(|a, b| a.2.total_cmp(&b.2))
            .map(|(i, g, _)| (i, g))?;
        if held != Some(i) {
            self.select(if i == 0 { Slot::Gun0 } else { Slot::Gun1 });
        } else if g.ammo == 0 && self.w.me.reload < 0.0 && self.busy <= 0.0 {
            self.out.push(ClientMsg::Reload);
            self.busy = 0.25;
        }
        Some(g.gun)
    }

    fn select(&mut self, slot: Slot) {
        if self.busy > 0.0 || self.w.me.inv.sel == slot {
            return;
        }
        self.out.push(ClientMsg::Select { slot });
        self.busy = 0.15;
        // (Known before the next snapshot tells.)
        self.w.me.inv.select(slot);
        self.w.me.reload = -1.0;
        self.w.me.heal = -1.0;
    }

    /// The eyes of everyone in sight, or seen a moment ago; the nearest
    /// first.
    fn eyes(&self, within: f64) -> Vec<Vec3> {
        let here = self.w.here();
        let now = self.w.now;
        let mut v: Vec<Vec3> = self
            .w
            .people
            .values()
            .filter(|p| p.alive && p.last_seen.is_some_and(|t| now - t <= within))
            .map(|p| {
                let at = if p.seen {
                    self.w.whereabouts(p)
                } else {
                    p.last_at
                };
                let up = if p.tank.is_some() {
                    TANK_EYE
                } else if p.sneak {
                    1.15
                } else {
                    1.6
                };
                at + Vec3::new(0.0, up, 0.0)
            })
            .collect();
        // Whoever hit it from farther off than it notices people is over
        // there somewhere.
        if let Some((t, way)) = self.w.struck
            && now - t <= within
        {
            let at = here + way * 40.0;
            v.push(self.w.field.ground(at.x, at.z) + Vec3::new(0.0, 1.6, 0.0));
        }
        v.sort_by(|a, b| a.distance(here).total_cmp(&b.distance(here)));
        v.truncate(5);
        v
    }

    /// A spot out of everyone's sight, worked out anew now and then.
    fn hide(&mut self, dt: f32) -> Option<Vec3> {
        if let Some((spot, t)) = &mut self.cover {
            *t -= dt;
            if *t > 0.0 {
                return Some(*spot);
            }
        }
        let eyes = self.eyes(3.0);
        let found = self
            .w
            .field
            .cover(self.w.here(), &eyes, 28.0)
            .map(|(p, _)| p);
        self.cover = found.map(|p| (p, 0.8));
        found
    }

    fn fight(&mut self, id: ClientId, dt: f32, k: &mut Keys) {
        let p = self.w.people[&id].clone();
        let here = self.w.here();
        let dist = (self.w.whereabouts(&p) - here).length();
        let hp = self.w.me.hp;
        let style = self.orders.style;
        // A heal under way goes on out of sight only.
        let gun = self.arm(dist);
        let ready = self
            .w
            .me
            .inv
            .gun_index()
            .is_some_and(|i| self.w.me.inv.guns[i].ammo > 0)
            && self.w.me.reload < 0.0;
        let name = self.w.name_of(id);
        let armoured = p.tank.is_some();
        // Out of its gun's range the other has the better of it.
        let outranged = dist > self.reach() && style != Style::Stand;
        let why = if style == Style::Evade {
            Some("as told")
        } else if armoured {
            Some("a tank")
        } else if !ready && dist > 4.0 {
            Some("reloading")
        } else if style != Style::Push
            && hp < self.orders.retreat_below
            && self.better_run(&p, dist, gun, dt)
        {
            Some("hurt")
        } else if outranged {
            Some("too far to hit")
        } else {
            None
        };
        let shy = why.is_some();
        if shy {
            self.shy = 2.5;
        }
        // A grenade is what hurts a tank.
        if armoured && self.lob_ready() && (8.0..30.0).contains(&dist) {
            self.plan_lob(self.w.whereabouts(&p));
        }
        if self.lob(dt) {
            return;
        }
        // (The ring hurts less than a gun: first the fight, then in.)
        let ring = if style == Style::Move {
            self.ring_calls().map(|(g, _)| g)
        } else {
            None
        };
        let goal = if shy {
            self.hide(dt)
        } else if ring.is_some() {
            ring
        } else if style == Style::Move {
            self.goal()
        } else {
            None
        };
        if let Some(goal) = goal {
            let round = obstacles(&self.w.tanks, None);
            let field = self.w.field.clone();
            let way = self
                .walker
                .go(field.foot(), here, goal, 0.6, &round, &mut self.rng, dt);
            self.way_left = Some(way.left);
            self.aim_at(id, dt, k);
            if !way.there {
                self.walk(way.dir, k);
                self.doing = match (ring.is_some(), why) {
                    (true, _) => format!("back into the ring, firing at {name}"),
                    (_, Some(why)) => format!("out of sight ({why}): {name} at {dist:.0} m"),
                    _ => format!("on its way, firing at {name}"),
                };
                return;
            }
            // There, and still in sight: it has to fight.
        }
        let hip = gun.map_or(0.0, hip_range);
        let close = match style {
            Style::Stand => false,
            Style::Push => gun != Some(Gun::Sr),
            _ => dist < hip,
        };
        if close {
            self.aim_at(id, dt, k);
            self.doing = format!("fighting {name} up close, {dist:.0} m");
            // In, round, and never in one place.
            self.dodge.1 -= dt;
            if self.dodge.1 <= 0.0 {
                self.dodge = (-self.dodge.0, self.rng.range(0.3, 0.8));
            }
            let best = match gun {
                Some(Gun::Sg) => 3.5,
                _ => 5.0,
            };
            let to = Vec3::new(p.last_at.x - here.x, 0.0, p.last_at.z - here.z).normalize();
            let side = Vec3::new(-to.z, 0.0, to.x) * self.dodge.0;
            let push = if dist > hip.max(best) * 1.3 {
                1.6
            } else if dist > best {
                0.6
            } else if dist < 2.0 {
                -0.5
            } else {
                0.0
            };
            let dir = (side + to * push).normalize();
            let field = self.w.field.clone();
            if field.foot().clear_line(here, here + dir * 1.2) {
                self.walk(dir, k);
            } else {
                self.dodge = (-self.dodge.0, self.rng.range(0.3, 0.8));
                let round = self.free_way(to);
                self.walk(if push > 0.0 { round } else { -side }, k);
            }
            return;
        }
        // Until it has turned to them and is ready to fire, it had better not
        // stand still. (Against people: they have only keys to follow it
        // with. A bot aims ahead; there it is better off down at once.)
        let (to, _) = look_at(here, self.w.whereabouts(&p));
        let off = wrap_angle(to - self.yaw).abs();
        if !p.bot && style != Style::Stand && (self.aim.wait > 0.08 || off > 0.35) {
            self.aim_at(id, dt, k);
            k.fire = false;
            self.sidestep(&p, dt, k);
            self.doing = format!("turning to {name}, {dist:.0} m");
            return;
        }
        // Aiming, one cannot walk: down, then, if that keeps the enemy in
        // sight (less of it to hit).
        k.ads = true;
        self.crouch.1 -= dt;
        if self.crouch.1 <= 0.0 {
            let low = here + Vec3::new(0.0, 1.15, 0.0);
            let up = if p.head_only { p.head() } else { p.chest() };
            let to = self.w.whereabouts(&p) + Vec3::new(0.0, up, 0.0);
            let sees = self.w.field.map.line_of_sight(low, to)
                && !self.w.tank_between(low, to, [None, p.tank]);
            self.crouch = (sees, 0.25);
        }
        k.sneak = self.crouch.0;
        self.aim_at(id, dt, k);
        self.doing = format!("aiming at {name}, {dist:.0} m");
    }

    /// To the side of someone, one way for a moment, then the other.
    fn sidestep(&mut self, p: &Person, dt: f32, k: &mut Keys) {
        let here = self.w.here();
        self.dodge.1 -= dt;
        if self.dodge.1 <= 0.0 {
            self.dodge = (-self.dodge.0, self.rng.range(0.3, 0.8));
        }
        let to = Vec3::new(p.last_at.x - here.x, 0.0, p.last_at.z - here.z).normalize();
        let side = Vec3::new(-to.z, 0.0, to.x);
        let field = self.w.field.clone();
        for s in [self.dodge.0, -self.dodge.0] {
            if field.foot().clear_line(here, here + side * (s * 1.2)) {
                self.dodge.0 = s;
                return self.walk(side * s, k);
            }
        }
    }

    /// Hurt: whether it is sooner out of sight than the other is dead. (A
    /// back turned to someone who is on target is the end of it.)
    fn better_run(&mut self, p: &Person, dist: f32, gun: Option<Gun>, dt: f32) -> bool {
        let Some(gun) = gun else { return true };
        let kill = self.aim.wait.max(0.0)
            + gun.stats().interval
            + self.hands.time_to_kill(gun, dist, self.aim.size) * p.hp_guess() / 100.0;
        let here = self.w.here();
        let run = match self.hide(dt) {
            Some(spot) => (spot - here).length_xz() / RUN_SPEED,
            None => f32::MAX,
        };
        let seen = self.faces_me(p) || self.w.now - p.hit_me_at < 1.0;
        run < kill || (!seen && run < 1.5)
    }

    fn lob_ready(&self) -> bool {
        self.orders.grenades
            && self.lob.is_none()
            && self.lob_cd <= 0.0
            && self.w.me.inv.grenades > 0
            && self.w.me.tank.is_none()
    }

    fn plan_lob(&mut self, at: Vec3) {
        let eye = self.w.eye();
        if (at - eye).length_xz() < 8.5 {
            return;
        }
        if let Some((yaw, pitch, power, off)) = throw_at(&self.w.field, eye, at, Vec3::ZERO)
            && off < 3.5
        {
            self.lob = Some((yaw, pitch, power));
        } else {
            // Not from here; not again at once.
            self.lob_cd = 1.0;
        }
    }

    /// Throws the grenade it means to: turns, throws. Whether it is at it.
    fn lob(&mut self, dt: f32) -> bool {
        // After someone who has just ducked out of sight, not far.
        if self.lob.is_none() && self.lob_ready() && self.w.in_sight().next().is_none() {
            let here = self.w.here();
            let now = self.w.now;
            let at = self
                .w
                .people
                .values()
                .filter(|p| p.alive && self.may_shoot(p))
                .filter(|p| p.last_seen.is_some_and(|t| (0.5..3.5).contains(&(now - t))))
                .map(|p| (p.last_at + p.last_vel * 0.8, (p.last_at - here).length()))
                .filter(|(_, d)| (9.0..27.0).contains(d))
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(p, _)| p);
            if let Some(at) = at {
                self.plan_lob(at);
            }
        }
        let Some((yaw, pitch, power)) = self.lob else {
            return false;
        };
        self.doing = "throwing a grenade".into();
        let step = self.hands.turn * 1.3 * dt;
        self.yaw = turn(self.yaw, yaw, step);
        self.pitch += (pitch - self.pitch).clamp(-step, step);
        if wrap_angle(yaw - self.yaw).abs() < 0.03 && (pitch - self.pitch).abs() < 0.03 {
            // (The view first: the host throws along what it knows.)
            self.sent = None;
            self.send(Keys::default());
            self.out.push(ClientMsg::Throw { power });
            self.w.me.inv.grenades = self.w.me.inv.grenades.saturating_sub(1);
            self.lob = None;
            self.lob_cd = 4.0;
        }
        true
    }

    // -------------------------------------------------- looking after itself

    /// With nobody in sight: heals, reloads, takes the right gun in hand.
    fn tend(&mut self) {
        let calm = self.w.now - self.foe_at;
        let me = &self.w.me;
        if me.heal >= 0.0 || self.busy > 0.0 {
            return;
        }
        if me.hp < self.orders.heal_below && me.inv.medkits > 0 && calm > 0.5 {
            if me.inv.sel == Slot::Medkit {
                self.out.push(ClientMsg::Trigger);
                self.busy = 0.3;
            } else {
                self.select(Slot::Medkit);
            }
            self.shy = self.shy.max(1.0);
            return;
        }
        if me.reload >= 0.0 {
            return;
        }
        let guns = me.inv.guns.clone();
        let held = me.inv.gun_index();
        // Topping up: the one in hand, then the other.
        let short = |i: usize, share: f32| {
            guns.get(i).is_some_and(|g| {
                g.reserve > 0 && (g.ammo as f32) < g.gun.stats().mag as f32 * share
            })
        };
        let share = if calm > 3.0 { 1.0 } else { 0.8 };
        if let Some(i) = held
            && short(i, share)
        {
            self.out.push(ClientMsg::Reload);
            self.busy = 0.25;
            return;
        }
        let other = held.map_or(0, |i| 1 - i.min(1));
        if calm > 5.0 && short(other, 1.0) {
            self.select(if other == 0 { Slot::Gun0 } else { Slot::Gun1 });
            return;
        }
        // The gun for whatever may come round the corner.
        if held.is_none() || calm > 1.0 {
            let far = if self.w.field.inside(self.w.here()).is_some() {
                7.0
            } else {
                25.0
            };
            self.arm(far);
        }
    }

    /// Outside the ring, or about to be: where to go, and how far that is.
    fn ring_calls(&self) -> Option<(Vec3, f32)> {
        let r = self.w.ring.as_ref()?;
        let here = self.w.here();
        let now_out = (here.x - r.x).hypot(here.z - r.z) - (r.r - 2.0);
        let next_out = (here.x - r.nx).hypot(here.z - r.nz) - (r.nr - 3.0);
        let speed = if self.w.me.tank.is_some() { 7.0 } else { 5.0 };
        // It closes in on the next circle all through its shrinking: go in
        // time to be there when it begins (or at once when it has begun).
        let late =
            next_out > 0.0 && r.t >= 0.0 && (r.shrinking || next_out * 1.4 / speed + 3.0 > r.t);
        if now_out <= 0.0 && !late {
            return None;
        }
        let inside = |cx: f32, cz: f32, rad: f32| {
            let d = Vec3::new(here.x - cx, 0.0, here.z - cz);
            let l = d.length_xz().max(1e-3);
            let k = (rad * 0.8).min(l) / l;
            self.w.field.ground(cx + d.x * k, cz + d.z * k)
        };
        let goal = if r.t >= 0.0 {
            inside(r.nx, r.nz, r.nr)
        } else {
            inside(r.x, r.z, r.r)
        };
        Some((goal, (goal - here).length_xz()))
    }

    // -------------------------------------------------- getting about

    fn nearest_tank(&self) -> Option<(u32, Vec3)> {
        let here = self.w.here();
        let want = match self.orders.go {
            Go::Board(id) => id,
            _ => None,
        };
        self.w
            .tanks
            .iter()
            .filter(|t| t.driver.is_none() && want.is_none_or(|w| w == t.id))
            .map(|t| (t.id, Vec3::new(t.x, t.y, t.z)))
            .min_by(|a, b| {
                (a.1 - here)
                    .length_xz()
                    .total_cmp(&(b.1 - here).length_xz())
            })
    }

    fn nearest_item(&self, kind: PickupKind, within: f32) -> Option<Vec3> {
        let here = self.w.here();
        let ring = self.w.ring.as_ref();
        self.w
            .pickups
            .iter()
            .filter(|p| p.kind == kind)
            // Not outside the ring: it costs more than it brings.
            .filter(|p| ring.is_none_or(|r| (p.x - r.x).hypot(p.z - r.z) < r.r))
            .map(|p| self.w.field.ground(p.x, p.z))
            .map(|p| (p, (p - here).length_xz()))
            .filter(|(_, d)| *d < within)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(p, _)| p)
    }

    /// Where its orders take it now, if anywhere (for a fight on the way).
    fn goal(&self) -> Option<Vec3> {
        match &self.orders.go {
            Go::To(p, _) => Some(*p),
            Go::Fetch(k) => self.nearest_item(*k, 1000.0),
            Go::Board(_) => self.nearest_tank().map(|t| t.1),
            Go::Hunt(id) | Go::Flank(id) => self.w.people.get(id).map(|p| p.last_at),
            Go::Roam => self.wander.as_ref().map(|w| w.0),
            Go::Ring => self.ring_calls().map(|r| r.0),
            Go::Stay | Go::Cover | Go::Leave => None,
        }
    }

    fn done(&mut self, text: String) {
        self.tell(Kind::Arrived, text);
        self.orders.go = Go::Stay;
        self.walker.stop();
    }

    /// What it was told cannot be done. The next order takes seconds: until
    /// then better about than standing in the open.
    fn give_up(&mut self, text: String) {
        self.tell(Kind::Stuck, format!("{text}; you roam on"));
        self.orders.go = Go::Roam;
        self.walker.stop();
        self.wander = None;
        self.cover = None;
    }

    /// Keeps count of a way it does not get along on. True: hopeless.
    fn hopeless(&mut self, way: &Way, dt: f32) -> bool {
        if way.left < self.tries.1 - 1.0 {
            self.tries = (0.0, way.left);
        } else {
            self.tries.0 += dt;
        }
        if self.tries.0 > 9.0 {
            self.tries = (0.0, f32::MAX);
            return true;
        }
        false
    }

    fn travel(&mut self, dt: f32, k: &mut Keys) {
        let healing = self.w.me.heal >= 0.0;
        match self.orders.go.clone() {
            Go::Stay => {
                self.doing = self.busy_with("holding this spot");
                self.face_danger(dt);
            }
            Go::Roam => self.roam(dt, k),
            Go::Cover => {
                let spot = match self.cover {
                    Some((p, _)) => Some(p),
                    None => {
                        let mut eyes = self.eyes(20.0);
                        if eyes.is_empty() {
                            let up = Vec3::new(0.0, 1.6, 0.0);
                            eyes = self
                                .w
                                .noises
                                .iter()
                                .rev()
                                .take(3)
                                .map(|n| n.pos + up)
                                .collect();
                        }
                        if eyes.is_empty() {
                            // Nobody known: from the middle of the field.
                            let c = self.w.ring.as_ref().map_or((0.0, 0.0), |r| (r.nx, r.nz));
                            eyes.push(self.w.field.ground(c.0, c.1) + Vec3::new(0.0, 1.6, 0.0));
                        }
                        let found = self.w.field.cover(self.w.here(), &eyes, 45.0).map(|c| c.0);
                        self.cover = found.map(|p| (p, 1e9));
                        found
                    }
                };
                let Some(spot) = spot else {
                    return self.give_up("no cover within reach".into());
                };
                let way = self.toward(spot, 0.7, dt, k);
                self.doing = self.busy_with("going to cover");
                if way.there {
                    k.sneak = true;
                    self.done("you are in cover".into());
                } else if self.hopeless(&way, dt) {
                    self.give_up("could not get to cover".into());
                }
            }
            Go::Ring => {
                let Some(r) = self.w.ring.clone() else {
                    return self.done("there is no ring in this match".into());
                };
                let here = self.w.here();
                let (cx, cz, rad) = (r.nx, r.nz, r.nr);
                let d = Vec3::new(here.x - cx, 0.0, here.z - cz);
                if d.length_xz() < rad * 0.75 {
                    return self.done("you are well inside the next circle".into());
                }
                let n = d.normalize() * (rad * 0.7);
                let goal = self.w.field.ground(cx + n.x, cz + n.z);
                let way = self.toward(goal, 2.0, dt, k);
                self.doing = format!("into the next circle, {:.0} m", way.left);
                if way.there {
                    self.done("you are well inside the next circle".into());
                } else if self.hopeless(&way, dt) {
                    self.give_up("could not get into the next circle".into());
                }
            }
            Go::To(p, label) => {
                let way = self.toward(p, 1.0, dt, k);
                self.doing = format!("on the way to {label}, {:.0} m", way.left);
                if way.there {
                    self.done(format!("you are at {label}"));
                } else if way.lost || self.hopeless(&way, dt) {
                    self.give_up(format!("there is no way to {label}"));
                }
            }
            Go::Hunt(id) | Go::Flank(id) => {
                self.hunt(id, matches!(self.orders.go, Go::Flank(_)), dt, k)
            }
            Go::Fetch(kind) => self.fetch(kind, dt, k),
            Go::Board(_) => {
                let Some((_, at)) = self.nearest_tank() else {
                    return self.give_up("no empty tank on the field".into());
                };
                let here = self.w.here();
                if (at - here).length_xz() < TANK_ENTER - 0.6 {
                    if self.busy <= 0.0 {
                        self.out.push(ClientMsg::Use);
                        self.busy = 0.4;
                    }
                    self.doing = "getting into the tank".into();
                    return;
                }
                let way = self.toward(at, TANK_ENTER - 1.0, dt, k);
                self.doing = format!("on the way to a tank, {:.0} m", way.left);
                if self.hopeless(&way, dt) {
                    self.give_up("could not get to the tank".into());
                }
            }
            Go::Leave => self.done("you are not in a tank".into()),
        }
        if healing && self.w.me.heal >= 0.0 {
            // (Walking on does not stop a heal.)
            self.doing = format!("{}, healing", self.doing);
        }
    }

    fn fetch(&mut self, kind: PickupKind, dt: f32, k: &mut Keys) {
        let what = item_name(kind);
        let inv = &self.w.me.inv;
        let gun = gun_kind(kind);
        let full = match kind {
            PickupKind::Medkit => inv.medkits >= MAX_MEDKITS,
            PickupKind::Grenade => inv.grenades >= MAX_GRENADES,
            PickupKind::Ammo => inv
                .guns
                .iter()
                .all(|g| g.reserve >= g.gun.stats().reserve_max),
            _ => gun.is_some_and(|g| {
                inv.guns
                    .iter()
                    .any(|s| s.gun == g && s.reserve >= g.stats().reserve_max)
            }),
        };
        if full {
            return self.done(format!("you carry all the {what} you can"));
        }
        let Some(at) = self.nearest_item(kind, 1000.0) else {
            return self.give_up(format!("no {what} on the field now"));
        };
        let here = self.w.here();
        if (at - here).length_xz() < 1.4 {
            let Some(gun) = gun else {
                self.doing = format!("taking the {what}");
                // (Taken by walking over it.)
                let way = self.toward(at, 0.3, dt, k);
                if way.there || (at - here).length_xz() < 1.0 {
                    self.done(format!("you have the {what}"));
                }
                return;
            };
            if self.busy <= 0.0 {
                self.swap_out();
                self.out.push(ClientMsg::Pickup);
                self.busy = 0.4;
                self.done(format!("you have the {}", gun.stats().name));
            }
            return;
        }
        let way = self.toward(at, 0.6, dt, k);
        self.doing = format!("on the way to the nearest {what}, {:.0} m", way.left);
        if way.lost || self.hopeless(&way, dt) {
            self.give_up(format!("could not get to the {what}"));
        }
    }

    /// With both hands full a gun taken up replaces the one in hand: put the
    /// one it can best do without there.
    fn swap_out(&mut self) {
        let inv = &self.w.me.inv;
        if inv.guns.len() < MAX_GUNS {
            return;
        }
        let worth = |i: usize| {
            let g = inv.guns[i];
            let kind = match g.gun {
                Gun::Ar => 4,
                Gun::Sr => 3,
                Gun::Smg => 2,
                Gun::Sg => 1,
            };
            let rounds = if g.ammo + g.reserve == 0 { 0 } else { 10 };
            let told = if self.orders.weapon == Some(g.gun) {
                100
            } else {
                0
            };
            kind + rounds + told
        };
        let slot = if worth(0) <= worth(1) {
            Slot::Gun0
        } else {
            Slot::Gun1
        };
        if inv.sel != slot {
            self.out.push(ClientMsg::Select { slot });
            self.w.me.inv.select(slot);
        }
    }

    fn hunt(&mut self, id: ClientId, flank: bool, dt: f32, k: &mut Keys) {
        let name = self.w.name_of(id);
        let Some(p) = self.w.people.get(&id).cloned() else {
            return self.give_up(format!("{name} has left the match"));
        };
        if !p.alive {
            self.doing = format!("waiting for {name} to be back on the field");
            return;
        }
        let here = self.w.here();
        let Some(when) = p.last_seen else {
            return self.give_up(format!("you do not know where {name} is"));
        };
        let at = if p.seen {
            self.w.whereabouts(&p)
        } else {
            p.last_at
        };
        let dist = (at - here).length_xz();
        if flank && dist > 6.0 {
            let behind = self.wander.as_ref().map(|w| (w.0, w.2));
            let spot = match behind {
                Some((s, t)) if t > 0.0 => {
                    if let Some(w) = &mut self.wander {
                        w.2 -= dt;
                    }
                    s
                }
                _ => {
                    let s = self.behind(&p, at);
                    self.wander = Some((s, "behind them".into(), 3.0));
                    s
                }
            };
            let way = self.toward(spot, 1.5, dt, k);
            self.doing = format!("getting behind {name}, {:.0} m", way.left);
            if way.there {
                self.done(format!("you are behind where {name} was"));
            } else if self.hopeless(&way, dt) {
                self.give_up(format!("could not get behind {name}"));
            }
            return;
        }
        let near = if p.seen { 8.0 } else { 2.0 };
        let way = self.toward(at, near, dt, k);
        self.doing = if p.seen {
            format!("closing in on {name}, {dist:.0} m")
        } else {
            format!(
                "to where {name} was {:.0} s ago, {:.0} m",
                self.w.now - when,
                way.left
            )
        };
        if way.there && !p.seen {
            self.give_up(format!("{name} is no longer where you last saw them"));
        } else if way.lost || self.hopeless(&way, dt) {
            self.give_up(format!("could not get to {name}"));
        }
    }

    /// A spot behind someone, by the way on which it is seen least.
    fn behind(&self, p: &Person, at: Vec3) -> Vec3 {
        let here = self.w.here();
        let field = &self.w.field;
        let back = bearing_of(p.yaw) + 180.0;
        let eye = at + Vec3::new(0.0, 1.6, 0.0);
        let mut best = (f32::MAX, at);
        for t in [0.0f32, 35.0, -35.0, 60.0, -60.0] {
            let d = heading(back + t);
            let q = field.ground(at.x + d.x * 13.0, at.z + d.z * 13.0);
            if !field.foot().walkable(q) {
                continue;
            }
            let Some(path) = field.foot().path(here, q, vimfps_core::nav::BUDGET / 4) else {
                continue;
            };
            // (Right behind them is worth a longer way.)
            let mut cost = t.abs() * 0.2;
            let mut from = here;
            for c in path {
                let leg = c - from;
                let len = leg.length_xz();
                let n = (len / 4.0).ceil().max(1.0) as usize;
                for i in 1..=n {
                    let s = from + leg * (i as f32 / n as f32);
                    let s = field.ground(s.x, s.z);
                    let open = field.exposed(s, &[eye]);
                    cost += len / n as f32 * if open { 3.0 } else { 1.0 };
                }
                from = c;
            }
            if cost < best.0 {
                best = (cost, q);
            }
        }
        best.1
    }

    /// Goes where there is something to do.
    fn roam(&mut self, dt: f32, k: &mut Keys) {
        let here = self.w.here();
        let now = self.w.now;
        let keep = self.wander.as_mut().is_some_and(|w| {
            w.2 -= dt;
            w.2 > 0.0 && (w.0 - here).length_xz() > 2.5
        });
        // Something new to go by is looked for now and then, not each tick.
        let look = !keep || (now * 2.0).fract() < (dt as f64) * 2.0;
        if look && let Some((p, why, secs)) = self.calling(!keep) {
            let same = self
                .wander
                .as_ref()
                .is_some_and(|w| w.1 == why && (w.0 - p).length_xz() < 6.0);
            if !same {
                self.wander = Some((p, why, secs));
            }
        }
        let Some((goal, why, _)) = self.wander.clone() else {
            self.doing = "looking around".into();
            return;
        };
        let gun_here = gun_words()
            .iter()
            .any(|(w, _)| why == format!("for the {w}"));
        if gun_here && (goal - here).length_xz() < 1.6 {
            if self.busy <= 0.0 {
                self.swap_out();
                self.out.push(ClientMsg::Pickup);
                self.busy = 0.4;
                self.wander = None;
            }
            return;
        }
        let near = if why.starts_with("for the") { 0.5 } else { 2.5 };
        let way = self.toward(goal, near, dt, k);
        self.doing = format!("roaming: {why}, {:.0} m", way.left);
        if way.there || way.lost || self.hopeless(&way, dt) {
            self.wander = None;
        }
    }

    /// What calls it, the most pressing first: (where, why, for how long).
    /// `idle`: anything will do.
    fn calling(&mut self, idle: bool) -> Option<(Vec3, String, f32)> {
        let here = self.w.here();
        let now = self.w.now;
        let inv = &self.w.me.inv;
        let dry = inv.guns.iter().all(|g| g.ammo + g.reserve == 0);
        let spare = inv.guns.iter().all(|g| g.reserve == 0);
        if dry || spare {
            let within = if dry { 400.0 } else { 90.0 };
            let ammo = self
                .nearest_item(PickupKind::Ammo, within)
                .map(|p| (p, "ammo"));
            let gun = gun_words()
                .into_iter()
                .filter_map(|(w, k)| self.nearest_item(k, within).map(|p| (p, w)))
                .min_by(|a, b| {
                    (a.0 - here)
                        .length_xz()
                        .total_cmp(&(b.0 - here).length_xz())
                });
            let best = [ammo, gun.filter(|_| dry)]
                .into_iter()
                .flatten()
                .min_by(|a, b| {
                    (a.0 - here)
                        .length_xz()
                        .total_cmp(&(b.0 - here).length_xz())
                });
            if let Some((p, w)) = best {
                return Some((p, format!("for the {w}"), 25.0));
            }
        }
        if self.w.me.hp < 55.0
            && inv.medkits == 0
            && let Some(p) = self.nearest_item(PickupKind::Medkit, 90.0)
        {
            return Some((p, "for the medkit".into(), 20.0));
        }
        // Someone it saw a moment ago, or shots.
        let seen = self
            .w
            .people
            .values()
            .filter(|p| p.alive && !p.seen && self.may_shoot(p) && p.tank.is_none())
            .filter_map(|p| p.last_seen.map(|t| (p, now - t)))
            .filter(|(p, t)| *t < 10.0 && (p.last_at - here).length() < 45.0)
            .min_by(|a, b| {
                (a.0.last_at - here)
                    .length()
                    .total_cmp(&(b.0.last_at - here).length())
            })
            .map(|(p, _)| (p.last_at + p.last_vel * 1.5, p.id));
        if let Some((at, id)) = seen {
            let at = self.w.field.ground(at.x, at.z);
            return Some((at, format!("after {}", self.w.name_of(id)), 8.0));
        }
        // Useful things close by.
        let small = [
            (PickupKind::Medkit, "medkit", inv.medkits < MAX_MEDKITS),
            (PickupKind::Grenade, "grenade", inv.grenades < MAX_GRENADES),
            (
                PickupKind::Ammo,
                "ammo",
                inv.guns
                    .iter()
                    .any(|g| g.reserve * 2 < g.gun.stats().reserve_max),
            ),
        ];
        for (kind, w, want) in small {
            if want && let Some(p) = self.nearest_item(kind, 14.0) {
                return Some((p, format!("for the {w}"), 6.0));
            }
        }
        if inv.guns.len() < MAX_GUNS {
            for (w, kind) in gun_words() {
                let has = inv.guns.iter().any(|g| Some(g.gun) == gun_kind(kind));
                if !has && let Some(p) = self.nearest_item(kind, 12.0) {
                    return Some((p, format!("for the {w}"), 12.0));
                }
            }
        }
        if self.orders.fight != Fight::Hold {
            let shot = self
                .w
                .noises
                .iter()
                .rev()
                .find(|n| now - n.at < 5.0 && (15.0..150.0).contains(&(n.pos - here).length()));
            if let Some(n) = shot {
                let at = self.w.field.ground(n.pos.x, n.pos.z);
                return Some((at, "toward shots".into(), 12.0));
            }
        }
        if !idle {
            return None;
        }
        // From place to place, inside the next circle.
        let circle = self
            .w
            .ring
            .as_ref()
            .map_or((0.0, 0.0, self.w.field.map.half * 0.9), |r| {
                (r.nx, r.nz, r.nr * 0.8)
            });
        let places: Vec<(Vec3, String)> = self
            .w
            .field
            .places()
            .iter()
            .filter(|p| (p.pos.x - circle.0).hypot(p.pos.z - circle.1) < circle.2)
            .filter(|p| (25.0..160.0).contains(&(p.pos - here).length_xz()))
            .map(|p| (p.pos, format!("to {}", p.name)))
            .collect();
        if !places.is_empty() {
            let (p, w) = places[self.rng.below(places.len())].clone();
            return Some((p, w, 30.0));
        }
        let d = heading(self.rng.range(0.0, 360.0)) * (circle.2 * self.rng.range(0.2, 0.9));
        let p = self.w.field.ground(circle.0 + d.x, circle.1 + d.z);
        Some((p, "looking for someone".into(), 15.0))
    }

    // -------------------------------------------------- in a tank

    fn drive(&mut self, foe: Option<ClientId>, dt: f32, k: &mut Keys) {
        let Some(t) = self.w.my_tank().cloned() else {
            return;
        };
        let here = self.w.here();
        if matches!(self.orders.go, Go::Board(_)) {
            self.done("you are in the tank".into());
        }
        if self.orders.go == Go::Leave || (t.hp < 70.0 && self.orders.style != Style::Push) {
            if self.busy <= 0.0 {
                self.out.push(ClientMsg::Use);
                self.busy = 0.5;
                if self.orders.go == Go::Leave {
                    self.done("you are out of the tank".into());
                } else {
                    let hp = t.hp;
                    self.tell(
                        Kind::Item,
                        format!("the tank has only {hp:.0} health left: you got out"),
                    );
                    self.shy = 3.0;
                }
            }
            return;
        }
        let mut ram = None;
        if let Some(id) = foe {
            let p = self.w.people[&id].clone();
            let at = self.w.whereabouts(&p);
            let eye = here + Vec3::new(0.0, TANK_EYE, 0.0);
            let dist = (at - eye).length().max(1.0);
            let time = dist / SHELL_SPEED;
            let mut to = at + p.vel * time;
            to.y += 0.5 * GRAVITY * time * time + if p.tank.is_some() { 1.0 } else { 0.3 };
            let off = self.aim.at(id, dist, 0.0, &self.hands, &mut self.rng, dt);
            let (yaw, pitch) = look_at(eye, to);
            let (yaw, pitch) = (yaw + off.0, pitch + off.1 * 0.5);
            let step = self.hands.turn * dt;
            self.yaw = turn(self.yaw, yaw, step);
            self.pitch = (self.pitch + (pitch - self.pitch).clamp(-step, step))
                .clamp(TANK_PITCH.0, TANK_PITCH.1);
            let on = wrap_angle(yaw - self.yaw).abs() < (1.2 / dist).max(0.01)
                && (pitch - self.pitch).abs() < 0.03;
            // Its own blast hurts the tank.
            if on && self.aim.wait <= 0.0 && dist > 9.0 && t.reload < 0.0 {
                k.fire = true;
            }
            if dist < 11.0 && p.tank.is_none() {
                ram = Some(at);
            }
            let name = self.w.name_of(id);
            self.doing = format!("in the tank, firing at {name}, {dist:.0} m");
            // (From a hill the gun does not go down to those at its foot:
            // down to them.)
            if pitch < TANK_PITCH.0 - 0.03 && self.orders.style != Style::Stand {
                ram = Some(at);
                self.doing =
                    format!("in the tank, coming down: the gun does not reach {name}, {dist:.0} m");
            }
        } else {
            self.aim.rest();
        }
        let ring = self.ring_calls().map(|r| r.0);
        let goal = ram.or(ring).or_else(|| {
            if foe.is_some() && self.orders.style != Style::Move {
                return None;
            }
            match self.orders.go {
                Go::Roam => {
                    let stale = self.wander.as_mut().is_none_or(|w| {
                        w.2 -= dt;
                        w.2 <= 0.0 || (w.0 - here).length_xz() < 6.0
                    });
                    if stale {
                        self.wander = self.calling(true).filter(|c| !c.1.starts_with("for the"));
                    }
                    self.wander.as_ref().map(|w| w.0)
                }
                _ => self.goal(),
            }
        });
        let Some(goal) = goal else {
            if foe.is_none() {
                self.doing = "in the tank, standing".into();
            }
            return;
        };
        let round: Vec<(Vec3, f32)> = obstacles(&self.w.tanks, Some(t.id))
            .into_iter()
            .map(|(p, r)| (p, r + 2.5))
            .collect();
        let field = self.w.field.clone();
        let way = self
            .walker
            .go(field.tank(), here, goal, 5.0, &round, &mut self.rng, dt);
        self.way_left = Some(way.left);
        if way.there {
            if let Go::To(_, label) = self.orders.go.clone() {
                self.done(format!("you are at {label}"));
            }
            return;
        }
        if foe.is_none() {
            self.doing = format!("driving, {:.0} m to go", way.left);
            let deg = bearing(way.dir);
            self.yaw = turn(self.yaw, yaw_of(deg), 2.5 * dt);
            self.pitch *= 0.95;
            if self.hopeless(&way, dt) {
                self.wander = None;
                if self.orders.go != Go::Roam {
                    self.give_up("the tank does not get there: go on foot".into());
                }
                return;
            }
        }
        let d = wrap_angle(yaw_of(bearing(way.dir)) - t.yaw);
        k.mx = if d.abs() < 0.1 {
            0
        } else if d > 0.0 {
            -1
        } else {
            1
        };
        k.mz = i8::from(d.abs() < 0.8);
    }

    // -------------------------------------------------- step by step

    fn begin_step(&mut self) {
        self.step_t = 0.0;
        self.step_m = 0.0;
        (self.step_yaw, self.step_pitch) = (self.yaw, self.pitch);
        // (Firing at another spot begins anew, as at another person.)
        if self.aim.on == Some(SPOT) {
            self.aim.rest();
        }
        self.step_shots = self.w.me.shots;
        self.step_threw = None;
        self.step_throw = None;
        self.walker.stop();
    }

    fn step(&mut self, dt: f32, k: &mut Keys) {
        let Some(s) = self.steps.front().cloned() else {
            return;
        };
        if self.step_t == 0.0 {
            self.begin_act(&s);
        }
        self.doing = match self.steps.len() {
            1 => "doing the last step".into(),
            n => format!("doing as told ({n} steps left)"),
        };
        let here = self.w.here();
        self.step_m += (here - self.last_here).length_xz();
        k.ads = s.ads;
        k.sneak = s.sneak;
        // Where it looks.
        let quick = self.hands.turn.max(4.0) * 1.5 * dt;
        let mut on = true;
        let person = matches!(&s.look, Some(Look::At(id))
            if self.w.people.get(id).is_some_and(|p| p.seen));
        match &s.look {
            _ if s.fire.is_some() && self.step_throw.is_none() && !person => {
                on = self.fire_at(&s, dt);
            }
            _ if self.step_throw.is_some() => {
                let (yaw, pitch, _) = self.step_throw.unwrap_or_default();
                self.yaw = turn(self.yaw, yaw, quick);
                self.pitch += (pitch - self.pitch).clamp(-quick, quick);
                on = wrap_angle(yaw - self.yaw).abs() < 0.02 && (pitch - self.pitch).abs() < 0.02;
            }
            Some(Look::At(id)) => {
                let seen = self.w.people.get(id).is_some_and(|p| p.seen);
                if seen {
                    let mut held = Keys::default();
                    let was = self.out.len();
                    on = self.aim_at(*id, dt, &mut held);
                    // (It says when to fire; the step says whether.)
                    self.out.truncate(was);
                } else if let Some(p) = self.w.people.get(id)
                    && p.last_seen.is_some()
                {
                    let to = p.last_at + Vec3::new(0.0, 1.3, 0.0);
                    on = self.look_to(to, quick);
                } else {
                    on = false;
                }
            }
            Some(Look::Point(p)) => {
                let to = *p + Vec3::new(0.0, 1.3, 0.0);
                on = self.look_to(to, quick);
            }
            Some(Look::Bearing(deg)) => {
                self.yaw = turn(self.yaw, yaw_of(*deg), quick);
                on = wrap_angle(yaw_of(*deg) - self.yaw).abs() < 0.01;
            }
            Some(Look::Turn(deg)) => {
                let to = wrap_angle(self.step_yaw - deg.to_radians());
                self.yaw = turn(self.yaw, to, quick);
                on = wrap_angle(to - self.yaw).abs() < 0.01;
            }
            None => {}
        }
        if let Some(p) = s
            .pitch
            .filter(|_| self.step_throw.is_none() && (person || s.fire.is_none()))
        {
            let to = p.to_radians();
            self.pitch += (to - self.pitch).clamp(-quick, quick);
            on &= (to - self.pitch).abs() < 0.02;
        }
        // A grenade leaves the hand once it looks where it should.
        if on
            && self.step_threw.is_none()
            && let Some(Act::Throw(power)) = s.act
        {
            self.step_threw = Some(self.step_t);
            let best = self.step_throw.map_or(3, |t| t.2);
            self.sent = None;
            self.send(*k);
            self.out.push(ClientMsg::Throw {
                power: power.unwrap_or(best),
            });
        }
        // Where it goes.
        let mut there = false;
        match &s.go {
            Some(Move::Rel(deg)) => {
                let d = heading(bearing_of(self.yaw) + deg);
                self.walk(d, k);
            }
            Some(Move::Abs(deg)) => self.walk(heading(*deg), k),
            Some(Move::To(p)) => {
                let round = obstacles(&self.w.tanks, None);
                let field = self.w.field.clone();
                let way = self
                    .walker
                    .go(field.foot(), here, *p, 0.6, &round, &mut self.rng, dt);
                there = way.there;
                if s.look.is_none() && !there {
                    self.yaw = turn(self.yaw, yaw_of(bearing(way.dir)), quick);
                }
                self.walk(way.dir, k);
            }
            None => {}
        }
        // In a tank the same keys drive it.
        if self.w.me.tank.is_some()
            && let Some(Move::Rel(deg)) = &s.go
        {
            let turn = (deg.to_radians().sin() * 1.2).round() as i8;
            let ahead = (deg.to_radians().cos() * 1.2).round() as i8;
            (k.mx, k.mz) = (turn, ahead);
        }
        // Firing: when it is on what it looks at.
        let shots = self.w.me.shots.wrapping_sub(self.step_shots);
        let mut spent = false;
        if let Some(n) = s.fire {
            spent = shots >= n;
            if !spent && on {
                let auto = self
                    .w
                    .me
                    .inv
                    .gun_index()
                    .is_some_and(|i| self.w.me.inv.guns[i].gun.stats().auto);
                if auto || self.w.me.tank.is_some() {
                    k.fire = true;
                } else if self.w.now - self.w.me.fired_at > 0.1 {
                    self.out.push(ClientMsg::Trigger);
                }
            }
        }
        self.step_t += dt;
        let far = s.metres.is_some_and(|m| self.step_m >= m);
        // (Nothing to it but to look somewhere, or to throw something there.)
        let turned = !s.timed
            && s.fire.is_none()
            && s.go.is_none()
            && match s.act {
                None => on,
                Some(Act::Throw(_)) => self.step_threw.is_some_and(|t| self.step_t > t + 0.25),
                Some(_) => false,
            };
        let loaded =
            !s.timed && s.act == Some(Act::Reload) && self.step_t > 0.3 && self.w.me.reload < 0.0;
        if self.step_t >= s.secs || far || there || (spent && !s.timed) || turned || loaded {
            self.steps.pop_front();
            self.begin_step();
            if self.steps.is_empty() {
                self.doing = "done with the steps".into();
            }
        }
    }

    /// Aims at the spot a step fires at (or straight ahead), and no better
    /// than at somebody there: as late, as slow to turn, with hands as
    /// unsteady. How good these are is the host's to say, and a program that
    /// works out where people stand must not get round it. Whether to fire.
    fn fire_at(&mut self, s: &Step, dt: f32) -> bool {
        let eye = self.w.eye();
        let spot = |p: Vec3| look_at(eye, p + Vec3::new(0.0, 1.3, 0.0));
        let (yaw, pitch) = match &s.look {
            Some(Look::Point(p)) => spot(*p),
            Some(Look::Bearing(deg)) => (yaw_of(*deg), self.step_pitch),
            Some(Look::Turn(deg)) => (self.step_yaw - deg.to_radians(), self.step_pitch),
            Some(Look::At(id)) => match self.w.people.get(id) {
                Some(p) if p.last_seen.is_some() => spot(p.last_at),
                _ => return false,
            },
            None => (self.step_yaw, self.step_pitch),
        };
        let pitch = s.pitch.map_or(pitch, f32::to_radians);
        let off = self.aim.at(SPOT, 50.0, 0.0, &self.hands, &mut self.rng, dt);
        let (yaw, pitch) = (yaw + off.0, pitch + off.1);
        let step = self.hands.turn * dt;
        self.yaw = turn(self.yaw, yaw, step);
        self.pitch = (self.pitch + (pitch - self.pitch).clamp(-step, step)).clamp(-1.45, 1.45);
        let err = wrap_angle(yaw - self.yaw).hypot(pitch - self.pitch);
        self.aim.wait <= 0.0 && err < 0.02
    }

    fn look_to(&mut self, to: Vec3, step: f32) -> bool {
        let (yaw, pitch) = look_at(self.w.eye(), to);
        self.yaw = turn(self.yaw, yaw, step);
        self.pitch += (pitch - self.pitch).clamp(-step, step);
        wrap_angle(yaw - self.yaw).abs() < 0.01 && (pitch - self.pitch).abs() < 0.01
    }

    /// What a step does at its beginning. (A throw waits until it looks the
    /// right way.)
    fn begin_act(&mut self, s: &Step) {
        match &s.act {
            None => {}
            Some(Act::Reload) => self.out.push(ClientMsg::Reload),
            Some(Act::Select(slot)) => {
                self.out.push(ClientMsg::Select { slot: *slot });
                self.w.me.inv.select(*slot);
            }
            Some(Act::Pickup) => self.out.push(ClientMsg::Pickup),
            Some(Act::Use) => self.out.push(ClientMsg::Use),
            Some(Act::Heal) => {
                self.out.push(ClientMsg::Select { slot: Slot::Medkit });
                self.out.push(ClientMsg::Trigger);
                self.w.me.inv.select(Slot::Medkit);
            }
            Some(Act::Throw(_)) => {
                let at = match &s.look {
                    Some(Look::At(id)) => self.w.people.get(id).map(|p| {
                        if p.seen {
                            self.w.whereabouts(p)
                        } else {
                            p.last_at
                        }
                    }),
                    Some(Look::Point(p)) => Some(*p),
                    _ => None,
                };
                let eye = self.w.eye();
                self.step_throw = at
                    .and_then(|at| throw_at(&self.w.field, eye, at, self.w.me.vel))
                    .map(|(yaw, pitch, power, _)| (yaw, pitch, power));
            }
        }
    }
}

pub fn item_name(kind: PickupKind) -> &'static str {
    match kind {
        PickupKind::Ar => "AR",
        PickupKind::Smg => "SMG",
        PickupKind::Sg => "SG",
        PickupKind::Sr => "SR",
        PickupKind::Medkit => "medkit",
        PickupKind::Grenade => "grenade",
        PickupKind::Ammo => "ammo",
    }
}

pub fn gun_kind(kind: PickupKind) -> Option<Gun> {
    match kind {
        PickupKind::Ar => Some(Gun::Ar),
        PickupKind::Smg => Some(Gun::Smg),
        PickupKind::Sg => Some(Gun::Sg),
        PickupKind::Sr => Some(Gun::Sr),
        _ => None,
    }
}

/// Guns lying about, the ones most worth having first.
fn gun_words() -> [(&'static str, PickupKind); 4] {
    [
        ("SR", PickupKind::Sr),
        ("SMG", PickupKind::Smg),
        ("AR", PickupKind::Ar),
        ("SG", PickupKind::Sg),
    ]
}

/// "NE 45°"
pub fn way_text(d: Vec3) -> String {
    let deg = bearing(d);
    format!("{} {:.0}°", point(deg), deg.round().rem_euclid(360.0))
}
