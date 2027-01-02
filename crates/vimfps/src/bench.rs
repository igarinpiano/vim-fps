//! `vimfps bench`: how many bots this machine carries. One match, worked out
//! as a host does it, with more and more bots in it; and how many pictures for
//! AI players it draws in a second. The same work everywhere: the match has a
//! fixed seed and goes on by fixed steps, as fast as the machine can.
//!
//! Whatever else the machine does at the same time only ever makes it slower.
//! So each stretch of the match is played twice, some seconds apart, and of
//! each tick the faster time counts.

use crate::ai::{field::Field, film, pilot::Pilot, world::World};
use crate::post::{Admins, Clients, Line, Post};
use crate::wire::{Out, WIRE};
use serde::Serialize;
use std::collections::VecDeque;
use std::io::Write;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use vimfps_core::sim::TICK_RATE;
use vimfps_core::{ClientId, Config, PROTOCOL, Room, ServerMsg, Target};

#[derive(clap::Args)]
pub struct BenchArgs {
    /// 結果を JSON で書き出す (- は標準出力。グラフは出しません)
    #[arg(long, value_name = "FILE")]
    pub json: Option<String>,
}

const SEED: u64 = 7;
const DT: f32 = 1.0 / TICK_RATE;
/// What a tick may take (ms) in a match that keeps up.
const BUDGET: f64 = 1000.0 / TICK_RATE as f64;
/// Ticks before measuring, for the new ones to find their way, and measured.
const WARM: usize = 45;
const TICKS: usize = 90;
/// So long at the least until they are measured again.
const APART: Duration = Duration::from_secs(5);
/// It is over once ticks take this many times too long, or with so many bots.
const OVER: f64 = 1.5;
const MOST: u32 = 5000;
/// What makes 1000 points: a match with so many bots, and a picture every PACE
/// seconds for AI_REF AI players. (Not to be changed: points are compared.)
const BOTS_REF: f64 = 500.0;
const AI_REF: f64 = 100.0;
const PACE: f64 = 5.0;

/// What one number of bots took (ms a tick).
#[derive(Serialize, Clone, Copy)]
struct Level {
    bots: u32,
    ms: f64,
    /// The slowest tenth of the ticks.
    slow: f64,
    /// The slowest one.
    worst: f64,
}

/// What a match full of people takes, each with a picture of it of their own.
#[derive(Serialize, Clone, Copy)]
struct People {
    people: u32,
    bots: u32,
    /// A tick (ms), with what everybody is told.
    ms: f64,
    worst: f64,
    /// What goes out to all of them (Mbit/s).
    mbits: f64,
}

#[derive(Serialize)]
struct Report {
    version: &'static str,
    cpu: String,
    cores: usize,
    os: String,
    levels: Vec<Level>,
    people: People,
    /// So many bots at 60 ticks a second, on average.
    bots: f64,
    /// ... and in the slowest moments, too.
    smooth: f64,
    /// Pictures for AI players in a second.
    pictures: f64,
    score: u32,
}

/// How many bots come next: by tens, and in a crowd by a tenth.
fn next(n: u32) -> u32 {
    n + (n / 100 * 10).max(10)
}

/// The middle and the slowest of what the ticks took.
fn sum_up(bots: u32, mut took: Vec<f64>) -> Level {
    took.sort_by(f64::total_cmp);
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len().max(1) as f64;
    let last = took.len() - (took.len() / 10).max(1).min(took.len());
    Level {
        bots,
        ms: mean(&took),
        slow: mean(&took[last..]),
        worst: took.last().copied().unwrap_or(0.0),
    }
}

/// Without the bumps: each value the middle one of the five around it.
fn evened(v: &[f64]) -> Vec<f64> {
    let around = |i: usize| {
        let k = i.min(v.len() - 1 - i).min(2);
        let mut five = v[i - k..=i + k].to_vec();
        five.sort_by(f64::total_cmp);
        five[k]
    };
    (0..v.len()).map(around).collect()
}

/// More bots never take less time: what still says otherwise is averaged (each
/// run of falling values becomes their mean).
fn rising(v: &[f64]) -> Vec<f64> {
    let mut runs: Vec<(f64, usize)> = Vec::new();
    for x in v {
        let mut run = (*x, 1);
        while let Some((x, n)) = runs.last().copied()
            && x > run.0
        {
            let all = n + run.1;
            run = ((x * n as f64 + run.0 * run.1 as f64) / all as f64, all);
            runs.pop();
        }
        runs.push(run);
    }
    let long = |(x, n)| std::iter::repeat_n(x, n);
    runs.into_iter().flat_map(long).collect()
}

/// With how many bots the time reaches the budget: between two levels in
/// proportion, past the last one by the way it has gone.
fn carries(levels: &[Level], of: impl Fn(&Level) -> f64) -> f64 {
    let v = rising(&evened(&levels.iter().map(of).collect::<Vec<_>>()));
    let at = |i: usize| levels[i].bots as f64;
    let Some(i) = v.iter().position(|ms| *ms > BUDGET) else {
        return match v.last() {
            Some(ms) => at(v.len() - 1) * BUDGET / ms.max(1e-6),
            None => 0.0,
        };
    };
    let (n0, t0) = if i == 0 {
        (0.0, 0.0)
    } else {
        (at(i - 1), v[i - 1])
    };
    n0 + (at(i) - n0) * (BUDGET - t0) / (v[i] - t0).max(1e-9)
}

/// 1000 for what it takes to carry all a host takes (BOTS_REF, AI_REF), twice
/// that for twice as much. (The geometric mean: every part counts the same.)
fn score(bots: f64, smooth: f64, pictures: f64) -> u32 {
    let parts = [bots / BOTS_REF, smooth / BOTS_REF, pictures * PACE / AI_REF];
    let product: f64 = parts.iter().map(|p| p.max(1e-4)).product();
    (1000.0 * product.cbrt()).round() as u32
}

/// A stretch of the match that is to be measured once more: how it stood
/// before, and what its ticks took.
struct Once {
    at: Instant,
    bots: u32,
    room: Room,
    took: Vec<f64>,
}

/// The match with more and more bots, with one who watches it. What it has to
/// say is written down as for a player at the other end of a connection.
fn levels(mut each: impl FnMut(&Level)) -> Vec<Level> {
    let mut room = Room::bench(SEED);
    room.hands = vimfps_core::crew::cores();
    let _ = room.join_as("bench", None, PROTOCOL, true, false);
    room.drain();
    let tick = |room: &mut Room| {
        let from = Instant::now();
        room.tick(DT);
        for (_, m) in room.drain() {
            std::hint::black_box(serde_json::to_string(&m).ok());
        }
        from.elapsed().as_secs_f64() * 1000.0
    };
    let mut again = |mut o: Once| {
        for t in &mut o.took {
            *t = t.min(tick(&mut o.room));
        }
        let l = sum_up(o.bots, o.took);
        each(&l);
        l
    };
    let mut out: Vec<Level> = Vec::new();
    let mut waiting: VecDeque<Once> = VecDeque::new();
    let mut n = 10;
    while n <= MOST {
        room.crowd(n);
        for _ in 0..WARM {
            tick(&mut room);
        }
        let before = room.clone();
        let took = (0..TICKS).map(|_| tick(&mut room)).collect();
        waiting.push_back(Once {
            at: Instant::now(),
            bots: n,
            room: before,
            took,
        });
        while waiting.front().is_some_and(|o| o.at.elapsed() >= APART)
            && let Some(o) = waiting.pop_front()
        {
            out.push(again(o));
        }
        // (Twice in a row: they may take less with a few more.)
        if out.len() > 1 && out[out.len() - 2..].iter().all(|l| l.ms > BUDGET * OVER) {
            break;
        }
        n = next(n);
    }
    out.extend(waiting.into_iter().map(again));
    out
}

/// As many people as a host takes, and as many bots. (Nobody steers them:
/// they are shot, and come back.) What they are told is made as a host makes
/// it, for pages that read the short form.
fn people() -> People {
    const PEOPLE: u32 = 100;
    let mut room = Room::bench(SEED);
    room.cfg.max_players = PEOPLE as usize;
    room.hands = vimfps_core::crew::cores();
    let mut clients = Clients::new();
    let mut ends = Vec::new();
    for _ in 0..PEOPLE {
        if let Ok(id) = room.join_as("bench", None, PROTOCOL, false, false) {
            let (tx, rx) = mpsc::channel(1000);
            clients.insert(id, Line::far(tx, WIRE));
            ends.push(rx);
        }
    }
    room.crowd(PEOPLE);
    let (mut post, mut admins) = (Post::default(), Admins::new());
    let mut tick = |ends: &mut Vec<mpsc::Receiver<Out>>| {
        let from = Instant::now();
        room.tick(DT);
        let said = room.drain();
        post.deliver(&room, &mut clients, &mut admins, said);
        let ms = from.elapsed().as_secs_f64() * 1000.0;
        let mut bytes = 0;
        for end in ends {
            while let Ok(out) = end.try_recv() {
                bytes += match out {
                    Out::Text(t) => t.len(),
                    Out::Packed(b) => b.len(),
                };
            }
        }
        (ms, bytes)
    };
    for _ in 0..WARM {
        tick(&mut ends);
    }
    let all: Vec<(f64, usize)> = (0..TICKS * 4).map(|_| tick(&mut ends)).collect();
    let bytes: usize = all.iter().map(|t| t.1).sum();
    let l = sum_up(PEOPLE, all.iter().map(|t| t.0).collect());
    People {
        people: PEOPLE,
        bots: PEOPLE,
        ms: l.ms,
        worst: l.worst,
        mbits: bytes as f64 * 8.0 / 1e6 / (all.len() as f64 * DT as f64),
    }
}

/// Pictures drawn in a second, by as many hands as a host has.
fn pictures(secs: f64) -> f64 {
    let mut room = Room::new(Config {
        seed: SEED,
        bots: 30,
        ring: false,
        ..Default::default()
    });
    let Some((id, mut pilot)) = enter(&mut room) else {
        return 0.0;
    };
    let mut reel = film::Reel::default();
    let mut plan = |reel: &mut film::Reel| {
        for _ in 0..30 {
            room.tick(DT);
            for (to, m) in room.drain() {
                if to == Target::All || to == Target::One(id) {
                    pilot.recv(&m);
                }
            }
            for m in pilot.tick(DT) {
                room.handle(id, m);
            }
        }
        film::picture(&film::Order::default(), &pilot, reel).ok()
    };
    // (A dozen looks from as many places, made beforehand.)
    let plans: Vec<Vec<film::Plan>> = (0..film::hands())
        .map(|_| (0..12).filter_map(|_| plan(&mut reel)).collect())
        .collect();
    let shelf = film::Shelf::default();
    let from = Instant::now();
    let until = Duration::from_secs_f64(secs);
    let made: usize = std::thread::scope(|s| {
        let draw = |mine: Vec<film::Plan>| {
            let shelf = &shelf;
            s.spawn(move || {
                let mut n = 0;
                for p in mine.iter().cycle() {
                    p.clone().draw(shelf);
                    n += 1;
                    if from.elapsed() >= until {
                        break;
                    }
                }
                n
            })
        };
        let all: Vec<_> = plans.into_iter().map(draw).collect();
        all.into_iter().filter_map(|h| h.join().ok()).sum()
    });
    made as f64 / from.elapsed().as_secs_f64()
}

/// An AI player in the match.
fn enter(room: &mut Room) -> Option<(ClientId, Pilot)> {
    let id = room.join_as("bench", None, PROTOCOL, false, true).ok()?;
    let mine: Vec<ServerMsg> = room
        .drain()
        .into_iter()
        .filter(|(to, _)| *to == Target::One(id))
        .map(|(_, m)| m)
        .collect();
    let welcome = mine
        .into_iter()
        .find(|m| matches!(m, ServerMsg::Welcome { .. }))?;
    let world = World::new(welcome, |map| Arc::new(Field::new(map)))?;
    Some((id, Pilot::new(world, crate::ai::DEFAULT_SKILL, SEED)))
}

/// The processor's name, as far as the system tells.
fn cpu() -> String {
    let named = |text: String, key: &str| {
        let line = text.lines().find(|l| l.starts_with(key))?.to_string();
        Some(line.split_once(':')?.1.trim().to_string())
    };
    let sysctl = || {
        let mut c = std::process::Command::new("sysctl");
        let out = c.args(["-n", "machdep.cpu.brand_string"]).output().ok()?;
        String::from_utf8(out.stdout).ok()
    };
    let found = if cfg!(target_os = "linux") {
        std::fs::read_to_string("/proc/cpuinfo")
            .ok()
            .and_then(|t| named(t, "model name"))
    } else if cfg!(windows) {
        std::env::var("PROCESSOR_IDENTIFIER").ok()
    } else {
        sysctl()
    };
    let found = found.map(|s| vimfps_core::sim::printable(s.trim()));
    found.filter(|s| !s.is_empty()).unwrap_or("CPU".into())
}

/// How wide the bars are, for up to WIDEST ms.
const WIDE: usize = 45;
const WIDEST: f64 = BUDGET * OVER;

/// One line of the graph: the middle, the slowest behind it, and where the
/// budget ends.
fn bar(l: &Level) -> String {
    let cells = |ms: f64| ((ms / WIDEST * WIDE as f64).round() as usize).min(WIDE);
    let (mid, slow, end) = (cells(l.ms), cells(l.slow), cells(BUDGET));
    let mut out: String = (0..WIDE)
        .map(|i| match i {
            _ if i < mid || i == 0 => '█',
            _ if i < slow => '░',
            _ if i == end => '│',
            _ => ' ',
        })
        .collect();
    if l.slow > WIDEST {
        out.push('▶');
    }
    out.trim_end().to_string()
}

fn row(l: &Level) -> String {
    let times = (1000.0 / l.ms.max(1e-3)).round();
    format!(
        "{:>6} {:>7.1} {:>7.1} {:>7.1} {:>7}  {}",
        l.bots,
        l.ms,
        l.slow,
        l.worst,
        times,
        bar(l)
    )
}

fn count(n: f64) -> String {
    format!("{} 体", n.floor() as u64)
}

pub fn run(args: &BenchArgs) -> i32 {
    let quiet = args.json.as_deref() == Some("-");
    let say = |line: &str| {
        if !quiet {
            println!("{line}");
            let _ = std::io::stdout().flush();
        }
    };
    let (cpu, cores) = (
        cpu(),
        std::thread::available_parallelism().map_or(1, |n| n.get()),
    );
    let os = format!("{} {}", std::env::consts::OS, std::env::consts::ARCH);
    say(&format!(
        "vim-fps ベンチマーク  v{} · {cpu} · {cores} コア · {os}",
        vimfps_core::VERSION
    ));
    say("bot を増やしながら、同じ試合を全力で計算します (1〜2 分。ほかのアプリは閉じてください)。");
    say("試合は 1 秒に 60 回計算します。1 回が 16.7 ms (│ の線) を超えると、試合が遅れます。");
    if cfg!(debug_assertions) {
        say("注意: 開発用のビルドです。公開版よりずっと遅い結果になります。");
    }
    say("");
    say(
        "   bot    平均  遅い時    最大   回/秒  1 回の計算にかかる時間  █ 平均  ░ 遅い時 (遅いほうの 1 割)",
    );
    let levels = levels(|l| say(&row(l)));
    say("");
    let people = people();
    say("AI に渡す画像を描いています…");
    let pictures = (0..3).map(|_| pictures(1.5)).fold(0.0, f64::max);
    let bots = carries(&levels, |l| l.ms);
    let smooth = carries(&levels, |l| l.slow);
    let r = Report {
        version: vimfps_core::VERSION,
        cpu,
        cores,
        os,
        score: score(bots, smooth, pictures),
        levels,
        people,
        bots,
        smooth,
        pictures,
    };
    say("");
    say(&format!(
        "耐えられる bot   {}  (平均で 1 秒に 60 回)",
        count(r.bots)
    ));
    say(&format!(
        "滑らかなのは     {}  (遅い時でも 1 秒に 60 回)",
        count(r.smooth)
    ));
    say(&format!(
        "人が {} 人いると  1 回 {:.1} ms、いちばん遅い 1 回 {:.1} ms、送る量 {:.0} Mbit/s  (bot も {} 体)",
        people.people, people.ms, people.worst, people.mbits, people.bots
    ));
    say(&format!(
        "AI に渡す画像    1 秒に {:.1} 枚  (5 秒に 1 枚ずつなら、AI {})",
        r.pictures,
        count(r.pictures * PACE)
    ));
    say("");
    say(&format!("総合スコア       {}", r.score));
    say(
        "  (1000 = bot 500 体でも滑らかで、AI 100 体に 5 秒に 1 枚ずつ画像を渡せる。3 つの相乗平均)",
    );
    let Some(file) = &args.json else { return 0 };
    let text = serde_json::to_string_pretty(&r).unwrap_or_default();
    if quiet {
        println!("{text}");
    } else if let Err(e) = std::fs::write(file, text + "\n") {
        eprintln!("error: {file} に書けません: {e}");
        return 1;
    } else {
        say(&format!("結果を {file} に書きました"));
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(f: impl Fn(f64) -> f64) -> Vec<Level> {
        let mut v = Vec::new();
        let mut n = 10;
        while n < 900 {
            let ms = f(n as f64);
            v.push(Level {
                bots: n,
                ms,
                slow: ms * 1.5,
                worst: ms * 2.0,
            });
            n = next(n);
        }
        v
    }

    #[test]
    fn it_goes_up_in_small_steps() {
        let (mut n, mut all) = (10, vec![]);
        while n <= 600 {
            all.push(n);
            n = next(n);
        }
        assert_eq!(all[..11], [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110]);
        assert!(all.windows(2).all(|w| w[1] - w[0] <= 10.max(w[0] / 10)));
        assert!(all.len() > 30);
    }

    #[test]
    fn what_a_machine_carries() {
        // A twentieth of a millisecond a bot: 333 of them, and 222 smoothly.
        let l = line(|n| n / 20.0);
        assert!((carries(&l, |l| l.ms) - 333.3).abs() < 0.5);
        assert!((carries(&l, |l| l.slow) - 222.2).abs() < 0.5);
        // One level that was slow by chance does not end it.
        let mut odd = l.clone();
        odd[3].ms = 40.0;
        assert!((carries(&odd, |l| l.ms) - 333.3).abs() < 0.5);
        // One that is never too slow: by the way it goes.
        let fast = line(|n| n / 100.0);
        assert!((carries(&fast, |l| l.ms) - 1666.7).abs() < 1.0);
        // One that is too slow from the start.
        let slow = line(|n| n * 5.0);
        assert!((carries(&slow, |l| l.ms) - 3.33).abs() < 0.01);
        assert_eq!(carries(&[], |l| l.ms), 0.0);
    }

    #[test]
    fn falling_values_are_evened_out() {
        assert_eq!(rising(&[1.0, 2.0, 3.0]), [1.0, 2.0, 3.0]);
        assert_eq!(rising(&[1.0, 4.0, 2.0, 5.0]), [1.0, 3.0, 3.0, 5.0]);
        assert_eq!(rising(&[3.0, 2.0, 1.0]), [2.0, 2.0, 2.0]);
        let bumps = [1.0, 2.0, 9.0, 4.0, 5.0, 1.0, 7.0];
        assert_eq!(evened(&bumps), [1.0, 2.0, 4.0, 4.0, 5.0, 5.0, 7.0]);
        assert_eq!(evened(&rising(&[])), [0.0; 0]);
    }

    #[test]
    fn a_thousand_points_are_all_a_host_takes() {
        assert_eq!(score(500.0, 500.0, 20.0), 1000);
        assert_eq!(score(1000.0, 1000.0, 40.0), 2000);
        assert_eq!(score(250.0, 1000.0, 20.0), 1000);
        assert_eq!(score(0.0, 0.0, 0.0), 0);
    }

    #[test]
    fn the_graph_shows_where_it_ends() {
        let l = |ms, slow| Level {
            bots: 10,
            ms,
            slow,
            worst: slow,
        };
        let end = bar(&l(1.0, 2.0)).chars().position(|c| c == '│');
        assert_eq!(end, Some(30));
        // (Past the line it is covered.)
        assert!(!bar(&l(20.0, 22.0)).contains('│'));
        assert!(bar(&l(20.0, 60.0)).ends_with('▶'));
        assert!(bar(&l(0.0, 0.0)).starts_with('█'));
    }

    /// The very same match every time.
    #[test]
    fn the_work_is_always_the_same() {
        let run = || {
            let mut r = Room::bench(SEED);
            let mut said = String::new();
            for n in [10, 40] {
                r.crowd(n);
                for _ in 0..90 {
                    r.tick(DT);
                    for (_, m) in r.drain() {
                        said += &serde_json::to_string(&m).unwrap();
                    }
                }
            }
            said
        };
        let one = run();
        assert!(one.len() > 10_000 && one == run());
    }

    /// `cargo test --release -p vimfps what_people_take -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn what_people_take() {
        for _ in 0..3 {
            println!("{}", serde_json::to_string(&people()).unwrap());
        }
    }
}
