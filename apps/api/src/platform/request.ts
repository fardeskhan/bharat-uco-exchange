import type { Request } from 'express';

export interface AuthContext {
  userId: string;
  sessionId: string;
  userStatus: string;
  emailVerified: boolean;
  mfaVerified: boolean;
}

export interface OrgContext {
  orgId: string;
  orgType: string;
  roleCode: string;
  permissions: Set<string>;
  verificationStatus: string;
  orgStatus: string;
}

export interface StaffContext {
  roles: string[];
  permissions: Set<string>;
}

export type AppRequest = Request & {
  requestId: string;
  auth?: AuthContext;
  org?: OrgContext;
  staff?: StaffContext;
};

export function clientIp(req: Request): string {
  // In tests only, allow simulating distinct clients (rate-limit isolation). Never honoured elsewhere.
  if (process.env.APP_ENV === 'test') {
    const h = req.headers['x-test-client-ip'];
    if (typeof h === 'string' && h) return h;
  }
  return req.ip ?? req.socket.remoteAddress ?? 'unknown';
}
