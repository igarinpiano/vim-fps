//! How finely a match is worked out and told: quality against speed (and the
//! traffic). It is only about that. What a gun does, how far one sees and how
//! good the bots are is the same on every level.

/// The levels, from the lightest on. HIGH is what there is without a word.
pub const LEVELS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
pub const HIGH: &str = "high";

/// So many a second is as fine as the clocks here go.
pub const MOST: f32 = 1000.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pace {
    /// Ticks a second.
    pub tick: f32,
    /// Snapshots a second, or none: as many as the fastest screen in the match
    /// shows (see `Room::send_rate`).
    pub send: Option<f32>,
    /// In a crowd the roster and the pickups go out this often (s).
    pub lists: f32,
}

impl Default for Pace {
    fn default() -> Pace {
        Pace {
            tick: 60.0,
            send: Some(20.0),
            lists: 0.5,
        }
    }
}

impl Pace {
    /// That of a level.
    pub fn of(level: &str) -> Option<Pace> {
        let pace = |tick, send, lists| Some(Pace { tick, send, lists });
        match level {
            "low" => pace(60.0, Some(10.0), 1.0),
            "medium" => pace(60.0, Some(15.0), 0.7),
            HIGH => Some(Pace::default()),
            "xhigh" => pace(120.0, Some(60.0), 0.2),
            "max" => pace(MOST, None, 0.05),
            _ => None,
        }
    }

    /// Time between two shots of a gun (s). At 60 ticks a second it is as many
    /// whole ticks as it takes. With more of them it stays what it is there:
    /// no gun fires faster for being worked out more finely.
    pub fn between(&self, interval: f32) -> f32 {
        const TICK: f32 = 1.0 / 60.0;
        if self.tick <= 60.0 {
            return interval;
        }
        let (mut left, mut ticks) = (interval, 0);
        while left > 0.0 {
            left = (left - TICK).max(0.0);
            ticks += 1;
        }
        // (A hair less, or rounding makes it one more of the small ones.)
        ticks as f32 * TICK - 1e-4
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_level_has_its_pace_and_high_is_as_ever() {
        let all: Vec<Pace> = LEVELS.iter().map(|l| Pace::of(l).unwrap()).collect();
        assert_eq!(Pace::of(HIGH), Some(Pace::default()));
        assert_eq!(Pace::of("ultra"), None);
        // Never worse than the level before.
        let send = |p: &Pace| p.send.unwrap_or(MOST);
        for two in all.windows(2) {
            assert!(two[0].tick <= two[1].tick && send(&two[0]) < send(&two[1]));
            assert!(two[0].lists > two[1].lists);
        }
    }

    #[test]
    fn no_gun_fires_faster() {
        for interval in [0.07, 0.1, 0.85, 1.3] {
            assert_eq!(Pace::default().between(interval), interval);
            // Ticks it takes at 60 a second, as a room counts them.
            let took = |pace: Pace| {
                let (mut left, mut t) = (pace.between(interval), 0.0f64);
                while left > 0.0 {
                    left = (left - 1.0 / pace.tick).max(0.0);
                    t += 1.0 / f64::from(pace.tick);
                }
                t
            };
            let at_60 = took(Pace::default());
            for tick in [120.0, 240.0, MOST] {
                let t = took(Pace {
                    tick,
                    ..Pace::default()
                });
                assert!(
                    (t - at_60).abs() < 1.1 / 1000.0,
                    "{interval} {tick}: {t} {at_60}"
                );
            }
        }
    }
}
