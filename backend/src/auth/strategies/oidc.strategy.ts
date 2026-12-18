import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-http-bearer';
import { ConfigService } from '@nestjs/config';
import { AuthService, User } from '../auth.service';
import { LoggerService } from '../../common/logging/logger.service';
import { createRemoteJWKSet, jwtVerify } from 'jose';

/**
 * Validates an ID token from an external OpenID Connect provider and maps it to
 * a local user. The JWKS location is taken from OIDC_JWKS_URI, or discovered
 * from the issuer's /.well-known/openid-configuration.
 */
@Injectable()
export class OidcStrategy extends PassportStrategy(Strategy, 'oidc') {
  private readonly logger: LoggerService;
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  private readonly issuer: string;
  private readonly audience: string;
  private readonly jwksUri: string;

  constructor(
    private readonly authService: AuthService,
    config: ConfigService,
  ) {
    super();
    this.logger = new LoggerService(OidcStrategy.name);
    this.issuer = (config.get<string>('OIDC_ISSUER') || '').replace(/\/$/, '');
    this.audience = config.get<string>('OIDC_AUDIENCE') || '';
    this.jwksUri = config.get<string>('OIDC_JWKS_URI') || '';
  }

  private async getJwks() {
    if (this.jwks) return this.jwks;
    let uri = this.jwksUri;
    if (!uri) {
      const res = await fetch(`${this.issuer}/.well-known/openid-configuration`);
      if (!res.ok) throw new Error(`OIDC discovery failed with ${res.status}`);
      uri = ((await res.json()) as { jwks_uri: string }).jwks_uri;
    }
    this.jwks = createRemoteJWKSet(new URL(uri));
    return this.jwks;
  }

  async validate(token: string): Promise<User> {
    if (!this.issuer) {
      throw new UnauthorizedException('OIDC is not configured');
    }

    let payload: Record<string, unknown>;
    try {
      ({ payload } = await jwtVerify(token, await this.getJwks(), {
        issuer: this.issuer,
        audience: this.audience || undefined,
      }));
    } catch (e) {
      this.logger.warn('OIDC token validation failed', { error: (e as Error).message });
      throw new UnauthorizedException('Invalid OIDC token');
    }
    return this.authService.validateOidcUser(payload);
  }
}
