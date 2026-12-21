import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { OidcStrategy } from './strategies/oidc.strategy';
import { RolesGuard } from './guards/roles.guard';
import { PermissionsGuard } from './guards/permissions.guard';
import { LoggerModule } from '../common/logging/logger.module';

@Module({
  imports: [
    LoggerModule,
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET');
        const isProd = config.get<string>('NODE_ENV') === 'production';
        const allowDev = config.get<string>('ALLOW_DEV_SECRET') === 'true';
        if (isProd && !allowDev && (!secret || secret.length < 16 || secret === 'dev-secret-change-in-production')) {
          throw new Error('JWT_SECRET must be set to a strong non-default secret in production');
        }
        return {
          secret: secret || 'dev-secret-change-in-production',
          signOptions: { expiresIn: config.get('JWT_EXPIRES_IN') || '15m' },
        };
      },
      inject: [ConfigService],
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    JwtStrategy,
    OidcStrategy,
    RolesGuard,
    PermissionsGuard,
  ],
  exports: [AuthService, JwtModule, RolesGuard, PermissionsGuard],
})
export class AuthModule {}