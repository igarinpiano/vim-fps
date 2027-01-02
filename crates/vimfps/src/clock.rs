//! Waiting for a moment to the millisecond, on a thread of one's own.

use std::time::{Duration, Instant};

/// Waits until it is time.
pub struct Alarm {
    #[cfg(target_os = "macos")]
    queue: Option<std::os::fd::OwnedFd>,
}

impl Alarm {
    pub fn new() -> Alarm {
        Alarm {
            #[cfg(target_os = "macos")]
            queue: mac::queue(),
        }
    }

    pub fn until(&self, then: Instant) {
        let left = then.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        #[cfg(target_os = "macos")]
        if let Some(queue) = &self.queue
            && mac::wait(queue, left)
        {
            return;
        }
        std::thread::sleep(left);
    }
}

/// When it is time again and again. One that is late does not put off the next
/// ones, but those that were missed are left out.
pub struct Beat {
    alarm: Alarm,
    each: Duration,
    next: Instant,
}

impl Beat {
    pub fn new(each: Duration) -> Beat {
        Beat {
            alarm: Alarm::new(),
            each,
            next: Instant::now(),
        }
    }

    pub fn wait(&mut self) {
        self.next += self.each;
        let now = Instant::now();
        if self.next + self.each < now {
            self.next = now;
        }
        self.alarm.until(self.next);
    }
}

/// macOS puts off whoever sleeps for a few milliseconds, to save power: 8 ms
/// become 26. But for a timer that is said to be critical.
#[cfg(target_os = "macos")]
mod mac {
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::time::Duration;

    /// `struct kevent` of <sys/event.h>.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Kevent {
        ident: usize,
        filter: i16,
        flags: u16,
        fflags: u32,
        data: isize,
        udata: *mut std::ffi::c_void,
    }

    const EVFILT_TIMER: i16 = -7;
    const EV_ADD: u16 = 0x1;
    const EV_ONESHOT: u16 = 0x10;
    const EV_ERROR: u16 = 0x4000;
    const NOTE_NSECONDS: u32 = 0x4;
    const NOTE_CRITICAL: u32 = 0x20;

    unsafe extern "C" {
        fn kqueue() -> i32;
        fn kevent(
            queue: i32,
            changes: *const Kevent,
            many: i32,
            events: *mut Kevent,
            room: i32,
            timeout: *const std::ffi::c_void,
        ) -> i32;
    }

    pub fn queue() -> Option<OwnedFd> {
        // SAFETY: it takes nothing; what it gives, unless it is -1, is a new
        // file descriptor, which is nobody else's.
        unsafe {
            let fd = kqueue();
            (fd >= 0).then(|| OwnedFd::from_raw_fd(fd))
        }
    }

    /// false: that did not work.
    pub fn wait(queue: &OwnedFd, left: Duration) -> bool {
        let timer = Kevent {
            ident: 1,
            filter: EVFILT_TIMER,
            flags: EV_ADD | EV_ONESHOT,
            fflags: NOTE_NSECONDS | NOTE_CRITICAL,
            data: left.as_nanos().max(1) as isize,
            udata: std::ptr::null_mut(),
        };
        let mut rang = timer;
        // SAFETY: both point to one `struct kevent` that outlives the call,
        // and no timeout is given.
        let n = unsafe { kevent(queue.as_raw_fd(), &timer, 1, &mut rang, 1, std::ptr::null()) };
        n == 1 && rang.flags & EV_ERROR == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_too_soon() {
        let alarm = Alarm::new();
        for ms in [0, 1, 3, 20] {
            let then = Instant::now() + Duration::from_millis(ms);
            alarm.until(then);
            assert!(Instant::now() + Duration::from_micros(200) >= then, "{ms}");
        }
    }

    #[test]
    fn what_was_missed_is_left_out() {
        let each = Duration::from_millis(5);
        let mut beat = Beat::new(each);
        beat.wait();
        std::thread::sleep(Duration::from_millis(100));
        let from = Instant::now();
        for _ in 0..8 {
            beat.wait();
        }
        // (The first two at once, at the most.)
        assert!(from.elapsed() >= each * 5, "{:?}", from.elapsed());
    }
}
