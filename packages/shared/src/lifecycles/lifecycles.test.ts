import { describe, expect, it } from 'vitest';
import { ALL_LIFECYCLES } from './definitions';
import { events, findTransition, InvalidTransitionError, transition } from './engine';

// L-01 (generated): for every lifecycle, every (state, event) pair either resolves to the documented
// target or is rejected with INVALID_STATE_TRANSITION.
describe('L-01 generated lifecycle transition tests (v3.2 §11)', () => {
  for (const lc of ALL_LIFECYCLES) {
    describe(lc.entity, () => {
      for (const state of lc.states) {
        for (const event of events(lc)) {
          const expected = findTransition(lc as never, state as never, event as never);
          it(`${state} --${event}--> ${expected ? (expected as { to: string }).to : 'REJECTED'}`, () => {
            if (expected) {
              expect(transition(lc as never, state as never, event as never).to).toBe((expected as { to: string }).to);
            } else {
              expect(() => transition(lc as never, state as never, event as never)).toThrow(InvalidTransitionError);
            }
          });
        }
      }
    });
  }

  it('terminal states have no outgoing transitions', () => {
    const terminal: Record<string, string[]> = {
      admin_action: ['approved', 'rejected', 'expired', 'stale'],
      user: ['closed'],
      capability: ['revoked'],
      org_status: ['closed'],
    };
    for (const lc of ALL_LIFECYCLES) {
      for (const s of terminal[lc.entity] ?? []) {
        expect(lc.transitions.filter((t) => (t.from as readonly string[]).includes(s))).toEqual([]);
      }
    }
  });

  it('external_review_required never expires (P-07, ADM-02)', () => {
    const lc = ALL_LIFECYCLES.find((l) => l.entity === 'admin_action')!;
    expect(() => transition(lc as never, 'external_review_required' as never, 'expire' as never)).toThrow(InvalidTransitionError);
  });
});
