import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { exportSPKI, generateKeyPair, importPKCS8, importSPKI, jwtVerify, KeyLike, SignJWT } from 'jose';
import { APP_CONFIG, AppConfig } from './config';

export const ACCESS_TOKEN_TTL_SECONDS = 600; // 10 minutes (§16.5)

// Access JWT signed with Ed25519 (EdDSA). Carries sub, sid and a role version; the org is never trusted from it.
@Injectable()
export class TokenService implements OnModuleInit {
  private privateKey!: KeyLike;
  private publicKey!: KeyLike;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async onModuleInit(): Promise<void> {
    if (this.config.JWT_PRIVATE_KEY_PEM && this.config.JWT_PUBLIC_KEY_PEM) {
      this.privateKey = await importPKCS8(this.config.JWT_PRIVATE_KEY_PEM.replace(/\\n/g, '\n'), 'EdDSA');
      this.publicKey = await importSPKI(this.config.JWT_PUBLIC_KEY_PEM.replace(/\\n/g, '\n'), 'EdDSA');
      return;
    }
    if (this.config.APP_ENV !== 'local' && this.config.APP_ENV !== 'test') {
      throw new Error('JWT keys are required outside local/test');
    }
    // Local/test only: ephemeral key pair, so tokens don't survive a restart.
    const pair = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
    this.privateKey = pair.privateKey;
    this.publicKey = pair.publicKey;
    await exportSPKI(this.publicKey);
  }

  async signAccess(userId: string, sessionId: string): Promise<string> {
    return new SignJWT({ sid: sessionId, rv: 1 })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setSubject(userId)
      .setIssuedAt()
      .setIssuer('ucoex-api')
      .setAudience('ucoex')
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.privateKey);
  }

  async verifyAccess(token: string): Promise<{ userId: string; sessionId: string } | null> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, { issuer: 'ucoex-api', audience: 'ucoex', algorithms: ['EdDSA'] });
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null;
      return { userId: payload.sub, sessionId: payload.sid };
    } catch {
      return null;
    }
  }
}
