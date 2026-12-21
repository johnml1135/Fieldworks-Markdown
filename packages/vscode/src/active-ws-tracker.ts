import type { ActiveSpanInfo } from '@fwmd/editor';

export function sameActiveWs(a: ActiveSpanInfo | null, b: ActiveSpanInfo | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.lang === b.lang &&
    a.via === b.via &&
    a.dir === b.dir &&
    a.name === b.name &&
    a.font === b.font &&
    a.keyboard === b.keyboard
  );
}

export interface ActiveWsState {
  /** URI string of the live document holding the caret, or undefined when none is active. */
  readonly uri: string | undefined;
  readonly writingSystem: ActiveSpanInfo | null;
}

export interface ActiveWsUpdate {
  readonly state: ActiveWsState;
  /** True when the resolved writing system differs from the previous one. */
  readonly writingSystemChanged: boolean;
}

/** Remembers the last reported caret writing system and reports only real changes. */
export class ActiveWsTracker {
  #state: ActiveWsState = { uri: undefined, writingSystem: null };

  get current(): ActiveWsState {
    return this.#state;
  }

  /** Returns the new state when the document or writing system changed, else null. */
  update(uri: string | undefined, writingSystem: ActiveSpanInfo | null): ActiveWsUpdate | null {
    const wsChanged = !sameActiveWs(this.#state.writingSystem, writingSystem);
    if (!wsChanged && this.#state.uri === uri) return null;
    this.#state = { uri, writingSystem };
    return { state: this.#state, writingSystemChanged: wsChanged };
  }
}
