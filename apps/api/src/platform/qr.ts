import qrcode from 'qrcode-generator';

/**
 * QR code modules for a short ASCII text (a verification URL). Error correction level M, automatic version, byte mode; the
 * encoder (qrcode-generator, pinned, no dependencies) is deterministic, so a certificate renders to the same bytes every time.
 */
export function qrModules(text: string): boolean[][] {
  if (!/^[\x20-\x7e]{1,500}$/.test(text)) throw new Error('qrModules: printable ASCII up to 500 characters');
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}
