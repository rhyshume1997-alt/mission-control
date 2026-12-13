/**
 * The signals that mean "stop now, tidily". Windows delivers them as follows:
 *   SIGINT   Ctrl+C in the console.
 *   SIGBREAK Ctrl+Break.
 *   SIGHUP   the console window was closed (Windows ends the process shortly after, so the handler has seconds, not minutes).
 *   SIGTERM  a plain end request from a POSIX shell.
 * Each runs `stop` once: running jobs are stopped and reported as interrupted, so Mission Control can hand them to another
 * attempt straight away instead of waiting for the lease to run out. A second signal does nothing extra.
 */
export const shutdownSignals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const;

type SignalSource = { once: (signal: NodeJS.Signals, listener: () => void) => unknown };

export function installShutdownHandlers(stop: (signal: string) => void, source: SignalSource = process): void {
  let done = false;
  for (const signal of shutdownSignals) {
    source.once(signal as NodeJS.Signals, () => {
      if (done) return;
      done = true;
      stop(signal);
    });
  }
}
