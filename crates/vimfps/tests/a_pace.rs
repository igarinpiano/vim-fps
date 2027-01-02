//! (For now: which way of waiting is fine enough on each system.)
use std::io::Write;
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
mod mac {
    use std::time::Instant;
    #[repr(C)]
    pub struct Base {
        pub numer: u32,
        pub denom: u32,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Kevent {
        pub ident: usize,
        pub filter: i16,
        pub flags: u16,
        pub fflags: u32,
        pub data: isize,
        pub udata: usize,
    }
    unsafe extern "C" {
        pub fn pthread_set_qos_class_self_np(class: u32, rel: i32) -> i32;
        pub fn mach_absolute_time() -> u64;
        pub fn mach_wait_until(at: u64) -> i32;
        pub fn mach_timebase_info(b: *mut Base) -> i32;
        pub fn kqueue() -> i32;
        pub fn kevent(
            q: i32,
            a: *const Kevent,
            n: i32,
            b: *mut Kevent,
            m: i32,
            t: *const u8,
        ) -> i32;
    }
    pub fn mach_until(t: Instant) {
        let mut b = Base { numer: 0, denom: 0 };
        unsafe {
            mach_timebase_info(&mut b);
            let ns = t.saturating_duration_since(Instant::now()).as_nanos() as u64;
            mach_wait_until(mach_absolute_time() + ns * u64::from(b.denom) / u64::from(b.numer));
        }
    }
    pub fn critical(q: i32, t: Instant) {
        let ns = t.saturating_duration_since(Instant::now()).as_nanos() as isize;
        // EVFILT_TIMER, EV_ADD | EV_ONESHOT, NOTE_NSECONDS | NOTE_CRITICAL
        let a = Kevent {
            ident: 1,
            filter: -7,
            flags: 0x11,
            fflags: 0x4 | 0x20,
            data: ns.max(1),
            udata: 0,
        };
        let mut b = a;
        unsafe { kevent(q, &a, 1, &mut b, 1, std::ptr::null()) };
    }
}

fn run(what: &str, each: Duration, qos: bool, mut until: impl FnMut(Instant) + Send + 'static) {
    let (mean, worst, late) = std::thread::spawn(move || {
        #[cfg(target_os = "macos")]
        if qos {
            unsafe { mac::pthread_set_qos_class_self_np(0x21, 0) };
        }
        let _ = qos;
        let n = (0.8 / each.as_secs_f64()) as u32;
        let (from, mut next, mut last) = (Instant::now(), Instant::now(), Instant::now());
        let (mut worst, mut late) = (0.0f64, 0.0f64);
        for _ in 0..n {
            next += each;
            until(next);
            let now = Instant::now();
            late += now.saturating_duration_since(next).as_secs_f64() * 1e3;
            worst = worst.max((now - last).as_secs_f64() * 1e3);
            last = now;
            next = next.max(now);
        }
        (
            from.elapsed().as_secs_f64() * 1e3 / f64::from(n),
            worst,
            late / f64::from(n),
        )
    })
    .join()
    .unwrap();
    let _ = writeln!(
        std::io::stderr(),
        "PACE {:.2} ms {what}: {mean:.2} each, {late:.2} late, worst {worst:.1}",
        each.as_secs_f64() * 1e3
    );
}

fn sleep(t: Instant) {
    std::thread::sleep(t.saturating_duration_since(Instant::now()));
}

#[test]
fn pace() {
    for hz in [120.0, 240.0, 1000.0] {
        let each = Duration::from_secs_f64(1.0 / hz);
        run("sleep", each, false, sleep);
        run("sleep, qos", each, true, sleep);
        #[cfg(target_os = "macos")]
        {
            run("mach", each, false, mac::mach_until);
            run("mach, qos", each, true, mac::mach_until);
            for qos in [false, true] {
                let q = unsafe { mac::kqueue() };
                run(
                    if qos { "critical, qos" } else { "critical" },
                    each,
                    qos,
                    move |t| mac::critical(q, t),
                );
            }
        }
        run("sleep, then yield for 2 ms", each, true, |t| {
            sleep(t.checked_sub(Duration::from_millis(2)).unwrap_or(t));
            while Instant::now() < t {
                std::thread::yield_now();
            }
        });
    }
}
