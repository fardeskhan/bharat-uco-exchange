import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';

/** The standard fonts are WinAnsi only: anything outside printable ASCII becomes '?', so stamping never fails on a name. */
const ascii = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '?');

/**
 * §8.4 content protection: every page of a lesson PDF is stamped with the student's name and e-mail and the download time — a
 * footer line on every page plus a faint diagonal mark across it. Deterrence and traceability, not DRM: the stamp identifies who
 * downloaded the copy if it is shared. A document that cannot be opened here (for example an encrypted PDF) fails loudly and is
 * not served, rather than being sent unmarked.
 */
export async function watermarkPdf(input: Uint8Array, mark: { name: string; email: string; at: Date }): Promise<Buffer> {
  const doc = await PDFDocument.load(input, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const ist = new Date(mark.at.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  const who = ascii(`${mark.name} <${mark.email}>`);
  const footer = `Licensed to ${who} - downloaded ${ist} IST - Bharat UCO Academy, personal copy, do not share`;
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.max(5, Math.min(7, (width - 40) / font.widthOfTextAtSize(footer, 1)));
    page.drawText(footer, { x: 20, y: 12, size, font, color: rgb(0.35, 0.35, 0.35) });
    const diag = Math.min(28, (Math.hypot(width, height) * 0.7) / font.widthOfTextAtSize(who, 1));
    page.drawText(who, { x: width * 0.12, y: height * 0.2, size: diag, font, color: rgb(0.6, 0.6, 0.6), opacity: 0.18,
      rotate: degrees((Math.atan2(height, width) * 180) / Math.PI) });
  }
  doc.setProducer('Bharat UCO Exchange');
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}
