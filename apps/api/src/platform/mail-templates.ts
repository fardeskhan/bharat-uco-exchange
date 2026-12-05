// Transactional e-mail templates (Bharat UCO Exchange identity). Each template renders a subject, a responsive HTML body and a
// plain-text body from the template key and its data. Every interpolated value is HTML-escaped. Links are built from the
// configured web origin; tokens appear only inside the link, never in the subject. Unknown templates throw, so a new
// notification cannot be sent without a reviewed template.

export const BRAND = 'Bharat UCO Exchange';
const OPERATOR = 'COSMY Group';
const GREEN = '#157f3c';
const INK = '#0f172a';
const MUTED = '#64748b';

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

interface Block {
  subject: string;
  heading: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  note?: string;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function ist(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`;
}

/** Paise (string) → "₹1,234.50". */
function rupees(paise: string): string {
  const p = BigInt(paise);
  const neg = p < 0n;
  const a = neg ? -p : p;
  const r = (a / 100n).toLocaleString('en-IN');
  return `${neg ? '-' : ''}₹${r}.${String(a % 100n).padStart(2, '0')}`;
}

function need(data: Record<string, string>, key: string, template: string): string {
  const v = data[key];
  if (typeof v !== 'string' || v.length === 0) throw new Error(`mail template ${template}: missing data.${key}`);
  return v;
}

function layout(b: Block): RenderedMail {
  const paras = b.paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:${INK}">${esc(p)}</p>`).join('');
  const button = b.action
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:8px 0 18px"><tr><td style="border-radius:8px;background:${GREEN}">
<a href="${esc(b.action.url)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(b.action.label)}</a></td></tr></table>
<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:${MUTED}">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${esc(b.action.url)}</span></p>`
    : '';
  const note = b.note ? `<p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:${MUTED}">${esc(b.note)}</p>` : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(b.subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f6f8;font-family:Inter,'Segoe UI',Roboto,Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6f8"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e8ec;border-radius:12px">
<tr><td style="padding:20px 24px;border-bottom:1px solid #e4e8ec"><span style="font-size:17px;font-weight:700;color:${GREEN}">${BRAND}</span></td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;color:${INK}">${esc(b.heading)}</h1>
${paras}${button}${note}
</td></tr>
<tr><td style="padding:16px 24px;border-top:1px solid #e4e8ec;font-size:12px;line-height:1.5;color:${MUTED}">
${BRAND} is operated by ${OPERATOR}. This is an automated message about your account; replies are not monitored.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    BRAND,
    '',
    b.heading,
    '',
    ...b.paragraphs.flatMap((p) => [p, '']),
    ...(b.action ? [`${b.action.label}: ${b.action.url}`, ''] : []),
    ...(b.note ? [b.note, ''] : []),
    `${BRAND} is operated by ${OPERATOR}. This is an automated message; replies are not monitored.`,
  ].join('\n');
  return { subject: `${b.subject} | ${BRAND}`, html, text };
}

type Renderer = (data: Record<string, string>, base: string, template: string) => Block;

const ignoreNote = 'If you did not request this, you can ignore this e-mail; nothing changes on your account.';

const TEMPLATES: Record<string, Renderer> = {
  verify_email: (d, base, t) => ({
    subject: 'Verify your e-mail address',
    heading: 'Confirm your e-mail address',
    paragraphs: ['Thank you for registering. Confirm this e-mail address to finish creating your account.',
      'The link can be used once and expires in 24 hours.'],
    action: { label: 'Verify e-mail address', url: `${base}/verify-email?token=${encodeURIComponent(need(d, 'token', t))}` },
    note: 'If you did not create an account, ignore this e-mail and no account will be activated.',
  }),
  account_exists: (_d, base) => ({
    subject: 'Registration attempt for your e-mail address',
    heading: 'You already have an account',
    paragraphs: ['Someone tried to register a new account with this e-mail address, which already has an account. No new account was created.',
      'If that was you, sign in instead. If you have forgotten your password, you can reset it from the sign-in page.'],
    action: { label: 'Sign in', url: `${base}/login` },
    note: 'If this was not you, no action is needed; your account was not changed.',
  }),
  password_reset: (d, base, t) => ({
    subject: 'Reset your password',
    heading: 'Reset your password',
    paragraphs: ['We received a request to reset the password for your account.',
      'The link can be used once and expires in 30 minutes. Resetting your password signs you out on every device.'],
    action: { label: 'Choose a new password', url: `${base}/reset-password?token=${encodeURIComponent(need(d, 'token', t))}` },
    note: ignoreNote,
  }),
  password_changed: (_d, base) => ({
    subject: 'Your password was changed',
    heading: 'Your password was changed',
    paragraphs: ['The password for your account was just changed, and all existing sessions were signed out.',
      'If you made this change, no action is needed.'],
    action: { label: 'Sign in', url: `${base}/login` },
    note: 'If you did not change your password, reset it immediately from the sign-in page and contact Bharat UCO Exchange support.',
  }),
  account_locked: (d) => ({
    subject: 'Sign-in temporarily locked',
    heading: 'Sign-in to your account is temporarily locked',
    paragraphs: ['There were several unsuccessful sign-in attempts on your account, so sign-in is locked for a short time to protect it.',
      ...(ist(d['until']) ? [`You can try again after ${ist(d['until'])}.`] : [])],
    note: 'If these attempts were not yours, reset your password once the lock ends.',
  }),
  mfa_recovery_code_used: (d) => ({
    subject: 'A recovery code was used',
    heading: 'A two-factor recovery code was used',
    paragraphs: ['A recovery code was just used to sign in to your staff account.',
      `Recovery codes remaining: ${d['remaining'] ?? 'unknown'}.`],
    note: 'If this was not you, contact a Super Admin immediately so your account can be secured.',
  }),
  org_invitation: (d, base, t) => ({
    subject: 'You have been invited to an organization',
    heading: 'You have been invited to join an organization',
    paragraphs: ['An organization owner invited you to join their organization on the exchange.',
      'Sign in or register with this e-mail address, then open the link to accept the invitation. It expires in 7 days.'],
    action: { label: 'View invitation', url: `${base}/invite?token=${encodeURIComponent(need(d, 'token', t))}` },
    note: 'If you were not expecting this invitation, you can ignore it.',
  }),
  org_verified: (_d, base) => ({
    subject: 'Your organization is verified',
    heading: 'Your organization has been verified by COSMY Group',
    paragraphs: ['COSMY Group reviewed your documents and verified your organization. Verification confirms that COSMY Group checked your documents; it is not a government licence.'],
    action: { label: 'Open your organization', url: `${base}/org` },
  }),
  org_rejected: (d, base) => ({
    subject: 'Your verification was not approved',
    heading: 'Your verification was not approved',
    paragraphs: ['COSMY Group reviewed your verification submission and could not approve it.',
      ...(d['note'] ? [`Reviewer's note: ${d['note']}`] : [])],
    action: { label: 'See details', url: `${base}/org` },
  }),
  org_info_requested: (d, base) => ({
    subject: 'More information needed for verification',
    heading: 'COSMY Group needs more information',
    paragraphs: ['To continue reviewing your organization, COSMY Group needs more information or documents.',
      ...(d['note'] ? [`Reviewer's note: ${d['note']}`] : [])],
    action: { label: 'Respond', url: `${base}/org` },
  }),
  org_verification_expired: (_d, base) => ({
    subject: 'A required document has expired',
    heading: 'Your verification has expired',
    paragraphs: ['A document required for your verification has passed its expiry date, so your verification has expired. Upload a current document to be reviewed again.'],
    action: { label: 'Update documents', url: `${base}/org` },
  }),
  collection_confirmation_reminder: (_d, base) => ({
    subject: 'A collection is waiting for your confirmation',
    heading: 'Please confirm a collection',
    paragraphs: ['A collection from your site is waiting for your confirmation or for you to report a problem. Nothing is confirmed automatically.'],
    action: { label: 'Open collections', url: `${base}/collections` },
  }),
  deal_receipt_reminder: (d, base, t) => ({
    subject: `Receipt pending for ${need(d, 'deal_code', t)}`,
    heading: 'Please record the receipt',
    paragraphs: [`DealPass ${need(d, 'deal_code', t)} was dispatched ${d['day'] ?? ''} days ago and no receipt has been recorded yet.`,
      'Record the received quantity, or raise an issue if the delivery did not arrive.'],
    action: { label: 'Open orders', url: `${base}/deals?view=orders` },
  }),
  commission_invoice_issued: (d, base, t) => ({
    subject: `Commission invoice ${need(d, 'invoice_no', t)}`,
    heading: 'A commission invoice has been issued',
    paragraphs: [`COSMY Group has issued commission invoice ${need(d, 'invoice_no', t)} for ${rupees(need(d, 'total', t))}, due on ${d['due_date'] || 'the date shown'}.`,
      'The tax invoice is issued by COSMY Group\'s invoicing entity. Pay by bank transfer and quote the invoice number; payments are recorded and verified by COSMY Group Finance.'],
    action: { label: 'View commission and billing', url: `${base}/billing` },
  }),
  // B8 overdue ladder (§9.10): reminders at D+0, D+7, D+15; restriction of new offers and deals at the B8 day.
  commission_overdue_reminder: (d, base, t) => ({
    subject: `Commission invoice ${need(d, 'invoice_no', t)} is overdue`,
    heading: 'A commission invoice is overdue',
    paragraphs: [`Commission invoice ${need(d, 'invoice_no', t)} was due on ${need(d, 'due_date', t)} and ${rupees(need(d, 'outstanding', t))} is still outstanding (${need(d, 'days_overdue', t)} days overdue).`,
      `If it stays unpaid, new offers and deals may be restricted at ${need(d, 'restriction_days', t)} days overdue. Existing deals are never affected.`],
    action: { label: 'View commission and billing', url: `${base}/billing` },
  }),
  commission_overdue_restricted: (d, base, t) => ({
    subject: 'New offers and deals are restricted',
    heading: 'Your organization is restricted for overdue commission',
    paragraphs: [`Commission invoice ${need(d, 'invoice_no', t)} is ${need(d, 'days_overdue', t)} days overdue with ${rupees(need(d, 'outstanding', t))} outstanding. New offers and deals are restricted until COSMY Group reinstates your organization.`,
      'Deals already in progress continue as normal. Pay the invoice and contact COSMY Group Finance.'],
    action: { label: 'View commission and billing', url: `${base}/billing` },
  }),
  commission_payment_verified: (d, base, t) => ({
    subject: 'Commission payment received',
    heading: 'Your commission payment has been verified',
    paragraphs: [`COSMY Group Finance verified your payment of ${rupees(need(d, 'amount', t))} received on ${d['received_on'] || ''}. It will be applied to your open invoices.`],
    action: { label: 'View commission and billing', url: `${base}/billing` },
  }),
  // M6 dispute notifications (§11.18). The reference is the dispute's short id; no personal data, amounts or evidence in e-mails.
  dispute_opened: (d, base, t) => ({
    subject: `Dispute ${need(d, 'ref', t)} opened`,
    heading: 'A dispute has been opened',
    paragraphs: [`A ${need(d, 'category', t)} dispute was opened on a ${need(d, 'subject', t)} your organization is party to.`,
      'COSMY Group reviews it; nothing is decided automatically. You can add evidence from the Disputes page.'],
    action: { label: 'Open disputes', url: `${base}/disputes` },
  }),
  dispute_under_review: (d, base, t) => ({
    subject: `Dispute ${need(d, 'ref', t)} is under review`,
    heading: 'COSMY Group is reviewing a dispute',
    paragraphs: [`COSMY Group has started reviewing the ${need(d, 'category', t)} dispute on a ${need(d, 'subject', t)} your organization is party to.`],
    action: { label: 'Open disputes', url: `${base}/disputes` },
  }),
  dispute_info_requested: (d, base, t) => ({
    subject: `Information needed for dispute ${need(d, 'ref', t)}`,
    heading: 'COSMY Group needs information from you',
    paragraphs: [`Please respond to COSMY Group's request on the ${need(d, 'category', t)} dispute by ${need(d, 'due', t)}.`,
      'Late evidence is never a reason on its own to decide against you, but a timely response helps the review.'],
    action: { label: 'Respond', url: `${base}/disputes` },
  }),
  dispute_aggregator_notice: (d, base, t) => ({
    subject: `Treatment notice for dispute ${need(d, 'ref', t)}`,
    heading: 'Inventory treatment notice',
    paragraphs: [`COSMY Group intends a ${need(d, 'treatment', t)} treatment for the collection dispute ${need(d, 'ref', t)}. Respond by ${need(d, 'due', t)}.`],
    action: { label: 'Respond', url: `${base}/disputes` },
  }),
  dispute_resolved: (d, base, t) => ({
    subject: `Dispute ${need(d, 'ref', t)} resolved`,
    heading: 'A dispute has been resolved',
    paragraphs: [`The ${need(d, 'category', t)} dispute was resolved with the outcome "${need(d, 'outcome', t)}", after approval by a second COSMY Group reviewer.`,
      `Each party may appeal once, before ${need(d, 'appeal_deadline', t)}.`],
    action: { label: 'See the resolution', url: `${base}/disputes` },
  }),
  dispute_appealed: (d, base, t) => ({
    subject: `Dispute ${need(d, 'ref', t)} appealed`,
    heading: 'A resolution has been appealed',
    paragraphs: [`A party has appealed the resolution of the ${need(d, 'category', t)} dispute. A reviewer who was not involved before will decide.`],
    action: { label: 'Open disputes', url: `${base}/disputes` },
  }),
  dispute_appeal_decided: (d, base, t) => ({
    subject: `Appeal decided on dispute ${need(d, 'ref', t)}`,
    heading: 'The appeal has been decided',
    paragraphs: [`The appeal on the ${need(d, 'category', t)} dispute was decided: ${need(d, 'decision', t)}. The dispute is now closed.`],
    action: { label: 'See the decision', url: `${base}/disputes` },
  }),
  dispute_withdrawn: (d, base, t) => ({
    subject: `Dispute ${need(d, 'ref', t)} withdrawn`,
    heading: 'A dispute was withdrawn',
    paragraphs: [`The ${need(d, 'category', t)} dispute was withdrawn by the organization that raised it.`],
    action: { label: 'Open disputes', url: `${base}/disputes` },
  }),
  dispute_sla_breached: (d, base, t) => ({
    subject: `Dispute ${need(d, 'ref', t)} is past its resolution target`,
    heading: 'Dispute SLA breached',
    paragraphs: [`The ${need(d, 'category', t)} dispute ${need(d, 'ref', t)} (status ${need(d, 'status', t)}) passed its resolution target. Please reassign or decide it.`],
    action: { label: 'Open the Admin Console', url: `${base}/admin` },
  }),
  admin_action_assigned: (_d, base) => ({
    subject: 'An approval is waiting for your decision',
    heading: 'An approval now waits for your decision',
    paragraphs: ['You are now an eligible approver for an escalated or external-review action. Open the console to review it.'],
    action: { label: 'Open the Admin Console', url: `${base}/admin` },
  }),
  admin_action_escalated: (d, base) => ({
    subject: 'An approval was escalated',
    heading: 'An approval was escalated',
    paragraphs: ['An approval has waited longer than the escalation period without a decision.',
      `Eligible but not yet acted: ${d['eligible_unavailable'] || 'nobody'}.`],
    action: { label: 'Open the Admin Console', url: `${base}/admin` },
  }),
  admin_action_external_review_required: (_d, base) => ({
    subject: 'An approval needs an external reviewer',
    heading: 'No eligible approver is available',
    paragraphs: ['An approval has no eligible approver. COSMY Group must appoint an external reviewer; no eligibility rule is relaxed.'],
    action: { label: 'Open the Admin Console', url: `${base}/admin` },
  }),
};

export function hasTemplate(template: string): boolean {
  return Object.prototype.hasOwnProperty.call(TEMPLATES, template);
}

/** The action link of a message (the same URL the e-mail button carries), or null when the template has none. */
export function mailActionUrl(template: string, data: Record<string, string>, base: string): string | null {
  const r = TEMPLATES[template];
  if (!r) throw new Error(`mail template ${template}: not defined`);
  return r(data, base, template).action?.url ?? null;
}

export function renderMail(template: string, data: Record<string, string>, base: string): RenderedMail {
  const r = TEMPLATES[template];
  if (!r) throw new Error(`mail template ${template}: not defined`);
  return layout(r(data, base, template));
}
