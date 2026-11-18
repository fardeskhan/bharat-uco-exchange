import { Injectable, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { AppError } from '../../platform/errors';
import { ActionRegistry, StaleActionError } from '../admin/actions/action-registry';
import { ADJUSTMENT_ACTION, InventoryService } from './inventory.service';

const Payload = z.object({
  org_id: z.string().uuid(),
  lot_id: z.string().uuid(),
  direction: z.enum(['loss', 'gain']),
  qty_kg: z.string().regex(/^\d{1,11}(\.\d{1,3})?$/),
  reason_code: z.string().regex(/^[a-z_]{3,40}$/),
  reason: z.string().min(5).max(1000),
  evidence_refs: z.array(z.string().uuid()).min(1).max(10),
}).strict();
type P = z.infer<typeof Payload>;

/**
 * §5.4 "[v3] Inventory adjustment above P-08": maker = aggregator owner (request), checker = Compliance or Super Admin,
 * exclusions = members of the aggregator org and declared conflicts (party-org rule). IMPL-23.
 */
@Injectable()
export class InventoryActions implements OnModuleInit {
  constructor(private readonly registry: ActionRegistry, private readonly inventory: InventoryService) {}

  onModuleInit(): void {
    this.registry.register<P>({
      type: ADJUSTMENT_ACTION,
      targetType: 'inventory_lot',
      description: 'Inventory adjustment above the P-08 threshold (aggregator request)',
      makerRoles: () => [],
      makerCheck: async (p, makerId, tx) => this.inventory.isOrgOwner(tx, p.org_id, makerId),
      checkerRoles: ['compliance', 'super_admin'],
      parse: (p) => Payload.parse(p),
      targetId: (p) => p.lot_id,
      partyOrgIds: async (p) => [p.org_id],
      validate: async (p, tx) => {
        const l = await tx.inventoryLot.findUnique({ where: { id: p.lot_id } });
        if (!l || l.orgId !== p.org_id) throw new AppError(404, 'NOT_FOUND', 'Not found.');
        if (l.status === 'closed') throw new AppError(409, 'LOT_CLOSED', 'The lot is closed.');
      },
      execute: async (ctx, p) => {
        try {
          return await this.inventory.executeApprovedAdjustment(ctx.tx, p, ctx.action.makerId, ctx.action.id, ctx.req);
        } catch (e) {
          // The lot moved since the request (stock sold or reserved, lot closed): the approval can't apply as proposed.
          if (e instanceof AppError && ['INSUFFICIENT_QUANTITY', 'LOT_CLOSED'].includes(e.code)) throw new StaleActionError(e.message);
          throw e;
        }
      },
    });
  }
}
