import { describe, expect, it } from 'vitest';
import { extractOtp, formatCountdown, formatIndianMobile, normalizeIndianMobile } from '../src/lib/mobile';

describe('mobile number and OTP helpers', () => {
  it('normalizes the usual ways of typing an Indian mobile number', () => {
    for (const v of ['9876543210', '98765 43210', '+91 98765-43210', '+919876543210', '919876543210', '09876543210']) {
      expect(normalizeIndianMobile(v)).toBe('+919876543210');
    }
  });

  it('refuses numbers the API would refuse', () => {
    for (const v of ['', '12345', '5876543210', '+447700900123', '98765432101', 'abcdefghij']) expect(normalizeIndianMobile(v)).toBeNull();
  });

  it('formats for display', () => {
    expect(formatIndianMobile('+919876543210')).toBe('+91 98765 43210');
  });

  it('extracts a 6-digit code from pasted text, and nothing else', () => {
    expect(extractOtp('482913')).toBe('482913');
    expect(extractOtp('Your code is 482 913.')).toBe('482913');
    expect(extractOtp('12345')).toBeNull();
    expect(extractOtp('1234567')).toBeNull();
  });

  it('formats countdowns', () => {
    expect(formatCountdown(65)).toBe('1:05');
    expect(formatCountdown(-3)).toBe('0:00');
  });
});
