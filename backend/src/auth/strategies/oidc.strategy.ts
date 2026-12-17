import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-http-bearer';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';
import { LoggerService } from '../../common/logging/logger.service';
import { createRemoteJWKSet, jwtVerify, JWTPayload } from 'jose';

@Injectable()
export class OidcStrategy extends PassportStrategy(Strategy, 'oidc') {
  private readonly logger: LoggerService;
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
  private readonly issuer: string;
  private readonly audience: string;

  constructor(
    private readonly authService: AuthService,
    config: ConfigService,
  ) {
    super();
    this.logger = new LoggerService(OidcStrategy.name);
    this.issuer = config.get('OIDC_ISSUER') || '';
    this.audience = config.get('OIDC_AUDIENCE') || '';
    
    if (this.issuer) {
      this.jwks = createRemoteJWKSet(new URL(`${this.issuer}/.well-known/jwks.json`));
    }
  }

  async validate(token: string) {
    if (!this.jwks || !this.issuer) {
      throw new UnauthorizedException('OIDC not configured');
    }

    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
      });

      // Validate token type
      if (payload.typ !== 'Bearer' && payload.typ !== 'JWT') {
        throw new UnauthorizedException('Invalid token type');
      }

      const user = await this.authService.validateOidcUser(payload);
      return user;
    } catch (e) {
      this.logger.warn('OIDC token validation failed', { error: e.message });
      throw new UnauthorizedException('Invalid OIDC token');
    }
  }
}