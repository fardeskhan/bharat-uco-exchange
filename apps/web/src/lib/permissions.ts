// SPEC-50: the UI shows an action only when the caller's membership holds the permission for it. The list comes from
// GET /me (my_permissions per membership, the live role grants). This is visibility only: the API checks every request
// on its own, so hiding a control never grants or removes access.

export type Permission =
  | 'org:manage'
  | 'collection:request' | 'collection:confirm' | 'collection:manage' | 'collection:execute'
  | 'inventory:manage' | 'offer:manage'
  | 'deal:propose' | 'deal:accept'
  | 'settlement:report' | 'commission:read';

export interface HasPermissions { my_permissions?: readonly string[] | null }

export function can(m: HasPermissions | null | undefined, p: Permission): boolean {
  return Boolean(m?.my_permissions?.includes(p));
}

export function canAny(m: HasPermissions | null | undefined, ps: readonly Permission[]): boolean {
  return ps.some((p) => can(m, p));
}
