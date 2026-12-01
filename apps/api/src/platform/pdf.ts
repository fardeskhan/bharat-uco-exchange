// Minimal PDF writer for platform-generated documents (receipt acknowledgements, commission statements): text lines on A4 pages
// in the standard Helvetica font, no external dependency. The standard fonts are WinAnsi only, so text is reduced to printable
// ASCII (the rupee sign is written "Rs."). Not used for tax invoices: those are issued by COSMY Group's accounting system (B26).

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 50;
const LINE_H = 15;
const LINES_PER_PAGE = Math.floor((PAGE_H - 2 * MARGIN) / LINE_H);

export interface PdfLine { text: string; bold?: boolean; size?: number }

function ascii(s: string): string {
  return s.replace(/₹/g, 'Rs.').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/•/g, '*').replace(/[^\x20-\x7e]/g, '?');
}
function esc(s: string): string {
  return ascii(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/** A square matrix of dark modules drawn on the first page (vector squares, so it is exact and deterministic). */
export interface PdfQr { modules: boolean[][]; x: number; top: number; size: number }

function qrOps(q: PdfQr): string {
  const n = q.modules.length;
  const m = q.size / n;
  const f = (v: number) => (Math.round(v * 1000) / 1000).toString();
  const ops = ['q', '0 0 0 rg'];
  q.modules.forEach((row, r) => row.forEach((dark, c) => {
    if (dark) ops.push(`${f(q.x + c * m)} ${f(q.top - (r + 1) * m)} ${f(m)} ${f(m)} re`);
  }));
  ops.push('f', 'Q');
  return ops.join('\n');
}

export function renderPdf(title: string, lines: PdfLine[], opts: { qr?: PdfQr } = {}): Buffer {
  const pages: PdfLine[][] = [];
  for (let i = 0; i < Math.max(lines.length, 1); i += LINES_PER_PAGE) pages.push(lines.slice(i, i + LINES_PER_PAGE));
  const objects: string[] = [];
  const add = (body: string) => { objects.push(body); return objects.length; };
  const catalog = add('');
  const pagesObj = add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBold = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const info = add(`<< /Title (${esc(title)}) /Producer (Bharat UCO Exchange) >>`);
  const pageIds: number[] = [];
  pages.forEach((pl, pi) => {
    const ops = ['BT'];
    let y = PAGE_H - MARGIN;
    for (const l of pl) {
      ops.push(`/${l.bold ? 'F2' : 'F1'} ${l.size ?? 10} Tf 1 0 0 1 ${MARGIN} ${y} Tm (${esc(l.text)}) Tj`);
      y -= LINE_H;
    }
    ops.push(`/F1 8 Tf 1 0 0 1 ${MARGIN} ${MARGIN - 20} Tm (${esc(`${title} - page ${pi + 1} of ${pages.length}`)}) Tj`, 'ET');
    if (pi === 0 && opts.qr) ops.push(qrOps(opts.qr));
    const stream = ops.join('\n');
    const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${font} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${content} 0 R >>`));
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Paise (bigint or string) → "Rs. 1,234.50" for PDFs. */
export function pdfRupees(p: bigint | string): string {
  const v = BigInt(p);
  const a = v < 0n ? -v : v;
  return `${v < 0n ? '-' : ''}Rs. ${(a / 100n).toLocaleString('en-IN')}.${String(a % 100n).padStart(2, '0')}`;
}
