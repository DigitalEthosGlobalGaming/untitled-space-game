/**
 * A steady beat for a tab that draws no frames (hidden, minimised or covered), so a co-op game
 * keeps running there. The timer lives in a tiny worker because browsers slow down a hidden
 * page's own timers, some to one a minute; the game itself stays on the main thread. Without
 * workers it falls back to the page's timer, whose usual one beat a second is still enough.
 */
export type StartBeat = (ms: number, beat: () => void) => () => void;

export const startHeartbeat: StartBeat = (ms, beat) => {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms})`], { type: 'text/javascript' }));
    const worker = new Worker(url);
    let timer: ReturnType<typeof setInterval> | null = null;
    worker.addEventListener('message', beat);
    // Refused after all (a content policy): use the page's timer.
    worker.addEventListener('error', () => (timer ??= setInterval(beat, ms)));
    return () => {
      worker.terminate();
      URL.revokeObjectURL(url);
      if (timer !== null) clearInterval(timer);
    };
  } catch {
    const timer = setInterval(beat, ms);
    return () => clearInterval(timer);
  }
};
