//! (For now: how long a tick really is on each system, by how the match waits.)
use std::io::Write;
use std::time::{Duration, Instant};

const EACH: Duration = Duration::from_micros(16_667);

async fn ticks() -> (f64, f64) {
    let mut i = tokio::time::interval(EACH);
    i.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    i.tick().await;
    let (from, mut last, mut worst) = (Instant::now(), Instant::now(), 0.0f64);
    for _ in 0..90 {
        i.tick().await;
        worst = worst.max(last.elapsed().as_secs_f64() * 1e3);
        last = Instant::now();
    }
    (from.elapsed().as_secs_f64() * 1e3 / 90.0, worst)
}

fn say(what: &str, (mean, worst): (f64, f64)) {
    let _ = writeln!(
        std::io::stderr(),
        "PACE {what}: {mean:.2} ms a tick, worst {worst:.1}"
    );
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn pthread_set_qos_class_self_np(class: u32, rel: i32) -> i32;
}

fn one(io: bool, qos: bool) -> (f64, f64) {
    std::thread::spawn(move || {
        #[cfg(target_os = "macos")]
        if qos {
            unsafe { pthread_set_qos_class_self_np(0x21, 0) };
        }
        let _ = qos;
        let mut b = tokio::runtime::Builder::new_current_thread();
        let rt = if io { b.enable_all() } else { b.enable_time() }
            .build()
            .unwrap();
        rt.block_on(ticks())
    })
    .join()
    .unwrap()
}

#[test]
fn pace() {
    for round in 0..2 {
        let rt = tokio::runtime::Runtime::new().unwrap();
        say(
            &format!("{round} many threads"),
            rt.block_on(async { tokio::spawn(ticks()).await.unwrap() }),
        );
        say(&format!("{round} own, no io"), one(false, false));
        say(&format!("{round} own, io"), one(true, false));
        say(&format!("{round} own, no io, qos"), one(false, true));
        say(&format!("{round} own, io, qos"), one(true, true));
        let (from, mut next) = (Instant::now(), Instant::now());
        for _ in 0..90 {
            next += EACH;
            std::thread::sleep(next.saturating_duration_since(Instant::now()));
        }
        say(
            &format!("{round} plain sleep, fixed times"),
            (from.elapsed().as_secs_f64() * 1e3 / 90.0, 0.0),
        );
    }
}
