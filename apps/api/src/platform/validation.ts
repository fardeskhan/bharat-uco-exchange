import { z } from 'zod';
import { Errors } from './errors';

// DTO whitelisting (v3.2 §13.1): unknown fields return 400 UNKNOWN_FIELD; other problems 400 VALIDATION_ERROR.
export function parseBody<T extends z.ZodTypeAny>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const unknown = result.error.issues
    .filter((i) => i.code === 'unrecognized_keys')
    .flatMap((i) => (i as unknown as { keys: string[] }).keys);
  if (unknown.length > 0) throw Errors.unknownField(unknown);
  throw Errors.validation(result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
}

export const zPassword = z.string().min(10, 'Password must be at least 10 characters').max(200);
export const zEmail = z.string().trim().toLowerCase().email().max(254);
export const zMobile = z.string().regex(/^\+91[6-9]\d{9}$/, 'Mobile must be an Indian number in +91 format');
export const zPan = z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Invalid PAN format');
export const zGstin = z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]Z[0-9A-Z]$/, 'Invalid GSTIN format');
export const zPincode = z.string().regex(/^[1-9][0-9]{5}$/, 'Invalid pincode');
export const zUuid = z.string().uuid();
