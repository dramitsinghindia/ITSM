import { Injectable, UnauthorizedException, Inject } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { LoggerService } from '../common/logging/logger.service';
import { Pool, PoolClient } from 'pg';

export interface User {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  roles: string[];
  groups: string[];
  avatarUrl?: string;
}

export interface TokenPayload {
  sub: string;
  tenantId: string;
  email: string;
  roles: string[];
  groups: string[];
  type: 'access' | 'refresh';
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

@Injectable()
export class AuthService {
  private readonly logger: LoggerService;

  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    @Inject('DATABASE') private readonly db: any,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {
    this.logger = new LoggerService(AuthService.name);
  }

  async validateUser(email: string, password: string): Promise<User | null> {
    const tenantId = '00000000-0000-0000-0000-000000000001';
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const result = await tx.query(
        `SELECT u.*, array_agg(gm.group_id) FILTER (WHERE gm.group_id IS NOT NULL) as groups
         FROM app_user u
         LEFT JOIN group_member gm ON gm.user_id = u.id AND gm.tenant_id = current_setting('app.tenant_id')::uuid
         WHERE u.email = $1 AND u.active = true
         GROUP BY u.id, u.tenant_id`,
        [email.toLowerCase()]
      );

      if (result.rows.length === 0) {
        this.logger.warn('Login attempt for non-existent user', { email });
        return null;
      }

      const user = result.rows[0];
      const isValid = await bcrypt.compare(password, user.password_hash);
      
      if (!isValid) {
        this.logger.warn('Invalid password attempt', { userId: user.id });
        return null;
      }

      return this.mapUser(user);
    });
  }

  async validateOidcUser(claims: any): Promise<User> {
    const email = claims.email || claims.preferred_username;
    if (!email) {
      throw new UnauthorizedException('Email claim missing from OIDC token');
    }

    const tenantId = '00000000-0000-0000-0000-000000000001';
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      let result = await tx.query(
        `SELECT u.*, array_agg(gm.group_id) FILTER (WHERE gm.group_id IS NOT NULL) as groups
         FROM app_user u
         LEFT JOIN group_member gm ON gm.user_id = u.id AND gm.tenant_id = current_setting('app.tenant_id')::uuid
         WHERE u.email = $1 AND u.active = true
         GROUP BY u.id, u.tenant_id`,
        [email.toLowerCase()]
      );

      if (result.rows.length === 0) {
        // Auto-provision user (configurable)
        if (this.config.get('AUTH_AUTO_PROVISION') === 'true') {
          return this.provisionUser(claims);
        }
        throw new UnauthorizedException('User not found in tenant');
      }

      return this.mapUser(result.rows[0]);
    });
  }

  private async provisionUser(claims: any): Promise<User> {
    const tenantId = this.config.get('DEFAULT_TENANT_ID') || '00000000-0000-0000-0000-000000000001';
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const userResult = await tx.query(
        `INSERT INTO app_user (tenant_id, email, display_name, password_hash, roles, active, settings)
         VALUES ($1, $2, $3, $4, $5, true, '{}')
         RETURNING *`,
        [
          tenantId,
          claims.email,
          claims.name || claims.email,
          await bcrypt.hash(crypto.randomUUID(), 12), // Random password for OIDC users
          ['end_user'],
        ]
      );

      const user = userResult.rows[0];
      this.logger.log('Auto-provisioned OIDC user', { userId: user.id, email: user.email });
      return this.mapUser(user);
    });
  }

  async generateTokens(user: User): Promise<AuthTokens> {
    const payload: TokenPayload = {
      sub: user.id,
      tenantId: user.tenantId,
      email: user.email,
      roles: user.roles,
      groups: user.groups,
      type: 'access',
    };

    const refreshPayload: TokenPayload = { ...payload, type: 'refresh' };
    
    const accessToken = this.jwtService.sign(payload);
    const refreshToken = this.jwtService.sign(refreshPayload, { 
      expiresIn: this.config.get('JWT_REFRESH_EXPIRES_IN') || '7d' 
    });

    // Store refresh token hash in DB for revocation
    const refreshHash = await bcrypt.hash(refreshToken, 10);
    await this.pool.query(
      `INSERT INTO refresh_token (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '7 days')`,
      [user.id, refreshHash]
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: 15 * 60, // 15 minutes
    };
  }

  async refreshTokens(refreshToken: string): Promise<AuthTokens> {
    try {
      const payload = this.jwtService.verify<TokenPayload>(refreshToken);
      
      if (payload.type !== 'refresh') {
        throw new UnauthorizedException('Invalid token type');
      }

      // Verify token exists and not revoked
      const result = await this.pool.query(
        `SELECT rt.*, u.* FROM refresh_token rt
         JOIN app_user u ON u.id = rt.user_id
         WHERE rt.user_id = $1 AND rt.expires_at > NOW()`,
        [payload.sub]
      );

      if (result.rows.length === 0) {
        throw new UnauthorizedException('Refresh token revoked or expired');
      }

      const storedHash = result.rows[0].token_hash;
      const isValid = await bcrypt.compare(refreshToken, storedHash);
      
      if (!isValid) {
        // Token reuse detected - revoke all tokens for user
        await this.revokeAllUserTokens(payload.sub);
        throw new UnauthorizedException('Invalid refresh token');
      }

      // Rotate refresh token
      await this.pool.query(`DELETE FROM refresh_token WHERE user_id = $1`, [payload.sub]);
      
      const user = this.mapUser(result.rows[0]);
      return this.generateTokens(user);
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e;
      throw new UnauthorizedException('Invalid refresh token');
    }
  }

  async revokeToken(userId: string, refreshToken: string): Promise<void> {
    const result = await this.pool.query(
      `SELECT token_hash FROM refresh_token WHERE user_id = $1`,
      [userId]
    );

    for (const row of result.rows) {
      const isMatch = await bcrypt.compare(refreshToken, row.token_hash);
      if (isMatch) {
        await this.pool.query(`DELETE FROM refresh_token WHERE user_id = $1 AND token_hash = $2`, [userId, row.token_hash]);
        break;
      }
    }
  }

  async revokeAllUserTokens(userId: string): Promise<void> {
    await this.pool.query(`DELETE FROM refresh_token WHERE user_id = $1`, [userId]);
    this.logger.log('Revoked all tokens for user', { userId });
  }

  async getUserById(userId: string): Promise<User | null> {
    const tenantId = '00000000-0000-0000-0000-000000000001';
    return this.db.withTenant(tenantId, async (tx: PoolClient) => {
      const result = await tx.query(
        `SELECT u.*, array_agg(gm.group_id) FILTER (WHERE gm.group_id IS NOT NULL) as groups
         FROM app_user u
         LEFT JOIN group_member gm ON gm.user_id = u.id AND gm.tenant_id = current_setting('app.tenant_id')::uuid
         WHERE u.id = $1 AND u.active = true
         GROUP BY u.id, u.tenant_id`,
        [userId]
      );
      return result.rows[0] ? this.mapUser(result.rows[0]) : null;
    }, userId); // Pass userId as actorId for RLS context
  }

  private mapUser(row: any): User {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      email: row.email,
      name: row.name ?? row.display_name,
      roles: row.roles || [],
      groups: row.groups || [],
      avatarUrl: row.avatar_url,
    };
  }
}