//! Many hands for work that falls into parts which have nothing to do with
//! one another (what each of hundreds of bots sees). What comes out is the
//! same however many there are: every part is worked out from what there was
//! before, and put in its place.
//!
//! Nobody is waited for. Whoever asks does the work like everybody else, and
//! in the end also the parts that others have begun and not finished: on a
//! machine that is busy with something else they may be held up for longer
//! than all of it takes.

use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// More than these find nothing left to do.
const MOST: usize = 8;
/// For so long a part that somebody else has begun is left to them.
const PATIENCE: Duration = Duration::from_micros(40);

/// How many could work at the same time here.
pub fn cores() -> usize {
    static CORES: OnceLock<usize> = OnceLock::new();
    *CORES.get_or_init(|| std::thread::available_parallelism().map_or(1, |n| n.get()))
}

/// The results of `work` for 0..n, in that order, by up to `hands` at a time.
pub fn share<T, F>(hands: usize, n: usize, work: F) -> Vec<T>
where
    T: Clone + Send + Sync + 'static,
    F: Fn(usize) -> T + Send + Sync + 'static,
{
    let hands = hands.min(n).min(MOST);
    if hands < 2 || cfg!(target_arch = "wasm32") {
        return (0..n).map(work).collect();
    }
    let job = Arc::new(Job {
        work,
        next: AtomicUsize::new(0),
        done: (0..n).map(|_| OnceLock::new()).collect(),
    });
    crew().call(hands - 1, job.clone());
    job.help();
    let until = Instant::now() + PATIENCE;
    let result = |(i, done): (usize, &OnceLock<T>)| loop {
        if let Some(v) = done.get() {
            return v.clone();
        }
        if Instant::now() > until {
            return (job.work)(i);
        }
        std::hint::spin_loop();
    };
    job.done.iter().enumerate().map(result).collect()
}

struct Job<T, F> {
    work: F,
    /// The next part that nobody has begun.
    next: AtomicUsize,
    done: Vec<OnceLock<T>>,
}

trait Help: Send + Sync {
    /// Does parts of it until all are begun.
    fn help(&self);
}

impl<T: Send + Sync, F: Fn(usize) -> T + Send + Sync> Help for Job<T, F> {
    fn help(&self) {
        loop {
            let i = self.next.fetch_add(1, Relaxed);
            let Some(done) = self.done.get(i) else { return };
            // (Somebody may have been quicker: theirs is the same.)
            let _ = done.set((self.work)(i));
        }
    }
}

/// Those who wait for something to do.
struct Crew {
    /// What there is to do, and how many more are wanted for it.
    call: Mutex<(Option<Arc<dyn Help>>, usize)>,
    ring: Condvar,
}

fn crew() -> &'static Crew {
    static CREW: OnceLock<&'static Crew> = OnceLock::new();
    CREW.get_or_init(|| {
        let crew: &'static Crew = Box::leak(Box::new(Crew {
            call: Mutex::new((None, 0)),
            ring: Condvar::new(),
        }));
        for _ in 1..cores().min(MOST) {
            // (One that cannot be had is one fewer.)
            let _ = std::thread::Builder::new()
                .name("crew".into())
                .spawn(|| crew.wait());
        }
        crew
    })
}

impl Crew {
    fn call(&self, many: usize, job: Arc<dyn Help>) {
        *self.call.lock().unwrap_or_else(|e| e.into_inner()) = (Some(job), many);
        for _ in 0..many {
            self.ring.notify_one();
        }
    }

    fn wait(&self) {
        let mut call = self.call.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if call.1 > 0
                && let Some(job) = call.0.clone()
            {
                call.1 -= 1;
                if call.1 == 0 {
                    call.0 = None;
                }
                drop(call);
                job.help();
                drop(job);
                call = self.call.lock().unwrap_or_else(|e| e.into_inner());
            } else {
                call = self.ring.wait(call).unwrap_or_else(|e| e.into_inner());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_comes_out_the_same_and_in_order() {
        for hands in [0, 1, 2, 3, 8, 100] {
            for n in [0, 1, 2, 7, 500] {
                let all = share(hands, n, |i| i * i);
                assert_eq!(
                    all,
                    (0..n).map(|i| i * i).collect::<Vec<_>>(),
                    "{hands}, {n}"
                );
            }
        }
        // Several who ask at once, again and again.
        std::thread::scope(|s| {
            for k in 0..6usize {
                s.spawn(move || {
                    for _ in 0..300 {
                        assert_eq!(
                            share(4, 20, move |i| i + k),
                            (k..20 + k).collect::<Vec<_>>()
                        );
                    }
                });
            }
        });
    }

    #[test]
    fn nobody_is_waited_for() {
        // Whoever else takes a part is stuck in it: not the one who asks.
        let me = std::thread::current().id();
        let from = Instant::now();
        let all = share(4, 40, move |i| {
            if std::thread::current().id() != me {
                std::thread::sleep(Duration::from_secs(2));
            }
            i
        });
        assert_eq!(all, (0..40).collect::<Vec<_>>());
        assert!(
            from.elapsed() < Duration::from_secs(1),
            "{:?}",
            from.elapsed()
        );
    }
}
