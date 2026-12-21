/**
 * Trailing debounce with a maximum wait. Each `schedule()` restarts the quiet period, but a run
 * is forced once `maxWaitMs` have passed since the first edit that has not been run yet, so a
 * steady typist still sees results. Free of `vscode` imports so it can be unit tested.
 */
export class MaxWaitDebouncer {
  readonly #run: (forced: boolean) => void;
  readonly #maxWaitMs: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #firstPendingAt: number | undefined;

  /** `run` gets `forced = true` when the max wait, not the quiet period, triggered it. */
  constructor(run: (forced: boolean) => void, maxWaitMs: number) {
    this.#run = run;
    this.#maxWaitMs = maxWaitMs;
  }

  /** Request a run after `quietMs` of silence, but no later than the max wait from the first pending request. */
  schedule(quietMs: number): void {
    const now = Date.now();
    this.#firstPendingAt ??= now;
    const untilMax = Math.max(0, this.#firstPendingAt + this.#maxWaitMs - now);
    const forced = untilMax < quietMs;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#firstPendingAt = undefined;
      this.#run(forced);
    }, forced ? untilMax : quietMs);
  }

  /** Drop any pending run. */
  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#firstPendingAt = undefined;
  }
}
