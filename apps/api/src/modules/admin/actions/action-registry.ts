import { Injectable } from '@nestjs/common';
import type { AdminAction } from '@ucoex/database';
import type { Tx } from '../../../platform/prisma.service';
import type { AppRequest } from '../../../platform/request';

/** Thrown by an action's execute() when its target changed since the maker proposed it (→ status stale, §11.19). */
export class StaleActionError extends Error {
  constructor(message = 'The target changed after this action was proposed. Re-propose it against the current state.') {
    super(message);
  }
}

export interface DirectorCheck {
  grossTotal: bigint;
  threshold: bigint;
}

export interface ExecutionContext {
  tx: Tx;
  action: AdminAction;
  checkerId: string;
  directorId: string | null;
  req?: AppRequest;
}

/**
 * One entry of the §5.4 maker-checker eligibility matrix, plus the effect it executes on approval.
 * makerRoles/checkerRoles are platform role codes; exclusions (§5.5) are applied by the EligibilityService.
 */
export interface ActionDefinition<P = unknown> {
  type: string;
  targetType: string;
  description: string;
  makerRoles: (payload: P) => string[];
  /**
   * Participant makers (IMPL-23): when present, this decides who may propose instead of makerRoles (e.g. §5.4 "Inventory
   * adjustment above P-08: aggregator owner requests"). Checkers are still platform roles and party-org members stay excluded.
   */
  makerCheck?: (payload: P, makerId: string, tx: Tx) => Promise<boolean>;
  checkerRoles: string[];
  parse: (payload: unknown) => P;
  targetId: (payload: P) => string | null;
  /** Orgs whose members (now or in the past 12 months) or declared conflicts exclude an approver. */
  partyOrgIds: (payload: P, tx: Tx) => Promise<string[]>;
  /** People who may never approve this action besides the maker (e.g. the grantee of a role). */
  excludedUserIds?: (payload: P) => string[];
  /**
   * IMPL-29: optional step run inside the proposal transaction, after the maker check and before validate(). It may create the
   * record the action targets (e.g. a pending_approval commission rule) and returns the final payload, so the record and its
   * action are created atomically — never a target without an action, or an action without its target.
   */
  prepare?: (payload: P, makerId: string, tx: Tx) => Promise<P>;
  /** Pre-flight checks at proposal time (e.g. the target exists, the transition is allowed now). */
  validate?: (payload: P, tx: Tx) => Promise<void>;
  /**
   * B9 Director rule (§5.4). Computed under the target lock at execution. If grossTotal > threshold a Director
   * approval is required in addition to the checker. Both values are stored immutably (IMPL-01).
   */
  directorCheck?: (ctx: ExecutionContext, payload: P) => Promise<DirectorCheck>;
  /** The effect. Runs inside the approval transaction; throw StaleActionError if the target moved. */
  execute: (ctx: ExecutionContext, payload: P) => Promise<unknown>;
  /** Optional side effect when the checker rejects (e.g. an application returns to under_review, §11.3). Same transaction. */
  onReject?: (ctx: ExecutionContext, payload: P) => Promise<void>;
}

@Injectable()
export class ActionRegistry {
  private readonly defs = new Map<string, ActionDefinition<unknown>>();

  register<P>(def: ActionDefinition<P>): void {
    if (this.defs.has(def.type)) throw new Error(`duplicate admin action type ${def.type}`);
    this.defs.set(def.type, def as ActionDefinition<unknown>);
  }

  get(type: string): ActionDefinition<unknown> {
    const d = this.defs.get(type);
    if (!d) throw new Error(`unknown admin action type ${type}`);
    return d;
  }

  types(): string[] {
    return [...this.defs.keys()];
  }
}
