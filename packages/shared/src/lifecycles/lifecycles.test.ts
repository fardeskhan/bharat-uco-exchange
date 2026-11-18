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
      deal: ['completed', 'rejected', 'expired', 'withdrawn', 'cancelled', 'voided'], // §11.13: never reopened
      deal_quality: ['rejected'],
    };
    for (const lc of ALL_LIFECYCLES) {
      for (const s of terminal[lc.entity] ?? []) {
        expect(lc.transitions.filter((t) => (t.from as readonly string[]).includes(s))).toEqual([]);
      }
    }
  });

  it('§11.13: only negotiating can expire, be rejected or withdrawn; after dispatch there is no cancellation (§9.1 rule 6)', () => {
    const lc = ALL_LIFECYCLES.find((l) => l.entity === 'deal')!;
    for (const s of ['accepted', 'dispatched', 'received', 'quantity_final']) {
      for (const e of ['expire', 'reject', 'withdraw']) expect(() => transition(lc as never, s as never, e as never)).toThrow(InvalidTransitionError);
    }
    for (const s of ['dispatched', 'received', 'quantity_final', 'completed']) {
      expect(() => transition(lc as never, s as never, 'cancel' as never)).toThrow(InvalidTransitionError);
    }
    expect(transition(lc as never, 'accepted' as never, 'cancel' as never).to).toBe('cancelled');
    // A determination is reached only from received (first) or quantity_final (superseding); completed is never reopened.
    expect(lc.transitions.filter((t) => t.to === 'quantity_final').flatMap((t) => t.from).sort()).toEqual(['quantity_final', 'received']);
  });

  it('§11.15 (M4 subset): accrual only from pending; a reversed obligation never accrues again', () => {
    const lc = ALL_LIFECYCLES.find((l) => l.entity === 'commission_obligation')!;
    expect(transition(lc as never, 'pending' as never, 'accrue' as never).to).toBe('accrued');
    expect(() => transition(lc as never, 'reversed' as never, 'accrue' as never)).toThrow(InvalidTransitionError);
    expect(() => transition(lc as never, 'accrued' as never, 'reverse_unaccrued' as never)).toThrow(InvalidTransitionError);
  });

  it('external_review_required never expires (P-07, ADM-02)', () => {
    const lc = ALL_LIFECYCLES.find((l) => l.entity === 'admin_action')!;
    expect(() => transition(lc as never, 'external_review_required' as never, 'expire' as never)).toThrow(InvalidTransitionError);
  });
});
