'use client';
import { ClipboardEvent, KeyboardEvent, useRef } from 'react';
import { extractOtp } from '@/lib/mobile';

// Six single-digit boxes that behave like one field: typing moves forward, Backspace moves back, and pasting a whole code
// (or an SMS such as "Your code is 482 913") fills every box. autocomplete="one-time-code" lets phones offer the SMS code.

export function OtpInput({ value, onChange, onComplete, disabled, label = 'One-time code' }: {
  value: string; onChange: (v: string) => void; onComplete?: (v: string) => void; disabled?: boolean; label?: string;
}) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? '');

  function set(next: string) {
    const v = next.replace(/\D/g, '').slice(0, 6);
    onChange(v);
    if (v.length === 6) onComplete?.(v);
    refs.current[Math.min(v.length, 5)]?.focus();
  }
  function onInput(i: number, raw: string) {
    const d = raw.replace(/\D/g, '');
    if (!d) return;
    if (d.length > 1) { set(d); return; } // autofill can drop the whole code into one box
    set((value.slice(0, i) + d).slice(0, 6));
  }
  function onKeyDown(i: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace') {
      e.preventDefault();
      set(value.slice(0, Math.max(0, digits[i] ? i : i - 1)));
    } else if (e.key === 'ArrowLeft') refs.current[Math.max(0, i - 1)]?.focus();
    else if (e.key === 'ArrowRight') refs.current[Math.min(5, i + 1)]?.focus();
  }
  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const code = extractOtp(e.clipboardData.getData('text'));
    if (code) { e.preventDefault(); set(code); }
  }

  return (
    <div role="group" aria-label={label} className="flex justify-between gap-2">
      {digits.map((d, i) => (
        <input key={i} ref={(el) => { refs.current[i] = el; }} value={d} disabled={disabled}
          className="input h-12 w-11 px-0 text-center text-xl font-semibold sm:w-12" inputMode="numeric" pattern="\d"
          autoComplete={i === 0 ? 'one-time-code' : 'off'} maxLength={6} aria-label={`Digit ${i + 1} of 6`}
          onChange={(e) => onInput(i, e.target.value)} onKeyDown={(e) => onKeyDown(i, e)} onPaste={onPaste}
          onFocus={(e) => e.target.select()} />))}
    </div>
  );
}
