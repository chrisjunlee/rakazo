type Tick = (now: number) => void;

const ticks = new Set<Tick>();
let frame = 0;

function run(now: number) {
  for (const tick of ticks) tick(now);
  frame = ticks.size > 0 ? requestAnimationFrame(run) : 0;
}

/** One animation frame loop shared by every backdrop on the page; it runs only while one listens. */
export function onBackdropTick(tick: Tick): () => void {
  ticks.add(tick);
  if (!frame) frame = requestAnimationFrame(run);
  return () => {
    ticks.delete(tick);
    if (ticks.size === 0 && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}
