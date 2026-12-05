import { ApiError } from './api';
import { errorMessage } from './errors';

/**
 * Where a registration failure is shown. A mobile number that is already registered belongs next to the mobile field; every
 * other problem is a form-level message. An email that is already registered is never an error here: the API answers it
 * exactly like a new registration (F-01, SPEC-12), so the page moves on to "Check your email" either way.
 */
export interface RegisterError {
  field: 'mobile' | null;
  message: string;
}

export function registerError(e: unknown): RegisterError {
  if (e instanceof ApiError && e.status === 409 && e.code === 'MOBILE_ALREADY_EXISTS') {
    return { field: 'mobile', message: e.message };
  }
  return { field: null, message: errorMessage(e) };
}
