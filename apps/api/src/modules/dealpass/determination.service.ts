import { Injectable } from '@nestjs/common';
import { DEAL_LIFECYCLE, gramsToKg, InvalidTransitionError, kgToGrams, transition } from '@ucoex/shared';
import { z } from 'zod';
import { AuditService } from '../../platform/audit.service';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService, Tx } from '../../platform/prisma.service';
import type { AppRequest } from '../../platform/request';
import { CommissionService, RepostResult } from '../commission/commission.service';

type DealStatus = (typeof DEAL_LIFECYCLE.states)[number];

/** Methods M4 produces from party or system actions. Dispute-resolution methods are posted only by postResolution() (M6). */
export const M4_METHODS = ['tolerance_rule', 'mutual_agreement', 'undisputed_minimum', 'price_adjustment'] as const;
const M6_METHODS = ['dispute_resolution', 'appeal_outcome', 'return'];

const kg = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/);
export const DeterminationPayload = z.object({
  method: z.string(),
  final_qty_kg: kg,
  dispatched_qty_kg: kg.nullable().default(null),
  received_qty_kg: kg.nullable().default(null),
  basis_version_id: z.string().uuid().nullable().default(null),
  quality_outcome: z.enum(['pending', 'accepted', 'disputed', 'adjusted', 'rejected']).nullable().default(null),
  evidence_refs: z.array(z.string().uuid()).max(20).default([]),
  rationale: z.string().max(2000).nullable().default(null),
  dispute_id: z.string().uuid().nullable().default(null),
}).strict();
export type DeterminationInput = z.input<typeof DeterminationPayload>;

export interface PostedDetermination {
  determination_id: string;
  supersedes_id: string | null;
  method: string;
  final_qty_kg: string;
  price_paise_per_kg: string;
  is_provisional: boolean;
  deal_status: DealStatus;
  commission: RepostResult[];
}

/** Normalise a kg string to NUMERIC(14,3) text. */
const kg3 = (v: string): string => gramsToKg(kgToGrams(v));

/**
 * post_determination (v3.2 §9.4; AD-3). One transaction:
 *   1. lock the deal (FOR UPDATE) — serialises every determination writer for the deal;
 *   2. expected_current_id must equal current_determination_id, or 409 STALE_DETERMINATION;
 *   3. appeal guard (APPEAL_PENDING);
 *   4. insert the determination with supersedes_id = expected_current_id (D1 and D4 are database constraints);
 *   5. lock both obligations (buyer first) and re-post: reversal of the previous accrual, accrual of the new target;
 *   6. move the pointer, the cached final quantity and the status (§11.13 via the lifecycle), and audit.
 * Any failure rolls back all of it: there is never a determination without its ledger entries, or the reverse.
 */
@Injectable()
export class DeterminationService {
  constructor(private readonly prisma: PrismaService, private readonly commission: CommissionService, private readonly audit: AuditService) {}

  async post(dealId: string, expectedCurrentId: string | null, input: DeterminationInput, actorUserId: string | null, req?: AppRequest)
    : Promise<PostedDetermination> {
    return this.prisma.$transaction((tx) => this.postInTx(tx, dealId, expectedCurrentId, input, actorUserId, req));
  }

  /** For callers that already hold a transaction (receipt, quantity confirm, amendment acceptance — Increment 2). */
  async postInTx(tx: Tx, dealId: string, expectedCurrentId: string | null, input: DeterminationInput, actorUserId: string | null,
    req?: AppRequest, opts: { withdrawsAppeal?: boolean } = {}): Promise<PostedDetermination> {
    const parsed = DeterminationPayload.safeParse(input);
    if (!parsed.success) throw Errors.validation(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    const p = parsed.data;
    if (M6_METHODS.includes(p.method)) {
      throw Errors.business('METHOD_NOT_AVAILABLE', `Determinations of method ${p.method} are made by an approved dispute resolution.`);
    }
    if (!(M4_METHODS as readonly string[]).includes(p.method)) throw Errors.validation([{ path: 'method', message: 'Unknown method' }]);
    // §9.4 step 3: a mutual agreement is the one party source allowed during an appeal, and only when the caller withdraws the
    // appeal in the same transaction (§11.18 appealed → closed, appeal decision `withdrawn`).
    const withdrawsAppeal = opts.withdrawsAppeal === true && p.method === 'mutual_agreement';
    return this.core(tx, dealId, expectedCurrentId, p, actorUserId, req, { withdrawsAppeal });
  }

  /**
   * M6: a determination executed by an approved dispute resolution or appeal decision (§9.4 sources 4–5, §11.18). Only called
   * inside the admin action's approval transaction, with that action's id (the database requires it for these methods and allows
   * one determination per action). `return` with final quantity 0 voids a quantity_final deal (§11.13 void_by_return).
   */
  async postResolution(tx: Tx, dealId: string, expectedCurrentId: string | null,
    input: DeterminationInput & { method: 'dispute_resolution' | 'appeal_outcome' | 'return' }, adminActionId: string, actorUserId: string,
    req?: AppRequest): Promise<PostedDetermination> {
    const parsed = DeterminationPayload.safeParse(input);
    if (!parsed.success) throw Errors.validation(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    if (!M6_METHODS.includes(parsed.data.method) || !parsed.data.dispute_id) throw Errors.validation([{ path: 'method', message: 'Resolution methods only, with the dispute' }]);
    return this.core(tx, dealId, expectedCurrentId, parsed.data, actorUserId, req, { adminActionId, appealDecision: parsed.data.method === 'appeal_outcome' });
  }

  private async core(tx: Tx, dealId: string, expectedCurrentId: string | null, p: z.output<typeof DeterminationPayload>, actorUserId: string | null,
    req: AppRequest | undefined, o: { adminActionId?: string; appealDecision?: boolean; withdrawsAppeal?: boolean }): Promise<PostedDetermination> {

    // 1. Lock the deal.
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM deal_passes WHERE id = ${dealId}::uuid FOR UPDATE`;
    if (rows.length === 0) throw Errors.notFound();
    const deal = await tx.dealPass.findUniqueOrThrow({ where: { id: dealId } });

    // 2. Stale check.
    if (deal.currentDeterminationId !== expectedCurrentId) {
      throw new AppError(409, 'STALE_DETERMINATION', 'Another determination was posted for this deal. Reload and try again.');
    }

    // 3. Appeal guard (§9.4 step 3). While an appeal is pending, only the appeal decision and a mutual agreement that withdraws the
    // appeal in this same transaction (§11.18) may post; every other source is refused.
    if (!o.appealDecision && !o.withdrawsAppeal && await tx.dispute.count({ where: { subjectType: 'deal', subjectId: dealId, status: 'appealed' } })) {
      throw Errors.business('APPEAL_PENDING', 'An appeal is pending on this deal.');
    }

    // Status move (§11.13): received → quantity_final, quantity_final → quantity_final (superseding), or a return to zero →
    // voided (void_by_return).
    const voiding = p.method === 'return';
    if (voiding && kg3(p.final_qty_kg) !== '0.000') throw Errors.validation([{ path: 'final_qty_kg', message: 'A return determination is 0 kg' }]);
    const event = voiding ? 'void_by_return' : deal.status === 'quantity_final' ? 'supersede_determination' : 'determine';
    let to: DealStatus;
    let auditName: string;
    try {
      ({ to, audit: auditName } = transition(DEAL_LIFECYCLE, deal.status as DealStatus, event));
    } catch (e) {
      if (e instanceof InvalidTransitionError) throw new AppError(409, 'INVALID_STATE_TRANSITION', `No determination can be posted in ${deal.status}.`);
      throw e;
    }
    if (!deal.acceptedVersionId) throw new AppError(409, 'INVALID_STATE_TRANSITION', 'The deal has no accepted terms.');

    // Basis version and price (§9.4): the accepted version in force; a price adjustment names its amendment version.
    let basisId = deal.acceptedVersionId;
    if (p.method === 'price_adjustment') {
      if (deal.status !== 'quantity_final' || !deal.finalQtyKg) {
        throw new AppError(409, 'INVALID_STATE_TRANSITION', 'A price adjustment applies after quantity_final (§9.6).');
      }
      if (!p.basis_version_id) throw Errors.validation([{ path: 'basis_version_id', message: 'Required for a price adjustment' }]);
      if (kg3(p.final_qty_kg) !== deal.finalQtyKg.toFixed(3)) {
        throw Errors.business('QUANTITY_CHANGE_NOT_ALLOWED', 'A price adjustment keeps the determined quantity (§9.6).');
      }
      basisId = p.basis_version_id;
    } else if (p.basis_version_id && p.basis_version_id !== deal.acceptedVersionId) {
      throw Errors.business('BASIS_VERSION_INVALID', 'The basis is the accepted version in force.');
    }
    const basis = await tx.dealVersion.findUnique({ where: { id: basisId } });
    if (!basis || basis.dealId !== dealId) throw Errors.business('BASIS_VERSION_INVALID', 'The basis version does not belong to this deal.');
    if (p.method === 'price_adjustment' && !['amendment', 'admin_adjustment'].includes(basis.kind)) {
      throw Errors.business('BASIS_VERSION_INVALID', 'A price adjustment is based on an amendment version.');
    }

    // 4. Insert the determination (D1: supersedes the expected tip; the database refuses a second root or a fork).
    const finalQty = kg3(p.final_qty_kg);
    const created = await tx.dealQuantityDetermination.create({ data: {
      dealId, method: p.method, finalQtyKg: finalQty, dispatchedQtyKg: p.dispatched_qty_kg ? kg3(p.dispatched_qty_kg) : null,
      receivedQtyKg: p.received_qty_kg ? kg3(p.received_qty_kg) : null, basisVersionId: basis.id, pricePaisePerKg: basis.pricePaisePerKg,
      qualityOutcome: p.quality_outcome, isProvisional: p.method === 'undisputed_minimum', evidenceRefs: p.evidence_refs,
      rationale: p.rationale, disputeId: p.dispute_id, supersedesId: expectedCurrentId, createdBy: actorUserId, adminActionId: o.adminActionId ?? null } });

    // 5. Commission re-post on both sides, same transaction.
    const commission = await this.commission.repost(tx, dealId, { id: created.id, finalQtyKg: finalQty, pricePaisePerKg: basis.pricePaisePerKg }, req);

    // 6. Pointer, cache, status, audit.
    await tx.dealPass.update({ where: { id: dealId }, data: { currentDeterminationId: created.id, finalQtyKg: finalQty, status: to,
      ...(deal.quantityFinalAt ? {} : { quantityFinalAt: new Date() }) } });
    await this.audit.write(tx, { action: 'deal.determination_posted', resourceType: 'deal_quantity_determination', resourceId: created.id,
      after: { deal_id: dealId, method: p.method, final_qty_kg: finalQty, price_paise_per_kg: basis.pricePaisePerKg.toString(),
        basis_version_id: basis.id, supersedes_id: expectedCurrentId, is_provisional: created.isProvisional }, actorUserId }, req);
    await this.audit.write(tx, { action: auditName, resourceType: 'deal', resourceId: dealId,
      before: { status: deal.status, current_determination_id: deal.currentDeterminationId, final_qty_kg: deal.finalQtyKg?.toFixed(3) ?? null },
      after: { status: to, current_determination_id: created.id, final_qty_kg: finalQty }, actorUserId }, req);

    return { determination_id: created.id, supersedes_id: expectedCurrentId, method: p.method, final_qty_kg: finalQty,
      price_paise_per_kg: basis.pricePaisePerKg.toString(), is_provisional: created.isProvisional, deal_status: to, commission };
  }
}
