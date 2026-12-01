import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, HeadObjectCommand, PutObjectCommand,
  S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { AuditService } from '../../platform/audit.service';
import { APP_CONFIG, AppConfig } from '../../platform/config';
import { AppError, Errors } from '../../platform/errors';
import { PrismaService } from '../../platform/prisma.service';
import type { AppRequest, OrgContext } from '../../platform/request';
import { FraudFlagsService } from '../compliance/fraud-flags.service';

export const BUCKETS = ['kyc', 'evidence', 'academy', 'certificates'] as const;
type Bucket = (typeof BUCKETS)[number];

// Participant upload purposes in Release A. kyc → org documents (owner only); evidence → collection, dispatch and dispute evidence.
const PURPOSES: Record<string, { bucket: Bucket; permission: string | null }> = {
  kyc: { bucket: 'kyc', permission: 'org:manage' },
  evidence: { bucket: 'evidence', permission: null },
};

const MIME: Record<string, { ext: string; max: number; magic: (b: Buffer) => boolean }> = {
  'application/pdf': { ext: 'pdf', max: 10 * 1024 * 1024, magic: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  'image/jpeg': { ext: 'jpg', max: 8 * 1024 * 1024, magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', max: 8 * 1024 * 1024, magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { ext: 'webp', max: 8 * 1024 * 1024,
    magic: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
};

const PUT_TTL_S = 600; // presigned PUT: 10 minutes (§16.10)
const GET_TTL_S = 300; // signed GET: 5 minutes (§16.10)

/**
 * Private file storage (v3.2 §16.10, TM-T8): private buckets, presigned PUT with fixed type and size, server-side
 * verification of size, magic bytes and SHA-256 before a file can be used, short-lived signed GETs, org scoping.
 */
@Injectable()
export class FilesService implements OnModuleInit {
  private readonly log = new Logger('Files');
  readonly s3: S3Client;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig, private readonly prisma: PrismaService,
              private readonly audit: AuditService, private readonly flags: FraudFlagsService) {
    this.s3 = new S3Client({
      endpoint: config.S3_ENDPOINT,
      region: config.S3_REGION,
      forcePathStyle: config.S3_FORCE_PATH_STYLE === 'true',
      // Checksums only where an operation requires them: newer SDKs add a checksum to presigned URLs by default,
      // which S3-compatible servers may reject. Integrity is verified server-side with SHA-256 on completion anyway.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY },
    });
  }

  bucketName(b: Bucket): string {
    return `${this.config.S3_BUCKET_PREFIX}-${b}`;
  }

  async onModuleInit(): Promise<void> {
    // Local/test only: create buckets if missing. In cloud environments, infrastructure-as-code owns the buckets.
    if (this.config.APP_ENV !== 'local' && this.config.APP_ENV !== 'test') return;
    for (const b of BUCKETS) {
      const Bucket = this.bucketName(b);
      try {
        await this.s3.send(new HeadBucketCommand({ Bucket }));
      } catch {
        await this.s3.send(new CreateBucketCommand({ Bucket })).catch((e) => this.log.warn(`bucket ${Bucket}: ${(e as Error).message}`));
      }
    }
  }

  async createUploadUrl(ctx: OrgContext, userId: string, input: { purpose: string; mime: string; size_bytes: number }, req: AppRequest) {
    const purpose = PURPOSES[input.purpose];
    if (!purpose) throw Errors.business('INVALID_PURPOSE', 'Unknown upload purpose.');
    if (purpose.permission && !ctx.permissions.has(purpose.permission)) throw Errors.forbidden();
    return this.issueUpload(ctx.orgId, userId, purpose.bucket, input.purpose, input.mime, input.size_bytes, req);
  }

  /** Compliance uploads portal-check evidence (screenshots, PDFs) for an org under review (§11.2, TM-I1). */
  async staffUploadUrl(targetOrgId: string, staffUserId: string, input: { mime: string; size_bytes: number }, req: AppRequest) {
    if (!(await this.prisma.organization.count({ where: { id: targetOrgId } }))) throw Errors.notFound();
    return this.issueUpload(targetOrgId, staffUserId, 'kyc', 'verification_evidence', input.mime, input.size_bytes, req);
  }

  async staffComplete(fileId: string, staffUserId: string, req: AppRequest) {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, uploadedBy: staffUserId, purpose: 'verification_evidence' } });
    if (!f) throw Errors.notFound();
    return this.verify(f, req);
  }

  /** Staff "view with reason" (§5.3, TM-A8): every view is logged with the reason. */
  async staffDownloadUrl(fileId: string, reasonCode: string, note: string | undefined, req: AppRequest) {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, uploadStatus: 'verified' } });
    if (!f) throw Errors.notFound();
    const url = await this.sign(f);
    await this.audit.write(this.prisma, { action: 'document.viewed', resourceType: 'file', resourceId: f.id, actorOrgId: null,
      reason: `${reasonCode}${note ? `: ${note}` : ''}`, after: { org_id: f.orgId, purpose: f.purpose } }, req);
    return { url, expires_in: GET_TTL_S };
  }

  /**
   * Finance uploads the evidence of a received commission payment (bank statement extract, remittance advice) before recording it
   * (§9.9: "Finance records the payment with its evidence"). Stored in the evidence bucket under the payer org.
   */
  async financeEvidenceUploadUrl(payerOrgId: string, staffUserId: string, input: { mime: string; size_bytes: number }, req: AppRequest) {
    if (!(await this.prisma.organization.count({ where: { id: payerOrgId } }))) throw Errors.notFound();
    return this.issueUpload(payerOrgId, staffUserId, 'evidence', 'payment_evidence', input.mime, input.size_bytes, req);
  }

  async financeEvidenceComplete(fileId: string, staffUserId: string, req: AppRequest) {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, uploadedBy: staffUserId, purpose: 'payment_evidence' } });
    if (!f) throw Errors.notFound();
    return this.verify(f, req);
  }

  /** Release B: Academy Admin uploads course content (lesson PDFs, video files) into the private academy bucket (§8.1, B23). */
  async academyUploadUrl(staffUserId: string, input: { mime: string; size_bytes: number }, req: AppRequest) {
    return this.issueUpload(null, staffUserId, 'academy', 'academy_content', input.mime, input.size_bytes, req);
  }

  async academyComplete(fileId: string, staffUserId: string, req: AppRequest) {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, uploadedBy: staffUserId, purpose: 'academy_content' } });
    if (!f) throw Errors.notFound();
    return this.verify(f, req);
  }

  /** A 5-minute signed URL for a verified academy content file; the caller has already checked the enrollment (§8.1, §8.4). */
  async academyContentUrl(fileId: string): Promise<{ url: string; expires_in: number }> {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, bucket: 'academy', purpose: 'academy_content', uploadStatus: 'verified' } });
    if (!f) throw Errors.notFound();
    return { url: await this.sign(f), expires_in: GET_TTL_S };
  }

  /**
   * The bytes of a verified academy content file, for server-side processing (the PDF watermark, §8.4). The SHA-256 recorded at
   * verification is checked again, so a changed object in storage is refused instead of being served.
   */
  async academyContentBytes(fileId: string): Promise<{ bytes: Buffer; mime: string }> {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, bucket: 'academy', purpose: 'academy_content', uploadStatus: 'verified' } });
    if (!f) throw Errors.notFound();
    const obj = await this.s3.send(new GetObjectCommand({ Bucket: this.bucketName('academy'), Key: f.objectKey }));
    const parts: Buffer[] = [];
    for await (const chunk of obj.Body as Readable) parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    const bytes = Buffer.concat(parts);
    if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) {
      throw new AppError(500, 'FILE_INTEGRITY', 'The stored content does not match its verified fingerprint.');
    }
    return { bytes, mime: f.mime };
  }

  private async issueUpload(orgId: string | null, userId: string, bucket: Bucket, purposeCode: string, mime: string, sizeBytes: number, req: AppRequest) {
    const input = { mime, size_bytes: sizeBytes, purpose: purposeCode };
    const purpose = { bucket };
    const ctx = { orgId };
    const type = MIME[input.mime];
    if (!type) throw Errors.business('FILE_TYPE_NOT_ALLOWED', 'Only PDF, JPEG, PNG and WebP files are allowed.');
    if (!Number.isInteger(input.size_bytes) || input.size_bytes <= 0 || input.size_bytes > type.max) {
      throw Errors.business('FILE_TOO_LARGE', `This file type is limited to ${type.max / 1024 / 1024} MB.`);
    }
    const id = randomUUID();
    // Object keys never contain user-supplied names (§16.10): {org_id}/{yyyy}/{uuid}.{ext} inside the purpose bucket.
    const objectKey = `${ctx.orgId ?? 'cosmy'}/${new Date().getUTCFullYear()}/${id}.${type.ext}`;
    const file = await this.prisma.$transaction(async (tx) => {
      const f = await tx.file.create({ data: { id, orgId: ctx.orgId, bucket: purpose.bucket, objectKey, mime: input.mime,
        sizeBytes: input.size_bytes, uploadedBy: userId, purpose: input.purpose } });
      await this.audit.write(tx, { action: 'file.upload_url_issued', resourceType: 'file', resourceId: f.id,
        after: { purpose: f.purpose, mime: f.mime, size_bytes: f.sizeBytes } }, req);
      return f;
    });
    const url = await getSignedUrl(this.s3, new PutObjectCommand({ Bucket: this.bucketName(purpose.bucket), Key: objectKey,
      ContentType: input.mime, ContentLength: input.size_bytes }), { expiresIn: PUT_TTL_S });
    return { file_id: file.id, upload_url: url, method: 'PUT', headers: { 'Content-Type': input.mime }, expires_in: PUT_TTL_S };
  }

  /** Verifies the uploaded object (size, magic bytes, SHA-256) before it can be referenced anywhere. */
  async complete(ctx: OrgContext, userId: string, fileId: string, req: AppRequest) {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, orgId: ctx.orgId, uploadedBy: userId } });
    if (!f) throw Errors.notFound();
    return this.verify(f, req);
  }

  private async sign(f: { bucket: string; objectKey: string; mime: string }): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucketName(f.bucket as Bucket), Key: f.objectKey,
      ...(f.mime === 'application/pdf' ? { ResponseContentDisposition: 'attachment' } : {}) }), { expiresIn: GET_TTL_S });
  }

  private async verify(f: Awaited<ReturnType<PrismaService['file']['findFirstOrThrow']>>, req: AppRequest) {
    if (f.uploadStatus === 'verified') return { id: f.id, sha256: f.sha256, upload_status: f.uploadStatus };
    if (f.uploadStatus === 'rejected') throw Errors.business('FILE_REJECTED', 'This upload was rejected. Upload the file again.');
    const Bucket = this.bucketName(f.bucket as Bucket);
    let head;
    try {
      head = await this.s3.send(new HeadObjectCommand({ Bucket, Key: f.objectKey }));
    } catch {
      throw Errors.business('FILE_NOT_UPLOADED', 'The file has not been uploaded yet.');
    }
    const reject = async (why: string) => {
      await this.s3.send(new DeleteObjectCommand({ Bucket, Key: f.objectKey })).catch(() => undefined);
      await this.prisma.$transaction(async (tx) => {
        await tx.file.update({ where: { id: f.id }, data: { uploadStatus: 'rejected' } });
        await this.audit.write(tx, { action: 'file.rejected', resourceType: 'file', resourceId: f.id, reason: why }, req);
      });
      throw new AppError(422, 'FILE_REJECTED', `The upload was rejected: ${why}.`);
    };
    if (Number(head.ContentLength) !== f.sizeBytes) return reject('size does not match the declared size');

    const obj = await this.s3.send(new GetObjectCommand({ Bucket, Key: f.objectKey }));
    const hash = createHash('sha256');
    let first = Buffer.alloc(0);
    let total = 0;
    for await (const chunk of obj.Body as Readable) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      if (first.length < 16) first = Buffer.concat([first, buf.subarray(0, 16 - first.length)]);
      total += buf.length;
      hash.update(buf);
    }
    if (total !== f.sizeBytes) return reject('size does not match the declared size');
    if (!MIME[f.mime].magic(first)) return reject('the content does not match the declared file type');
    const sha256 = hash.digest('hex');

    return this.prisma.$transaction(async (tx) => {
      const duplicates = await tx.file.count({ where: { sha256, uploadStatus: 'verified', id: { not: f.id } } });
      const updated = await tx.file.update({ where: { id: f.id }, data: { sha256, uploadStatus: 'verified', verifiedAt: new Date() } });
      await this.audit.write(tx, { action: 'file.verified', resourceType: 'file', resourceId: f.id, after: { sha256 } }, req);
      if (duplicates > 0) {
        // A duplicate hash anywhere on the platform is a fraud signal for reviewers (§10.1, TM-C2). Never blocks.
        await this.audit.write(tx, { action: 'file.duplicate_hash', resourceType: 'file', resourceId: f.id, after: { sha256, duplicates } }, req);
        await this.flags.raise(tx, { ruleCode: 'duplicate_file_hash', severity: 'medium', resourceType: 'file', resourceId: f.id,
          orgId: f.orgId, details: { sha256, duplicates } }, req);
      }
      return { id: updated.id, sha256, upload_status: updated.uploadStatus, duplicate_hash: duplicates > 0 };
    });
  }

  async downloadUrl(ctx: OrgContext, fileId: string, req: AppRequest) {
    const f = await this.prisma.file.findFirst({ where: { id: fileId, orgId: ctx.orgId, uploadStatus: 'verified' } });
    if (!f) throw Errors.notFound();
    const url = await this.sign(f);
    await this.audit.write(this.prisma, { action: 'file.download_url_issued', resourceType: 'file', resourceId: f.id }, req);
    return { url, expires_in: GET_TTL_S };
  }
}
