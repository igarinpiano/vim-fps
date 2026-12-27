//! Pointing at something in a picture: who and what was where in the last one
//! an AI player has been given.

use super::field::Field;
use super::scene::{Moment, View};
use std::sync::Arc;
use vimfps_core::ClientId;
use vimfps_core::math::Vec3;

/// "@412,230": points from the left and from the top; "@33%,42%": the same as
/// shares of the picture, for those who have been given it in another size.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    x: f32,
    y: f32,
    share: bool,
}

impl Point {
    /// None: it is something else than a point.
    pub fn parse(s: &str) -> Option<Result<Point, String>> {
        let rest = s.trim().strip_prefix('@')?;
        let share = rest.contains('%');
        let num = |v: &str| {
            let v = v.trim().trim_end_matches('%').trim();
            v.parse::<f32>().ok().filter(|v| v.is_finite())
        };
        let two = rest
            .split_once(',')
            .or_else(|| rest.trim().split_once(' '))
            .and_then(|(x, y)| Some((num(x)?, num(y)?)));
        Some(match two {
            Some((x, y)) => Ok(Point { x, y, share }),
            None => Err(format!(
                "\"{}\" is no point of a picture: write @412,230 (from the left and from the top), or @33%,42%",
                s.trim()
            )),
        })
    }
}

impl std::fmt::Display for Point {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let unit = if self.share { "%" } else { "" };
        write!(f, "@{:.0}{unit},{:.0}{unit}", self.x, self.y)
    }
}

/// Somebody in a picture, marked or not.
#[derive(Debug, Clone, Copy)]
pub struct Body {
    pub id: ClientId,
    pub at: Vec3,
    /// How high (m): lower when crouching, a tank's when in one.
    pub tall: f32,
    pub wide: f32,
    /// In sight for sure. (Else that is looked into once somebody points
    /// there: only a part of them may be in the picture.)
    pub seen: bool,
}

impl Body {
    /// Whether any of it is in a clear line from an eye.
    fn shows(&self, field: &Field, eye: Vec3) -> bool {
        let d = self.at - eye;
        let side = Vec3::new(-d.z, 0.0, d.x).normalize() * (self.wide * 0.4);
        (0..30).any(|k| {
            let up = 0.08 + (self.tall - 0.15) * (k / 3) as f32 / 9.0;
            let to = self.at + side * ((k % 3) as f32 - 1.0) + Vec3::new(0.0, up, 0.0);
            field.map.line_of_sight(eye, to)
        })
    }
}

/// How its points are to be read.
#[derive(Debug, Clone, Copy)]
pub enum Kind {
    Out(View),
    /// The field from above: its middle, so many metres each way, so many
    /// points a side.
    Above(Vec3, f32, usize),
}

/// Farther than anything on the field (m).
const SKY: f32 = 420.0;

pub struct Sight {
    /// When it was taken (`World::now`).
    pub taken: f64,
    pub kind: Kind,
    pub people: Vec<Body>,
    /// All that was there, to show a spot of it nearer.
    pub moment: Option<Arc<Moment>>,
}

impl Sight {
    fn size(&self) -> (f32, f32) {
        match self.kind {
            Kind::Out(v) => (v.w as f32, v.h as f32),
            Kind::Above(_, _, s) => (s as f32, s as f32),
        }
    }

    fn spot(&self, p: Point) -> Result<[f32; 2], String> {
        let (w, h) = self.size();
        let s = if p.share {
            [p.x / 100.0 * w, p.y / 100.0 * h]
        } else {
            [p.x, p.y]
        };
        if (0.0..=w).contains(&s[0]) && (0.0..=h).contains(&s[1]) {
            Ok(s)
        } else {
            Err(format!(
                "{p} is outside your last picture, which was {w} x {h} points"
            ))
        }
    }

    /// Whom one points at: whose figure is nearest to the point, if it is
    /// near enough to mean them.
    pub fn who(&self, field: &Field, p: Point) -> Result<Option<ClientId>, String> {
        let [x, y] = self.spot(p)?;
        let near = (self.size().0 * 0.011).max(12.0);
        let off = |b: &Body| -> Option<f32> {
            let Kind::Out(v) = &self.kind else {
                let Kind::Above(mid, r, size) = &self.kind else {
                    return None;
                };
                let per = *size as f32 / (r * 2.0);
                let s = [(b.at.x - mid.x + r) * per, (b.at.z - mid.z + r) * per];
                return Some(((s[0] - x).hypot(s[1] - y) - near).max(0.0));
            };
            // (How far outside of the figure, in either half.)
            let there = v.places(b.at + Vec3::new(0.0, b.tall / 2.0, 0.0));
            let off = there.into_iter().flatten().map(|(s, far)| {
                let per = v.per() / far;
                let dx = ((s[0] - x).abs() - b.wide / 2.0 * per).max(0.0);
                let dy = ((s[1] - y).abs() - b.tall / 2.0 * per).max(0.0);
                (dx.hypot(dy) - near).max(0.0) + (s[0] - x).hypot(s[1] - y) * 1e-3
            });
            off.min_by(f32::total_cmp)
        };
        let mut all: Vec<(f32, &Body)> = self
            .people
            .iter()
            .filter_map(|b| Some((off(b)?, b)))
            .filter(|(d, _)| *d < 1.0)
            .collect();
        all.sort_by(|a, b| a.0.total_cmp(&b.0));
        let shows = |b: &Body| match &self.kind {
            Kind::Out(v) => b.seen || b.shows(field, v.at),
            Kind::Above(..) => b.seen,
        };
        Ok(all.into_iter().find(|(_, b)| shows(b)).map(|(_, b)| b.id))
    }

    /// A spot of it nearer: so many times as large, the point in the middle.
    /// (None: it is no picture out of the eyes, or the point is outside.)
    pub fn closer(&self, p: Point, times: f32, size: (usize, usize)) -> Option<View> {
        let Kind::Out(v) = self.kind else {
            return None;
        };
        let d = v.ray(self.spot(p).ok()?);
        let (yaw, pitch) = ((-d.x).atan2(-d.z), d.y.atan2(d.length_xz()));
        let half = (size.0 as f32 / 2.0 / (v.per() * times)).atan();
        let fov = (half.to_degrees() * 2.0).max(3.0);
        Some(View::new(v.at, yaw, pitch, fov, size))
    }

    /// Which picture it was, for those who may have meant another.
    pub fn which(&self, now: f64) -> String {
        let ago = now - self.taken;
        match &self.kind {
            Kind::Out(v) => {
                let deg = super::field::bearing_of(v.yaw);
                let way = super::field::point(deg);
                format!(
                    "the one of {ago:.0} s ago, looking {way} {deg:.0}°, {:.0} degrees wide",
                    v.fov
                )
            }
            Kind::Above(..) => format!("the one of {ago:.0} s ago, from above"),
        }
    }

    /// Where someone was in it.
    pub fn whereabouts(&self, id: ClientId) -> Option<Vec3> {
        self.people.iter().find(|b| b.id == id).map(|b| b.at)
    }

    /// What is at the point, to look at it or to aim at it: people too, and
    /// where there is only the sky, that way.
    pub fn there(&self, field: &Field, p: Point) -> Result<Vec3, String> {
        let Kind::Out(v) = self.kind else {
            return self.place(field, p);
        };
        let d = v.ray(self.spot(p)?);
        let mut far = field.map.raycast(v.at, d, SKY).unwrap_or(SKY);
        if let Some(at) = self.who(field, p)?.and_then(|id| self.whereabouts(id)) {
            far = far.min(at.distance(v.at));
        }
        Ok(v.at + d * far)
    }

    /// What is at the point, not looking at people: a spot on the ground or
    /// on something, to go to.
    pub fn place(&self, field: &Field, p: Point) -> Result<Vec3, String> {
        let [x, y] = self.spot(p)?;
        match self.kind {
            Kind::Out(v) => {
                let d = v.ray([x, y]);
                let far = field.map.raycast(v.at, d, SKY).ok_or_else(|| {
                    format!("there is only sky at {p} in your last picture: point at the ground")
                })?;
                // (Short of a wall, not in it.)
                Ok(v.at + d * (far - 0.3).max(0.0))
            }
            Kind::Above(mid, r, size) => {
                let per = size as f32 / (r * 2.0);
                Ok(field.ground(mid.x - r + x / per, mid.z - r + y / per))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vimfps_core::map::Map;

    fn point(s: &str) -> Point {
        Point::parse(s).unwrap().unwrap()
    }

    #[test]
    fn points() {
        assert_eq!(point("@412,230").to_string(), "@412,230");
        assert_eq!(point(" @ 33% , 42.4 %").to_string(), "@33%,42%");
        assert!(Point::parse("#7").is_none() && Point::parse("12,-40").is_none());
        for bad in ["@", "@412", "@left,top", "@1,inf"] {
            assert!(Point::parse(bad).unwrap().is_err(), "{bad}");
        }
    }

    #[test]
    fn whom_and_what_one_points_at() {
        let field = Field::new(Map::firing_range());
        let at = field.ground(0.0, 0.0) + Vec3::new(0.0, 1.6, 0.0);
        let body = |id: ClientId, x: f32, z: f32| Body {
            id,
            at: field.ground(x, z),
            tall: 1.9,
            wide: 0.62,
            seen: true,
        };
        for (fov, size) in [
            (90.0, (1280, 720)),
            (150.0, (1536, 600)),
            (360.0, (1536, 720)),
        ] {
            let view = View::new(at, 0.3, 0.0, fov, size);
            let there = Vec3::from_angles(0.5, 0.0) * 50.0;
            let s = Sight {
                taken: 0.0,
                kind: Kind::Out(view),
                people: vec![
                    body(7, at.x + there.x, at.z + there.z),
                    body(9, at.x + 30.0, at.z + 40.0),
                ],
                moment: None,
            };
            let ([x, y], _) = view
                .place(s.people[0].at + Vec3::new(0.0, 0.9, 0.0))
                .unwrap();
            let who = |x: f32, y: f32| s.who(&field, point(&format!("@{x:.0},{y:.0}"))).unwrap();
            // On them, a little beside them; not anywhere else.
            assert_eq!(who(x, y), Some(7), "{fov}");
            assert_eq!(who(x + 9.0, y - 7.0), Some(7), "{fov}");
            assert_eq!(who(x + 45.0, y), None, "{fov}");
            assert_eq!(who(x, y - 60.0), None, "{fov}");
            let share = format!(
                "@{:.1}%,{:.1}%",
                x / size.0 as f32 * 100.0,
                y / size.1 as f32 * 100.0
            );
            assert_eq!(s.who(&field, point(&share)).unwrap(), Some(7), "{fov}");
            assert!(
                s.who(&field, point("@5000,10"))
                    .unwrap_err()
                    .contains("outside")
            );
            // The ground at their feet is where they stand.
            let ([x, y], _) = view
                .place(s.people[0].at + Vec3::new(0.0, 0.02, 0.0))
                .unwrap();
            let p = s.place(&field, point(&format!("@{x},{y}"))).unwrap();
            assert!(p.distance(s.people[0].at) < 6.0, "{fov}: {p:?}");
            // One goes nowhere into the sky, but can look there.
            let sky = point("@50%,1%");
            assert!(s.place(&field, sky).is_err() || fov > 200.0);
            let up = s.there(&field, sky).unwrap() - at;
            assert!(
                up.normalize()
                    .dot(view.ray([size.0 as f32 / 2.0, size.1 as f32 * 0.01]))
                    > 0.999
            );
            // Nearer: what is at the point is in the middle, and as many times
            // as large; also in the lower half, and at the edges.
            for (x, y) in [(x, y), (20.0, 330.0), (900.0, size.1 as f32 * 0.8)] {
                let p = point(&format!("@{x},{y}"));
                let near = s.closer(p, 4.0, (640, 480)).unwrap();
                let far = view.at + view.ray([x, y]) * 30.0;
                let ([a, b], _) = near.place(far).unwrap();
                assert!((a - 320.0).abs() < 1.5 && (b - 240.0).abs() < 1.5);
                assert!((near.per() / view.per() - 4.0).abs() < 0.1);
            }
            assert!(s.closer(point("@4000,1"), 4.0, (640, 480)).is_none());
            // To aim at them is to aim at them, not at what is behind.
            let mid = s.people[0].at + Vec3::new(0.0, 0.9, 0.0);
            let ([x, y], _) = view.place(mid).unwrap();
            let p = s.there(&field, point(&format!("@{x},{y}"))).unwrap();
            assert!(p.distance(mid) < 0.5, "{fov}: {p:?} {mid:?}");
        }
        // From above: to the metre.
        let s = Sight {
            taken: 0.0,
            kind: Kind::Above(Vec3::ZERO, 50.0, 900),
            people: vec![body(7, 10.0, -20.0)],
            moment: None,
        };
        assert!(s.closer(point("@540,270"), 4.0, (640, 480)).is_none());
        assert_eq!(s.who(&field, point("@540,270")).unwrap(), Some(7));
        assert_eq!(s.who(&field, point("@600,270")).unwrap(), None);
        let p = s.place(&field, point("@540,270")).unwrap();
        assert!(
            (p.x - 10.0).abs() < 0.1 && (p.z + 20.0).abs() < 0.1,
            "{p:?}"
        );
    }
}
