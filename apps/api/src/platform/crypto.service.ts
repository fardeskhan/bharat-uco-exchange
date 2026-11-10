import { Inject, Injectable } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { authenticator } from 'otplib';
import { APP_CONFIG, AppConfig } from './config';

// TOTP (RFC 6238): accept the adjacent 30-second step to tolerate clock drift at a window boundary.
authenticator.options = { window: 1 };

// Field-level encryption (AES-256-GCM, §16.7) and peppered identifier hashing (PAN uniqueness, §12).
@Injectable()
export class CryptoService {
  private readonly encKey: Buffer;
  private readonly pepper: Buffer;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.encKey = Buffer.from(config.FIELD_ENCRYPTION_KEY, 'base64');
    this.pepper = Buffer.from(config.IDENTIFIER_HASH_PEPPER, 'base64');
    if (this.encKey.length !== 32) throw new Error('FIELD_ENCRYPTION_KEY must decode to 32 bytes');
  }

  randomToken(bytes = 32): string {
    return crypto.randomBytes(bytes).toString('base64url');
  }

  sha256(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
  }

  /** Deterministic, peppered hash for identifiers that must be unique but not readable (PAN). */
  identifierHash(kind: string, value: string): string {
    return crypto.createHmac('sha256', this.pepper).update(`${kind}:${value.trim().toUpperCase()}`).digest('hex');
  }

  encrypt(plain: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.encKey, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
  }

  decrypt(payload: string): string {
    const [v, iv, tag, data] = payload.split('.');
    if (v !== 'v1') throw new Error('unsupported ciphertext version');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.encKey, Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  }

  uaHash(ua: string | undefined): string | null {
    return ua ? this.sha256(ua).slice(0, 32) : null;
  }
}
