//! (For now: how long a tick really is on each system, by how the match waits.)
use std::io::Write;
use std::time::{Duration, Instant};

const EACH: Duration = Duration::from_micros(16_667);

async fn ticks(how: tokio::time::MissedTickBehavior) -> (f64, f64) {
    let mut i = tokio::time::interval(EACH);
    i.set_missed_tick_behavior(how);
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

fn one(io: bool, qos: bool, how: tokio::time::MissedTickBehavior) -> (f64, f64) {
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
        rt.block_on(ticks(how))
    })
    .join()
    .unwrap()
}

#[test]
fn pace() {
    real(0);
    real(40);
    real(140);
    use tokio::time::MissedTickBehavior::{Delay, Skip};
    for round in 0..1 {
        for (what, how) in [("delay", Delay), ("skip", Skip)] {
            say(&format!("{round} own, io, {what}"), one(true, false, how));
            say(
                &format!("{round} own, io, qos, {what}"),
                one(true, true, how),
            );
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(1)
                .enable_all()
                .build()
                .unwrap();
            let t = rt.block_on(async move { tokio::spawn(ticks(how)).await.unwrap() });
            say(&format!("{round} one worker, {what}"), t);
        }
    }
}

/// A real host: snapshots a second, and how long joining takes, with some more
/// there who read nothing.
fn real(others: usize) {
    use std::io::{BufRead, BufReader};
    use std::net::TcpStream;
    use std::process::{Command, Stdio};
    let port = 17000 + others;
    let mut child = Command::new(env!("CARGO_BIN_EXE_vimfps"))
        .args(["host", "--bind", "127.0.0.1", "--port", &port.to_string()])
        .args(["--no-config", "--no-update-check", "--no-network-check"])
        .args(["--web", "embedded", "--seed", "7", "--max-players", "1000"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap()).lines();
    while !out.next().unwrap().unwrap().contains("Ctrl+C") {}
    std::thread::spawn(move || out.for_each(drop));
    let come = |name: String| {
        let tcp = TcpStream::connect(("127.0.0.1", port as u16)).unwrap();
        tcp.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        let mut ws = tungstenite::client(format!("ws://127.0.0.1:{port}/ws"), tcp)
            .unwrap()
            .0;
        let join = format!(r#"{{"t":"join","name":"{name}","password":"","protocol":6}}"#);
        ws.send(tungstenite::Message::text(join)).unwrap();
        while !ws.read().unwrap().to_string().contains(r#""t":"welcome""#) {}
        ws
    };
    let from = Instant::now();
    let _there: Vec<_> = (0..others).map(|i| come(format!("p{i}"))).collect();
    let took = from.elapsed().as_secs_f64() * 1e3 / others.max(1) as f64;
    let mut me = come("me".into());
    let (from, mut last, mut worst, mut n) = (Instant::now(), Instant::now(), 0.0f64, 0);
    while from.elapsed() < Duration::from_secs(3) {
        let said = match me.read() {
            Ok(said) => said,
            Err(e) => {
                let _ = writeln!(
                    std::io::stderr(),
                    "PACE cut off after {:?}: {e}",
                    from.elapsed()
                );
                break;
            }
        };
        if said.to_string().starts_with(r#"{"t":"snap""#) {
            n += 1;
            worst = worst.max(last.elapsed().as_secs_f64() * 1e3);
            last = Instant::now();
        }
    }
    let _ = writeln!(
        std::io::stderr(),
        "PACE host with {others} more: {:.1} snapshots a second, longest wait {worst:.0} ms; {took:.1} ms to join",
        n as f64 / 3.0
    );
    let _ = child.kill();
    let _ = child.wait();
}
