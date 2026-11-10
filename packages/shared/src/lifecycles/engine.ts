// Lifecycle engine (v3.2 §11 implementation rule): every lifecycle is defined once, as data.
// The API applies transitions only through transition(); status columns carry DB CHECKs with the same names.

export interface Transition<S extends string, E extends string> {
  event: E;
  from: readonly S[];
  to: S;
  /** Who may trigger it, as documented in §11 (enforced by the calling service + policy guard). */
  actor: string;
  /** Audit event name: <entity>.<event> */
  audit: string;
}

export interface Lifecycle<S extends string, E extends string> {
  entity: string;
  /** DB table and column whose CHECK constraint must list exactly `states`. */
  table: string;
  column: string;
  states: readonly S[];
  transitions: readonly Transition<S, E>[];
}

export class InvalidTransitionError extends Error {
  readonly code = 'INVALID_STATE_TRANSITION';
  constructor(readonly entity: string, readonly from: string, readonly event: string) {
    super(`${entity}: event "${event}" is not allowed in state "${from}"`);
  }
}

export function defineLifecycle<S extends string, E extends string>(lc: Lifecycle<S, E>): Lifecycle<S, E> {
  const states = new Set<string>(lc.states);
  for (const t of lc.transitions) {
    if (!states.has(t.to)) throw new Error(`${lc.entity}: transition ${t.event} targets unknown state ${t.to}`);
    for (const f of t.from) if (!states.has(f)) throw new Error(`${lc.entity}: transition ${t.event} from unknown state ${f}`);
  }
  // An (event, from) pair must resolve to exactly one target.
  const seen = new Set<string>();
  for (const t of lc.transitions) {
    for (const f of t.from) {
      const k = `${t.event}|${f}`;
      if (seen.has(k)) throw new Error(`${lc.entity}: ambiguous transition ${k}`);
      seen.add(k);
    }
  }
  return lc;
}

export function findTransition<S extends string, E extends string>(lc: Lifecycle<S, E>, from: S, event: E): Transition<S, E> | undefined {
  return lc.transitions.find((t) => t.event === event && t.from.includes(from));
}

/** Returns the target state, or throws InvalidTransitionError (→ 409 INVALID_STATE_TRANSITION). */
export function transition<S extends string, E extends string>(lc: Lifecycle<S, E>, from: S, event: E): { to: S; audit: string } {
  const t = findTransition(lc, from, event);
  if (!t) throw new InvalidTransitionError(lc.entity, from, event);
  return { to: t.to, audit: t.audit };
}

export function events<S extends string, E extends string>(lc: Lifecycle<S, E>): E[] {
  return [...new Set(lc.transitions.map((t) => t.event))];
}
