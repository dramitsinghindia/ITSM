import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService, TokenPayload, User } from '../auth.service';
import { LoggerService } from '../../common/logging/logger.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  private readonly logger: LoggerService;

  constructor(
    private readonly authService: AuthService,
    config: ConfigService,
  ) {
    const secret = config.get<string>('JWT_SECRET');
    const isProd = config.get<string>('NODE_ENV') === 'production';
    const allowDev = config.get<string>('ALLOW_DEV_SECRET') === 'true';
    if (isProd && !allowDev && (!secret || secret.length < 16 || secret === 'dev-secret-change-in-production')) {
      throw new Error('JWT_SECRET must be configured with a strong non-default value in production');
    }
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        (req) => req?.cookies?.accessToken ?? null,
        // EventSource cannot send headers, so the SSE stream passes the token in the query string.
        (req) => (req?.path?.endsWith('/tickets/stream') ? (req.query?.access_token as string) ?? null : null),
      ]),
      ignoreExpiration: false,
      secretOrKey: secret || 'dev-secret-change-in-production',
    });
    this.logger = new LoggerService(JwtStrategy.name);
  }

  async validate(payload: TokenPayload): Promise<User> {
    if (payload.type !== 'access') {
      throw new UnauthorizedException('Invalid token type');
    }

    const user = await this.authService.getUserById(payload.sub, payload.tenantId);
    if (!user) {
      this.logger.warn('JWT validation failed: user not found', { userId: payload.sub });
      throw new UnauthorizedException('User not found');
    }
    return user;
  }
}
