import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService, TokenPayload } from '../auth.service';
import { LoggerService } from '../../common/logging/logger.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  private readonly logger: LoggerService;

  constructor(
    private readonly authService: AuthService,
    config: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        (req) => req?.cookies?.accessToken,
      ]),
      ignoreExpiration: false,
      secretOrKey: config.get('JWT_SECRET') || 'dev-secret-change-in-production',
    });
    this.logger = new LoggerService(JwtStrategy.name);
  }

  async validate(payload: TokenPayload) {
    if (payload.type !== 'access') {
      throw new UnauthorizedException('Invalid token type');
    }

    const user = await this.authService.getUserById(payload.sub);
    if (!user) {
      this.logger.warn('JWT validation failed: user not found', { userId: payload.sub });
      throw new UnauthorizedException('User not found');
    }

    // Attach tenant context for RLS
    return {
      ...user,
      tenantId: payload.tenantId,
    };
  }
}