// Drawing a page again and again without shutting the rest of it out.

/// How long (ms) the rest of the page may go without a turn.
const PATIENCE = 50;

const browser = {
  raf: (f) => requestAnimationFrame(f),
  // (Not 0: Chrome lets such a timer pass those that were due before it.)
  later: (f) => setTimeout(f, 1),
  clock: () => performance.now(),
};

/// Calls draw(now) for every frame from now on. A browser puts drawing and
/// keys first: on a page that takes all its time to draw, what the server
/// sends and every timer (the clock of a practice match) wait for as long as
/// keys are being pressed. The world stood still for seconds that way, and
/// eight presses of `f` fired once. So a timer is set with each frame, and
/// where frames are slow the next one is only asked for once it has come (and
/// with it everything that was waiting longer).
export function frames(draw, { raf, later, clock } = browser) {
  let began = clock(); // the last frame
  let turn = began; // when the rest of the page last had one
  let due = false; // a timer is set
  let asked = false; // the next frame waits for it
  const rest = () => {
    due = false;
    turn = clock();
    if (asked) {
      asked = false;
      raf(frame);
    }
  };
  const frame = (now) => {
    // From one frame to the next: most of a slow one is not in draw(), but
    // in what the browser does with the picture after it.
    const start = clock();
    const slow = start - began > PATIENCE;
    began = start;
    try {
      draw(now);
    } finally {
      if (!due) {
        due = true;
        // (Twice: what became due while the first one waited comes before
        // the second.)
        later(() => later(rest));
      }
      if (slow || clock() - turn > PATIENCE) asked = true;
      else raf(frame);
    }
  };
  raf(frame);
}
