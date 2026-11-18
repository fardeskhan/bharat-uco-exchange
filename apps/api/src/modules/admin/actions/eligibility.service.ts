import { Injectable } from '@nestjs/common';
import { AppError, Errors } from '../../../platform/errors';
import { PrismaService, Tx } from '../../../platform/prisma.service';

type Db = Tx | PrismaService;
const TWELVE_MONTHS_MS = 365 * 24 * 3600 * 1000;

/**
 * Who may approve what (v3.2 §5.4) and who is excluded (§5.5):
 *  - current or past-12-month membership of a party org
 *  - any active staff_conflicts row for a party org
 *  - the maker, and anyone the action names as excluded (e.g. the grantee of a role)
 * The system never relaxes these rules (§5.7).
 */
@Injectable()
export class EligibilityService {
  constructor(private readonly prisma: PrismaService) {}

  async activeRoleCodes(userId: string, db: Db = this.prisma, at: Date = new Date()): Promise<string[]> {
    const grants = await db.platformStaffRole.findMany({
      where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
    });
    if (grants.length === 0) return [];
    const roles = await db.role.findMany({ where: { id: { in: grants.map((g) => g.roleId) } } });
    return roles.map((r) => r.code);
  }

  async usersWithAnyRole(roleCodes: string[], db: Db = this.prisma, at: Date = new Date()): Promise<string[]> {
    if (roleCodes.length === 0) return [];
    const roles = await db.role.findMany({ where: { code: { in: roleCodes } } });
    const grants = await db.platformStaffRole.findMany({
      where: { roleId: { in: roles.map((r) => r.id) }, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: at } }] },
    });
    // Only staff whose account is active can approve.
    const users = await db.user.findMany({ where: { id: { in: [...new Set(grants.map((g) => g.userId))] }, status: 'active' } });
    return users.map((u) => u.id);
  }

  /** Returns the subset of candidates who are conflicted with any of the party orgs. */
  async conflicted(candidateIds: string[], partyOrgIds: string[], db: Db = this.prisma, at: Date = new Date()): Promise<Set<string>> {
    const out = new Set<string>();
    if (candidateIds.length === 0 || partyOrgIds.length === 0) return out;
    const since = new Date(at.getTime() - TWELVE_MONTHS_MS);
    const members = await db.organizationMember.findMany({
      where: { userId: { in: candidateIds }, orgId: { in: partyOrgIds }, status: { in: ['active', 'removed'] },
        OR: [{ removedAt: null }, { removedAt: { gt: since } }] },
    });
    for (const m of members) if (m.userId) out.add(m.userId);
    const conflicts = await db.staffConflict.findMany({
      where: { userId: { in: candidateIds }, orgId: { in: partyOrgIds }, OR: [{ endedAt: null }, { endedAt: { gt: at } }] },
    });
    for (const c of conflicts) out.add(c.userId);
    return out;
  }

  /** Snapshot of eligible checkers at proposal time (stored on the action; refreshed by the hourly job). */
  async eligibleCheckers(checkerRoles: string[], partyOrgIds: string[], excluded: string[], db: Db = this.prisma): Promise<string[]> {
    const candidates = (await this.usersWithAnyRole(checkerRoles, db)).filter((id) => !excluded.includes(id));
    const bad = await this.conflicted(candidates, partyOrgIds, db);
    return candidates.filter((id) => !bad.has(id));
  }

  /** Live check at decision time. Throws 403 with a precise code; never relaxes a rule. */
  async assertMayDecide(userId: string, allowedRoles: string[], partyOrgIds: string[], excluded: string[], db: Db = this.prisma): Promise<void> {
    if (excluded.includes(userId)) {
      throw new AppError(403, 'NOT_ELIGIBLE', 'You cannot decide this action (you proposed it or are named in it).');
    }
    const roles = await this.activeRoleCodes(userId, db);
    if (!roles.some((r) => allowedRoles.includes(r))) {
      throw Errors.forbidden('Your role is not eligible to decide this action.');
    }
    const conflicted = await this.conflicted([userId], partyOrgIds, db);
    if (conflicted.has(userId)) {
      throw new AppError(403, 'CONFLICT_OF_INTEREST', 'You have a conflict of interest with a party to this action.');
    }
  }
}
