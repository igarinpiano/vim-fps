//! What an AI is told: the situation in numbers, as text for a model to read
//! or as JSON for a program it wrote.

use super::field::{Mark, bearing, chart, heights, point};
use super::pilot::{Fight, Go, Pilot, Style, gun_kind, item_name, way_text};
use super::world::{Kind, News, Person, STEPS, Sound, Stage};
use serde_json::{Value, json};
use std::fmt::Write;
use vimfps_core::map::PickupKind;
use vimfps_core::math::{Vec3, wrap_angle};
use vimfps_core::protocol::Specs;
use vimfps_core::weapons::Slot;

/// What an AI needs to know once: how it is given places and ways.
pub const COORDS: &str = "Positions are x,y in metres from the middle of the field: x east, y north (the field runs from -200 to 200). Bearings are degrees clockwise from north (N 0, E 90, S 180, W 270).";

fn r1(v: f32) -> f64 {
    (v as f64 * 10.0).round() / 10.0
}

/// "12,-40"
pub fn xy(p: Vec3) -> String {
    // (Whole numbers have no -0.)
    format!("{},{}", p.x.round() as i32, -p.z.round() as i32)
}

pub fn clock(secs: f32) -> String {
    let s = secs.max(0.0).round() as u32;
    format!("{}:{:02}", s / 60, s % 60)
}

fn slot_name(p: &Pilot) -> &'static str {
    let inv = &p.w.me.inv;
    match inv.sel {
        Slot::Medkit => "medkit",
        Slot::Grenade => "grenade",
        _ => inv
            .gun_index()
            .map_or("nothing", |i| inv.guns[i].gun.stats().name),
    }
}

/// Everything about someone, seen from here.
pub struct View<'a> {
    pub p: &'a Person,
    name: String,
    pub at: Vec3,
    dist: f32,
    deg: f32,
    /// Degrees to the right of where one looks (left: negative).
    side: f32,
    up: f32,
    facing: bool,
}

impl Pilot {
    fn view<'a>(&self, p: &'a Person, at: Vec3) -> View<'a> {
        let d = at - self.w.here();
        let deg = bearing(d);
        let side = wrap_angle((deg - self.facing().0).to_radians()).to_degrees();
        View {
            name: self.w.name_of(p.id),
            at,
            dist: d.length(),
            deg,
            side,
            up: d.y,
            facing: self.faces_me(p),
            p,
        }
    }

    /// Everyone in sight, the nearest first.
    pub fn views(&self) -> Vec<View<'_>> {
        let mut v: Vec<View> = self
            .w
            .in_sight()
            .map(|p| self.view(p, self.w.whereabouts(p)))
            .collect();
        v.sort_by(|a, b| a.dist.total_cmp(&b.dist));
        v
    }

    /// Those it has lost sight of, the latest first: (view, seconds ago).
    pub fn memories(&self) -> Vec<(View<'_>, f64)> {
        let mut v: Vec<(View, f64)> = self
            .w
            .people
            .values()
            .filter(|p| p.alive && !p.seen)
            .filter_map(|p| p.last_seen.map(|t| (p, self.w.now - t)))
            .filter(|(_, ago)| *ago < 25.0)
            .map(|(p, ago)| (self.view(p, p.last_at), ago))
            .collect();
        v.sort_by(|a, b| a.1.total_cmp(&b.1));
        v
    }

    /// What was heard of those out of sight, as near as there are hints: shots
    /// by where they came from (what, where, how many, seconds ago), and
    /// running steps.
    pub fn sounds(&self) -> Vec<(String, Vec3, u32, f64)> {
        let mut out: Vec<(String, Vec3, u32, f64)> = Vec::new();
        for n in self.w.heard().rev() {
            let what = match n.sound {
                Sound::Shot(g) => format!("{} fire", g.stats().name),
                Sound::Cannon => "a tank's gun".into(),
                Sound::Blast => "an explosion".into(),
            };
            let ago = self.w.now - n.at;
            match out
                .iter_mut()
                .find(|o| o.0 == what && (o.1 - n.pos).length() < 12.0)
            {
                Some(o) => o.2 += 1,
                None => out.push((what, n.pos, 1, ago)),
            }
        }
        let here = self.w.here();
        for p in self.w.people.values() {
            let at = self.w.whereabouts(p);
            let near = (at - here).length() < STEPS && self.w.tells(at);
            if p.alive && !p.seen && p.running && near {
                out.push(("running steps".into(), at, 1, 0.0));
            }
        }
        out.sort_by(|a, b| (a.1 - here).length().total_cmp(&(b.1 - here).length()));
        out
    }

    /// The nearest of each kind of thing worth going to.
    fn around(&self) -> Vec<(String, Vec3, f32)> {
        let here = self.w.here();
        let mut out = Vec::new();
        for kind in [
            PickupKind::Medkit,
            PickupKind::Ammo,
            PickupKind::Grenade,
            PickupKind::Ar,
            PickupKind::Smg,
            PickupKind::Sg,
            PickupKind::Sr,
        ] {
            let near = self
                .w
                .pickups
                .iter()
                .filter(|p| p.kind == kind)
                .map(|p| self.w.field.ground(p.x, p.z))
                .min_by(|a, b| (*a - here).length_xz().total_cmp(&(*b - here).length_xz()));
            if let Some(p) = near {
                out.push((item_name(kind).to_string(), p, (p - here).length_xz()));
            }
        }
        let mut places: Vec<_> = self
            .w
            .field
            .places()
            .iter()
            .map(|p| (p, (p.pos - here).length_xz()))
            .collect();
        places.sort_by(|a, b| a.1.total_cmp(&b.1));
        for (p, d) in places.into_iter().take(3) {
            let what = if p.size.is_some() {
                format!("building {}", p.name)
            } else {
                format!("hilltop {} (+{:.0} m)", p.name, p.pos.y - here.y)
            };
            out.push((what, p.pos, d));
        }
        for t in &self.w.tanks {
            if Some(t.id) == self.w.me.tank || !self.w.knows_tank(t) {
                continue;
            }
            let at = Vec3::new(t.x, t.y, t.z);
            let who = match t.driver {
                None => "empty".to_string(),
                // (Seen on the map: that someone drives it.)
                Some(_) => "driven".into(),
            };
            out.push((
                format!("tank T{} ({who}, {:.0} health)", t.id + 1, t.hp),
                at,
                (at - here).length_xz(),
            ));
        }
        out
    }

    pub fn orders_text(&self) -> String {
        let o = &self.orders;
        let go = match &o.go {
            Go::Stay => "stay".into(),
            Go::Roam => "roam".into(),
            Go::Cover => "cover".into(),
            Go::Ring => "ring".into(),
            Go::To(p, label) if *label != xy(*p) => format!("{label} ({})", xy(*p)),
            Go::To(_, label) => label.clone(),
            Go::Hunt(id) => format!("#{id}"),
            Go::Flank(id) => format!("flank #{id}"),
            Go::Fetch(k) => item_name(*k).to_lowercase(),
            Go::Board(_) => "tank".into(),
            Go::Leave => "out".into(),
        };
        // (Where hints do not reach everybody, whom that means.)
        let near = |how: &str, who: &str| {
            let w = &self.w;
            if w.sees_all() {
                how.to_string()
            } else if w.range > 0.0 {
                format!("{how} ({who})")
            } else {
                format!("{how} (nobody, until you point at somebody)")
            }
        };
        let fight = match o.fight {
            Fight::Free => near("free", "those near by"),
            Fight::Return => near("return", "those near by who shoot at you"),
            Fight::Hold => "hold".into(),
            Fight::Only(id) => format!("#{id}"),
        };
        let style = match o.style {
            Style::Auto => "auto",
            Style::Push => "push",
            Style::Stand => "stand",
            Style::Move => "move",
            Style::Evade => "evade",
        };
        let mut s = format!(
            "go={go} fight={fight} style={style} pace={} weapon={} heal_below={:.0} retreat_below={:.0} grenades={}",
            if o.sneak { "sneak" } else { "run" },
            o.weapon
                .map_or("auto".into(), |g| g.stats().name.to_lowercase()),
            o.heal_below,
            o.retreat_below,
            o.grenades,
        );
        if !o.autopilot {
            s.push_str(" autopilot=false");
        }
        s
    }

    fn ring_text(&self) -> Option<String> {
        let r = self.w.ring.as_ref()?;
        let here = self.w.here();
        let edge = r.r - (here.x - r.x).hypot(here.z - r.z);
        let mut s = if edge < 0.0 {
            format!(
                "you are {:.0} m OUTSIDE (-{:.0} health/s), its middle is {}",
                -edge,
                r.dps,
                way_text(Vec3::new(r.x - here.x, 0.0, r.z - here.z))
            )
        } else {
            format!("inside, {edge:.0} m from its edge")
        };
        if r.t < 0.0 {
            let _ = write!(s, "; it stays as it is (radius {:.0})", r.r);
            return Some(s);
        }
        let next = r.nr - (here.x - r.nx).hypot(here.z - r.nz);
        let _ = write!(
            s,
            "; {} {} to the circle round {} of radius {:.0} ({})",
            if r.shrinking {
                "shrinking, for"
            } else {
                "shrinks in"
            },
            clock(r.t),
            xy(Vec3::new(r.nx, 0.0, r.nz)),
            r.nr,
            if next >= 0.0 {
                "you are inside that too".to_string()
            } else {
                format!("you are {:.0} m outside that", -next)
            }
        );
        Some(s)
    }

    /// The situation as text. `full`: also what lies around. Without `words`:
    /// not a word of who and what is where, which is for a picture to show.
    pub fn text(&self, news: &[News], full: bool, words: bool) -> String {
        let w = &self.w;
        let mut s = String::new();
        let score = {
            let lead = w
                .leader
                .as_ref()
                .map_or(String::new(), |(n, k)| format!(", best other {n} {k}"));
            let goal = if w.rules.respawn && w.rules.frag_limit < 10_000 {
                format!(" (first to {})", w.rules.frag_limit)
            } else {
                String::new()
            };
            format!(
                "{} kills {} deaths, place {} of {}{lead}{goal}",
                w.kills, w.deaths, w.rank.0, w.rank.1
            )
        };
        match w.stage {
            Stage::Lobby => {
                let _ = writeln!(
                    s,
                    "LOBBY: the host has not started the match yet. {} here. Call act with wait=25 to wait: it returns when the match starts.",
                    w.people.len() + 1
                );
            }
            Stage::Countdown(t) => {
                let _ = writeln!(s, "The match starts in {t:.0} s.");
            }
            Stage::Results(t) => {
                let next = if w.to_lobby {
                    "Then everyone waits until the host starts the next match: call act with wait=25 to wait, too, or leave."
                } else {
                    "Then the next match begins by itself, WITH YOU IN IT: to stop here, call leave now."
                };
                let _ = writeln!(
                    s,
                    "MATCH OVER, {t:.0} s of results left. You: {score}. {next}"
                );
                if let Some(r) = &w.result {
                    let list: Vec<String> = r
                        .iter()
                        .filter(|r| !r.spectator)
                        .take(8)
                        .enumerate()
                        .map(|(i, r)| format!("{}. {} {}/{}", i + 1, r.name, r.kills, r.deaths))
                        .collect();
                    let _ = writeln!(s, "Ranking (kills/deaths): {}", list.join(", "));
                }
            }
            Stage::Live if w.me.watching => {
                let out = if w.spectator {
                    ""
                } else {
                    " (you are out of this round, and play again in the next match)"
                };
                let _ = writeln!(
                    s,
                    "WATCHING{out}, {} left. {}",
                    clock(w.left),
                    self.watch_text(words)
                );
            }
            Stage::Live if !w.me.alive => {
                let _ = writeln!(
                    s,
                    "{} left. YOU ARE DOWN, back in {:.1} s. {score}.",
                    clock(w.left),
                    w.me.respawn
                );
            }
            Stage::Live => self.live_text(&mut s, &score, full, words),
        }
        if !news.is_empty() {
            let from = news.first().map_or(0.0, |n| w.now - n.at);
            let _ = writeln!(s, "NEWS of the last {from:.0} s (seconds ago)");
            for n in brief(news, 14) {
                let text = if words {
                    n.text.clone()
                } else {
                    seen_not_said(n)
                };
                let _ = writeln!(s, "  -{:.1} {text}", w.now - n.at);
            }
        }
        s
    }

    fn live_text(&self, s: &mut String, score: &str, full: bool, words: bool) {
        let w = &self.w;
        let me = &w.me;
        let here = w.here();
        let (deg, up) = self.facing();
        let _ = writeln!(s, "{} left. {score}.", clock(w.left));
        let mut you = format!(
            "YOU {:.0} health, at {} (height {:.0}), looking {} {:.0}°{}",
            me.hp,
            xy(here),
            here.y,
            point(deg),
            deg,
            if up.abs() > 3.0 {
                format!(" {:+.0}° up", up)
            } else {
                String::new()
            }
        );
        if let Some(b) = w.field.inside(here) {
            let _ = write!(you, ", inside building {}", b.name);
        }
        if me.protect {
            you.push_str(", cannot be hurt for a moment (until you fire or throw)");
        }
        let _ = writeln!(s, "{you}");
        if let Some(t) = w.my_tank() {
            let _ = writeln!(
                s,
                "TANK {:.0} health, hull pointing {}, gun {}",
                t.hp,
                way_text(super::field::heading(super::field::bearing_of(t.yaw))),
                if t.reload < 0.0 {
                    "loaded".to_string()
                } else {
                    format!("loading {:.0}%", t.reload * 100.0)
                }
            );
        } else {
            let guns: Vec<String> = me
                .inv
                .guns
                .iter()
                .map(|g| format!("{} {}/{}", g.gun.stats().name, g.ammo, g.reserve))
                .collect();
            let mut line = format!(
                "HANDS {} (in the gun/spare), {} medkits, {} grenades; {} in hand",
                guns.join(", "),
                me.inv.medkits,
                me.inv.grenades,
                slot_name(self)
            );
            if me.reload >= 0.0 {
                let _ = write!(line, ", reloading {:.0}%", me.reload * 100.0);
            }
            if me.heal >= 0.0 {
                let _ = write!(line, ", healing {:.0}%", me.heal * 100.0);
            }
            let _ = writeln!(s, "{line}");
        }
        if let Some(r) = self.ring_text() {
            let _ = writeln!(s, "RING {r}");
        }
        if !words {
            if !w.sees_all() && w.range > 0.0 {
                let _ = writeln!(
                    s,
                    "HINTS reach {:.0} m: whoever is nearer is marked",
                    w.range
                );
            }
            let _ = writeln!(s, "ORDERS {}", self.orders_text());
            let _ = writeln!(s, "DOING {}", without_metres(&self.doing));
            return;
        }
        let views = self.views();
        let within = if w.sees_all() {
            String::new()
        } else if w.range <= 0.0 {
            "of those you picked out: ".into()
        } else if views.iter().any(|v| v.dist > w.range) {
            format!("within {:.0} m, or picked out by you: ", w.range)
        } else {
            format!("within {:.0} m: ", w.range)
        };
        if views.is_empty() {
            let _ = writeln!(s, "IN SIGHT {within}nobody");
        } else {
            let _ = writeln!(s, "IN SIGHT {within}{}", views.len());
            for v in views.iter().take(10) {
                let _ = writeln!(s, "  {}", v.text());
            }
            if views.len() > 10 {
                let _ = writeln!(s, "  and {} more, farther away", views.len() - 10);
            }
        }
        let gone = self.memories();
        if !gone.is_empty() {
            let _ = writeln!(s, "OUT OF SIGHT NOW");
            for (v, ago) in gone.iter().take(6) {
                let _ = writeln!(
                    s,
                    "  {} {ago:.0} s ago at {}, {:.0} m {}{}",
                    v.name,
                    xy(v.at),
                    v.dist,
                    way_text(v.at - here),
                    if v.p.dealt > 0.0 {
                        format!(", ~{:.0} health left", v.p.hp_guess())
                    } else {
                        String::new()
                    }
                );
            }
        }
        let heard = self.sounds();
        if !heard.is_empty() {
            let list: Vec<String> = heard
                .iter()
                .take(6)
                .map(|(what, at, n, ago)| {
                    let times = if *n > 1 {
                        format!(" x{n}")
                    } else {
                        String::new()
                    };
                    let ago = if *ago >= 1.0 {
                        format!(" {ago:.0} s ago")
                    } else {
                        String::new()
                    };
                    let d = *at - here;
                    let way = point(bearing(d));
                    format!("{what}{times} {:.0} m {way}{ago}", d.length())
                })
                .collect();
            let _ = writeln!(s, "HEARD {}", list.join("; "));
        }
        for g in &w.grenades {
            let at = Vec3::new(g.x, g.y, g.z);
            let d = (at - here).length();
            if d < 14.0 && w.tells(at) {
                let _ = writeln!(s, "GRENADE {d:.0} m {}", way_text(at - here));
            }
        }
        if full {
            let list: Vec<String> = self
                .around()
                .iter()
                .map(|(what, at, d)| {
                    format!(
                        "{what} {d:.0} m {} ({})",
                        point(bearing(*at - here)),
                        xy(*at)
                    )
                })
                .collect();
            let _ = writeln!(s, "AROUND {}", list.join("; "));
            let open = w.field.open_ground(here, 30.0);
            let list: Vec<String> = open
                .iter()
                .enumerate()
                .map(|(i, m)| {
                    format!(
                        "{} {}",
                        point(i as f32 * 45.0),
                        if *m >= 30.0 {
                            "30+".into()
                        } else {
                            format!("{m:.0}")
                        }
                    )
                })
                .collect();
            let _ = writeln!(s, "OPEN GROUND (m) {}", list.join(", "));
        }
        let _ = writeln!(s, "ORDERS {}", self.orders_text());
        let _ = writeln!(s, "DOING {}", self.doing);
    }

    /// Everyone on the field, for a spectator.
    fn watch_text(&self, words: bool) -> String {
        let mut v: Vec<&Person> = self.w.people.values().filter(|p| !p.spectator).collect();
        v.sort_by(|a, b| b.kills.cmp(&a.kills).then(a.deaths.cmp(&b.deaths)));
        let list: Vec<String> = v
            .iter()
            .take(16)
            .map(|p| {
                if !p.alive {
                    return format!("{} {}/{} down", self.w.name_of(p.id), p.kills, p.deaths);
                }
                let gun = p.gun.map_or("", |g| g.stats().name);
                // (Where the players are to look for each other, those who
                // watch are not told either: the pictures show it.)
                let at = if self.w.sees_all() && words {
                    format!(" at {}", xy(self.w.whereabouts(p)))
                } else {
                    String::new()
                };
                format!(
                    "{} {}/{} {:.0} health{at} {gun}{}",
                    self.w.name_of(p.id),
                    p.kills,
                    p.deaths,
                    p.hp.unwrap_or(100.0),
                    if p.tank.is_some() { " in a tank" } else { "" }
                )
            })
            .collect();
        format!("Players (kills/deaths): {}", list.join("; "))
    }

    /// The same as JSON, with everything a program might want.
    pub fn json(&self, news: &[News]) -> Value {
        let w = &self.w;
        let here = w.here();
        let pos = |p: Vec3| json!({"x": r1(p.x), "y": r1(-p.z), "height": r1(p.y)});
        let (deg, up) = self.facing();
        let stage = match w.stage {
            Stage::Lobby => "lobby",
            Stage::Countdown(_) => "countdown",
            Stage::Live => "live",
            Stage::Results(_) => "results",
        };
        let seconds = match w.stage {
            Stage::Countdown(t) | Stage::Results(t) => t,
            _ => w.left,
        };
        // (As little as the text tells: see `live_text` and `watch_text`.)
        let hidden = w.me.watching && !w.sees_all();
        let people: Vec<Value> = self
            .views()
            .iter()
            .map(|v| {
                if hidden {
                    return json!({
                        "id": v.p.id, "name": v.p.name, "kind": v.kind(),
                        "gun": v.p.gun, "health": v.p.hp,
                        "kills": v.p.kills, "deaths": v.p.deaths,
                    });
                }
                json!({
                    "id": v.p.id, "name": v.p.name, "kind": v.kind(),
                    "pos": pos(v.at), "distance": r1(v.dist), "bearing": r1(v.deg),
                    "right": r1(v.side),
                    "speed": r1(v.p.vel.length_xz()),
                    "moving": (v.p.vel.length_xz() > 0.3).then(|| r1(bearing(v.p.vel))),
                    "gun": v.p.gun, "aiming": v.p.ads, "sneaking": v.p.sneak,
                    "faces_you": v.facing, "only_head": v.p.head_only,
                    "in_tank": v.p.tank.map(|t| format!("T{}", t + 1)),
                    "health": v.p.hp, "health_guess": v.p.hp_guess().round(),
                    "kills": v.p.kills, "deaths": v.p.deaths,
                })
            })
            .collect();
        let gone: Vec<Value> = self
            .memories()
            .iter()
            .map(|(v, ago)| {
                json!({
                    "id": v.p.id, "name": v.p.name, "kind": v.kind(),
                    "pos": pos(v.at), "distance": r1(v.dist), "bearing": r1(v.deg),
                    "seconds_ago": r1(*ago as f32), "health_guess": v.p.hp_guess().round(),
                })
            })
            .collect();
        let heard: Vec<Value> = self
            .sounds()
            .iter()
            .map(|(what, at, n, ago)| {
                json!({"what": what, "pos": pos(*at), "distance": r1((*at - here).length()),
                    "bearing": r1(bearing(*at - here)), "times": n, "seconds_ago": r1(*ago as f32)})
            })
            .collect();
        let tanks: Vec<Value> = w
            .tanks
            .iter()
            .filter(|t| w.knows_tank(t))
            .map(|t| {
                let at = Vec3::new(t.x, t.y, t.z);
                json!({"name": format!("T{}", t.id + 1), "pos": pos(at),
                    "distance": r1((at - here).length()), "bearing": r1(bearing(at - here)),
                    "health": t.hp, "driven": t.driver.is_some(),
                    "yours": Some(t.id) == w.me.tank,
                    "hull": r1(super::field::bearing_of(t.yaw)),
                    "gun_points": r1(super::field::bearing_of(t.aim)),
                    "loaded": t.reload < 0.0})
            })
            .collect();
        let live = w.grenades.iter().map(|g| Vec3::new(g.x, g.y, g.z));
        let grenades: Vec<Value> = live
            .filter(|at| w.tells(*at))
            .map(|at| {
                json!({"pos": pos(at), "distance": r1((at - here).length()),
                    "bearing": r1(bearing(at - here))})
            })
            .collect();
        let items: Vec<Value> = w
            .pickups
            .iter()
            .map(|p| {
                json!({"kind": item_name(p.kind).to_lowercase(), "gun": gun_kind(p.kind).is_some(),
                    "x": r1(p.x), "y": r1(-p.z)})
            })
            .collect();
        json!({
            "stage": stage, "seconds": seconds, "time": r1(w.now as f32),
            "you": {
                "id": w.id, "name": w.name, "alive": w.me.alive, "watching": w.me.watching,
                "health": w.me.hp, "pos": pos(here),
                "bearing": r1(deg), "pitch": r1(up),
                "speed": r1(w.me.vel.length_xz()), "sneaking": w.me.sneak,
                "protected": w.me.protect, "respawn_in": w.me.respawn,
                "guns": w.me.inv.guns.iter().map(|g| json!({
                    "gun": g.gun, "ammo": g.ammo, "spare": g.reserve,
                })).collect::<Vec<_>>(),
                "in_hand": slot_name(self).to_lowercase(),
                "medkits": w.me.inv.medkits, "grenades": w.me.inv.grenades,
                "reloading": (w.me.reload >= 0.0).then_some(w.me.reload),
                "healing": (w.me.heal >= 0.0).then_some(w.me.heal),
                "tank": w.me.tank.map(|t| format!("T{}", t + 1)),
                "building": w.field.inside(here).map(|b| b.name.clone()),
                "kills": w.kills, "deaths": w.deaths, "place": w.rank.0, "of": w.rank.1,
            },
            "ring": w.ring.as_ref().map(|r| json!({
                "x": r1(r.x), "y": r1(-r.z), "radius": r1(r.r),
                "next_x": r1(r.nx), "next_y": r1(-r.nz), "next_radius": r1(r.nr),
                "seconds": r.t, "shrinking": r.shrinking, "damage_per_second": r.dps,
                "inside_by": r1(r.r - (here.x - r.x).hypot(here.z - r.z)),
            })),
            "in_sight": people, "out_of_sight": gone, "heard": heard,
            "hints_within": (!w.sees_all()).then_some(w.range),
            "grenades": grenades,
            "tanks": tanks, "items": items,
            "open_ground": w.field.open_ground(here, 30.0),
            "orders": self.orders_text(), "doing": self.doing,
            "way_left": self.way_left.map(r1),
            "news": news.iter().map(|n| json!({
                "seconds_ago": r1((w.now - n.at) as f32), "kind": n.kind.name(), "text": n.text,
            })).collect::<Vec<_>>(),
        })
    }

    /// The ground around a point, as characters, with what is known on it.
    pub fn map_text(&self, centre: Vec3, radius: f32) -> String {
        let w = &self.w;
        let here = w.here();
        let cells = 20;
        let step = (radius / cells as f32).max(1.0);
        let mut marks: Vec<Mark> = Vec::new();
        let mut key: Vec<String> = Vec::new();
        for p in &w.pickups {
            let sign = match p.kind {
                PickupKind::Medkit => '+',
                PickupKind::Ammo => 'a',
                PickupKind::Grenade => 'g',
                PickupKind::Ar => 'A',
                PickupKind::Smg => 'M',
                PickupKind::Sg => 'G',
                PickupKind::Sr => 'R',
            };
            marks.push(Mark {
                pos: w.field.ground(p.x, p.z),
                sign,
            });
        }
        for t in w.tanks.iter().filter(|t| w.knows_tank(t)) {
            marks.push(Mark {
                pos: Vec3::new(t.x, t.y, t.z),
                sign: 'T',
            });
        }
        let shown = |p: Vec3| (p.x - centre.x).abs() <= radius && (p.z - centre.z).abs() <= radius;
        let mut digit = 0;
        let mut put = |at: Vec3, text: String, marks: &mut Vec<Mark>, key: &mut Vec<String>| {
            if shown(at) && digit < 9 {
                digit += 1;
                let sign = char::from_digit(digit, 10).unwrap_or('?');
                marks.push(Mark { pos: at, sign });
                key.push(format!("{sign} {text}"));
            }
        };
        // (Not for those who watch where words do not tell it.)
        let hidden = w.me.watching && !w.sees_all();
        for v in self.views().into_iter().filter(|_| !hidden) {
            put(v.at, format!("{} (in sight)", v.name), &mut marks, &mut key);
        }
        for (v, ago) in self.memories() {
            put(
                v.at,
                format!("{} ({ago:.0} s ago)", v.name),
                &mut marks,
                &mut key,
            );
        }
        for (what, at, _, ago) in self.sounds().into_iter().take(4) {
            put(at, format!("{what} ({ago:.0} s ago)"), &mut marks, &mut key);
        }
        if !w.me.watching {
            marks.push(Mark {
                pos: here,
                sign: '@',
            });
        }
        let ring = w.ring.as_ref().map(|r| (r.x, r.z, r.r));
        let rows = chart(&w.field, centre, cells, step, &marks, ring);
        let mut s = format!(
            "{} m around {}; north is up, one character is {step:.0} m (a row down is {step:.0} m south)\n",
            radius.round(),
            xy(centre)
        );
        for (j, row) in rows.iter().enumerate() {
            let y = -(centre.z + (j as i32 - cells) as f32 * step);
            let _ = writeln!(s, "{y:>5.0} {row}");
        }
        s.push_str("@ you; # wall, / door, o rock, = low wall (crouch behind it), c crate, t tree, ~ outside the ring; + medkit, a ammo, g grenade, A AR, M SMG, G SG, R SR, T tank\n");
        if !key.is_empty() {
            let _ = writeln!(s, "{}", key.join("; "));
        }
        s.push_str("Heights (a digit is 1.5 m, every second cell):\n");
        for row in heights(&w.field, centre, cells, step) {
            let _ = writeln!(s, "      {row}");
        }
        let mut near: Vec<_> = w
            .field
            .places()
            .iter()
            .filter(|p| shown(p.pos) || radius >= 150.0)
            .map(|p| (p, (p.pos - here).length_xz()))
            .collect();
        near.sort_by(|a, b| a.1.total_cmp(&b.1));
        if !near.is_empty() {
            s.push_str("Places (go there by name):\n");
            for (p, d) in near.into_iter().take(34) {
                let what = match p.size {
                    Some((bw, bd)) => {
                        let doors: Vec<&str> = p
                            .doors
                            .iter()
                            .map(|q| {
                                // (The side it is on, whatever its corner.)
                                let e = *q - p.pos;
                                point(if e.x.abs() / bw > e.z.abs() / bd {
                                    if e.x > 0.0 { 90.0 } else { 270.0 }
                                } else if e.z > 0.0 {
                                    180.0
                                } else {
                                    0.0
                                })
                            })
                            .collect();
                        format!("building {bw:.0}x{bd:.0} m, doors {}", doors.join(" "))
                    }
                    None => format!("hilltop, height {:.0}", p.pos.y),
                };
                let _ = writeln!(
                    s,
                    "  {} at {}, {d:.0} m {}: {what}",
                    p.name,
                    xy(p.pos),
                    point(bearing(p.pos - here))
                );
            }
        }
        s
    }
}

impl View<'_> {
    fn kind(&self) -> &'static str {
        if self.p.bot {
            "bot"
        } else if self.p.ai {
            "ai"
        } else {
            "human"
        }
    }

    fn text(&self) -> String {
        let p = self.p;
        let mut s = format!(
            "{} ({}) {:.0} m {} {:.0}°",
            self.name,
            self.kind(),
            self.dist,
            point(self.deg),
            self.deg
        );
        let side = self.side.round();
        if side.abs() >= 3.0 {
            let _ = write!(
                s,
                " ({:.0}° {})",
                side.abs(),
                if side > 0.0 { "right" } else { "left" }
            );
        }
        if self.up.abs() >= 2.0 {
            let _ = write!(
                s,
                ", {:.0} m {}",
                self.up.abs(),
                if self.up > 0.0 { "higher" } else { "lower" }
            );
        }
        if p.tank.is_some() {
            s.push_str(", in a TANK (bullets do 15%)");
        }
        let speed = p.vel.length_xz();
        if speed > 0.5 {
            let _ = write!(
                s,
                ", {} {}",
                if p.sneak { "sneaking" } else { "running" },
                point(bearing(p.vel))
            );
        } else if p.ads {
            s.push_str(", aiming");
        } else {
            s.push_str(", still");
        }
        if let Some(g) = p.gun {
            let _ = write!(s, ", {}", g.stats().name);
        }
        s.push_str(if self.facing {
            ", facing you"
        } else {
            ", looking away"
        });
        if p.head_only {
            s.push_str(", only the head shows");
        }
        if let Some(hp) = p.hp {
            let _ = write!(s, ", {hp:.0} health");
        } else if p.dealt > 0.0 {
            let _ = write!(s, ", ~{:.0} health left", p.hp_guess());
        }
        let _ = write!(s, ", at {}", xy(self.at));
        s
    }
}

/// Takes the distances out of a sentence: "aiming at #7, 31 m".
fn without_metres(s: &str) -> String {
    let words: Vec<&str> = s.split(' ').collect();
    let number = |w: &str| !w.is_empty() && w.chars().all(|c| c.is_ascii_digit() || c == '.');
    let mut out: Vec<&str> = Vec::new();
    let mut i = 0;
    while i < words.len() {
        let unit = words
            .get(i + 1)
            .map(|w| w.trim_end_matches([',', ';', '.']));
        if number(words[i]) && unit == Some("m") {
            i += 2;
        } else {
            out.push(words[i]);
            i += 1;
        }
    }
    let s = out.join(" ");
    let s = s.trim_end_matches([',', ' ']);
    s.strip_suffix(" at").unwrap_or(s).to_string()
}

/// A piece of news for those who are to see for themselves who is where.
fn seen_not_said(n: &News) -> String {
    match n.kind {
        Kind::Enemy => {
            let who = n.text.split(" came into sight").next().unwrap_or("");
            format!("{who} came near")
        }
        Kind::Hurt | Kind::Hit => {
            let what = n.text.split(", from ").next().unwrap_or("");
            without_metres(what)
        }
        // (What players say is theirs, and what is over is no hint.)
        _ => n.text.clone(),
    }
}

/// The news worth reading, when there is a lot: others' business goes first.
fn brief(news: &[News], most: usize) -> Vec<&News> {
    let mut keep: Vec<&News> = news.iter().collect();
    if keep.len() > most {
        let mut spare = keep.len() - most;
        keep.retain(|n| {
            let minor = matches!(n.kind, Kind::Feed);
            if minor && spare > 0 {
                spare -= 1;
                return false;
            }
            true
        });
        if keep.len() > most {
            keep.drain(..keep.len() - most);
        }
    }
    keep
}

/// The numbers behind the game.
pub fn rules_text(p: &Pilot) -> String {
    let w = &p.w;
    let sp: &Specs = &w.specs;
    let mut s = String::new();
    let _ = writeln!(
        s,
        "MATCH free for all, {} min, {}, bots of strength {}/5{}",
        w.rules.time_limit / 60.0,
        if w.rules.respawn {
            format!(
                "first to {} kills; you are back {} s after a death with an AR, 1 medkit, 1 grenade, and cannot be hurt for {} s",
                w.rules.frag_limit, sp.respawn, sp.protect
            )
        } else {
            "no respawn: the last one standing wins the round".into()
        },
        w.rules.bot_skill,
        if w.rules.ring {
            ", with a ring that shrinks (outside it hurts)"
        } else {
            ""
        }
    );
    let _ = writeln!(
        s,
        "BODY {} health. Running {} m/s, sneaking {} m/s (no steps heard). Nobody can walk while aiming down the sights; from the hip bullets scatter.",
        sp.hp, sp.run_speed, sp.sneak_speed
    );
    s.push_str("GUNS damage body/head, rounds a minute, in the gun/spare, reload s, scatter hip/aimed/scoped (degrees), full damage up to .. m, x at .. m, range m, m/s\n");
    for g in &sp.guns {
        let _ = writeln!(
            s,
            "  {}: {}{}/{:.0}, {:.0} {}, {}/{}, {}, {}/{}/{}, {:.0}, x{} at {:.0}, {:.0}, {:.0}",
            g.name,
            if g.pellets > 1 {
                format!("{} x ", g.pellets)
            } else {
                String::new()
            },
            g.damage,
            g.damage * g.head_mult,
            g.rpm,
            if g.auto { "automatic" } else { "single" },
            g.mag,
            g.reserve_max,
            g.reload,
            g.spread_hip,
            g.spread_ads,
            g.spread_scope,
            g.falloff_start,
            g.min_factor,
            g.falloff_end,
            g.range,
            g.muzzle_velocity
        );
    }
    let _ = writeln!(
        s,
        "ITEMS two guns at most. Medkit +{} health in {} s (walking on is fine; at most {}). Grenade: goes off {} s after the throw, up to {} damage within {} m (at most {}).",
        sp.medkit_heal,
        sp.medkit_time,
        sp.max_medkits,
        sp.grenade_fuse,
        sp.grenade_damage,
        sp.grenade_radius,
        sp.max_grenades
    );
    if sp.tank_hp > 0.0 {
        let _ = writeln!(
            s,
            "TANKS {} health, {} m/s; bullets do {:.0}%, grenades and shells all of it. Its shell: {} damage within {} m, {} s to load. Inside you cannot be hurt until it blows up, and you with it. A destroyed one is back after {} s.",
            sp.tank_hp,
            sp.tank_speed,
            sp.tank_bullet_factor * 100.0,
            sp.shell_damage,
            sp.shell_radius,
            sp.shell_reload,
            sp.tank_respawn
        );
    }
    if w.rules.ring {
        let _ = writeln!(
            s,
            "RING radius by stage {:?} m, damage a second outside {:?}",
            sp.ring_radii, sp.ring_dps
        );
    }
    let far = super::world::SIGHT;
    let _ = if w.sees_all() {
        writeln!(
            s,
            "HEARING shots anywhere on the field (with their place, as on the map), running steps within {STEPS} m. SIGHT {far} m in a clear line, all round."
        )
    } else {
        writeln!(
            s,
            "HEARING shots and steps as near as hints reach (see below). SIGHT {far} m in a clear line."
        )
    };
    s.push_str(COORDS);
    s.push('\n');
    s
}
