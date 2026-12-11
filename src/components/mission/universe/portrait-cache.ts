/**
 * Loads each character portrait once and hands it to whoever asked, if they are still wanted. No WebGL and no browser code
 * here (the loader is passed in), so the timing rules are tested with a mock loader that completes when the test says so:
 *  - concurrent requests for one url share a single load;
 *  - a texture that finishes after dispose() is itself disposed and given to nobody;
 *  - a texture is applied only while the asker is still the same registered instance (`stillWanted`).
 */
export type Disposable = { dispose(): void };
export type LoadFn<T> = (url: string, ok: (t: T) => void, fail: () => void) => void;

export class PortraitCache<T extends Disposable> {
  private done = new Map<string, T>();
  private pending = new Map<string, { apply: (t: T) => void; stillWanted: () => boolean }[]>();
  private disposed = false;

  private load: LoadFn<T>;
  private prepare: (t: T) => void;

  constructor(load: LoadFn<T>, prepare: (t: T) => void = () => {}) {
    this.load = load;
    this.prepare = prepare;
  }

  request(url: string, stillWanted: () => boolean, apply: (t: T) => void) {
    if (this.disposed) return;
    const hit = this.done.get(url);
    if (hit) { if (stillWanted()) apply(hit); return; }
    const waiting = this.pending.get(url);
    if (waiting) { waiting.push({ apply, stillWanted }); return; }
    this.pending.set(url, [{ apply, stillWanted }]);
    this.load(url, (t) => {
      const askers = this.pending.get(url) ?? [];
      this.pending.delete(url);
      if (this.disposed) { t.dispose(); return; }
      this.prepare(t);
      this.done.set(url, t);
      for (const a of askers) if (!this.disposed && a.stillWanted()) a.apply(t);
    }, () => { this.pending.delete(url); /* a missing portrait leaves the world without a figure */ });
  }

  get loaded() { return this.done.size; }
  get inFlight() { return this.pending.size; }

  dispose() {
    this.disposed = true;
    this.done.forEach((t) => t.dispose());
    this.done.clear();
    this.pending.clear();
  }
}
