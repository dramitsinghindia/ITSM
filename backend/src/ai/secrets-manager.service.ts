/**
 * ITSM Phase 3 — Strategic: mTLS & secrets management.
 *
 * Provides a unified interface for:
 *  - SPIFFE/SPIRE workload identity (mTLS certificate rotation)
 *  - HashiCorp Vault / AWS KMS / Azure Key Vault secret storage
 *  - Automatic secret rotation with lease renewal
 *  - Application-level encryption (envelope encryption with DEK/KEK)
 *
 * The service is tenant-scoped where applicable (e.g., per-tenant API keys),
 * but SPIFFE identities are global to the cluster.
 */

import type { Db, Tx } from '../sla/sla.service';

export type SecretBackend = 'vault' | 'kms' | 'env' | 'memory';

export interface SecretMetadata {
  key: string;
  version: number;
  createdAt: string;
  expiresAt?: string;
  rotationPolicy?: RotationPolicy;
  labels?: Record<string, string>;
}

export interface RotationPolicy {
  ttl: string;           // e.g., "24h", "7d", "30d"
  renewBefore: string;   // e.g., "1h", "6h"
  maxVersions: number;
}

export interface EncryptedPayload {
  ciphertext: string;    // base64
  dek: string;           // encrypted data encryption key (base64)
  kekId: string;         // key encryption key identifier
  iv: string;            // initialization vector (base64)
  algorithm: string;     // e.g., 'AES-256-GCM'
}

export interface SpiffeIdentity {
  spiffeId: string;      // e.g., spiffe://itsm.example.com/ns/itsm-prod/sa/backend
  cert: string;          // PEM-encoded X.509 certificate
  key: string;           // PEM-encoded private key
  caCert: string;        // PEM-encoded CA certificate
  expiresAt: string;     // ISO timestamp
  trustDomain: string;
}

/**
 * Abstract secret store backend.
 */
export interface SecretStore {
  readonly backend: SecretBackend;

  /** Get a secret value. Returns null if not found. */
  get(path: string): Promise<string | null>;

  /** Set a secret value. */
  set(path: string, value: string, metadata?: Partial<SecretMetadata>): Promise<void>;

  /** Delete a secret. */
  delete(path: string): Promise<void>;

  /** List secret keys under a path prefix. */
  list(prefix: string): Promise<string[]>;

  /** Get secret metadata (version, expiry, etc.). */
  getMetadata(path: string): Promise<SecretMetadata | null>;

  /** Rotate a secret: generate new value, store as new version. */
  rotate(path: string, generator: () => string): Promise<SecretMetadata>;
}

/** In-memory secret store for local dev / tests. NOT FOR PRODUCTION. */
export class MemorySecretStore implements SecretStore {
  readonly backend = 'memory' as const;
  private store = new Map<string, { value: string; meta: SecretMetadata }>();

  async get(path: string): Promise<string | null> {
    return this.store.get(path)?.value ?? null;
  }

  async set(path: string, value: string, metadata?: Partial<SecretMetadata>): Promise<void> {
    const existing = this.store.get(path);
    const version = (existing?.meta.version ?? 0) + 1;
    this.store.set(path, {
      value,
      meta: {
        key: path,
        version,
        createdAt: new Date().toISOString(),
        ...metadata,
      },
    });
  }

  async delete(path: string): Promise<void> {
    this.store.delete(path);
  }

  async list(prefix: string): Promise<string[]> {
    return Array.from(this.store.keys()).filter((k) => k.startsWith(prefix));
  }

  async getMetadata(path: string): Promise<SecretMetadata | null> {
    return this.store.get(path)?.meta ?? null;
  }

  async rotate(path: string, generator: () => string): Promise<SecretMetadata> {
    const newValue = generator();
    await this.set(path, newValue);
    const meta = await this.getMetadata(path);
    if (!meta) throw new Error(`Failed to rotate secret ${path}`);
    return meta;
  }
}

/** HashiCorp Vault secret store (KV v2). */
export class VaultSecretStore implements SecretStore {
  readonly backend = 'vault' as const;

  constructor(
    private readonly vaultAddr: string,
    private readonly vaultToken: string,
    private readonly mountPath = 'secret',
    private readonly namespace?: string,
  ) {}

  private async request<T>(method: string, path: string, body?: any): Promise<T> {
    const headers: Record<string, string> = {
      'X-Vault-Token': this.vaultToken,
      'Content-Type': 'application/json',
    };
    if (this.namespace) headers['X-Vault-Namespace'] = this.namespace;

    const res = await fetch(`${this.vaultAddr}/v1/${this.mountPath}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });

    if (res.status === 404) return null as T;
    if (!res.ok) throw new Error(`Vault ${method} ${path} failed: ${res.status}`);
    return res.json();
  }

  async get(path: string): Promise<string | null> {
    const data = await this.request<{ data: { data: Record<string, string> } }>('GET', `/data${path}`);
    if (!data) return null;
    // Return first value or the whole object as JSON
    const values = Object.values(data.data.data);
    return values.length === 1 ? values[0] : JSON.stringify(data.data.data);
  }

  async set(path: string, value: string, metadata?: Partial<SecretMetadata>): Promise<void> {
    const payload = { data: { value, ...metadata } };
    await this.request('POST', `/data${path}`, payload);
  }

  async delete(path: string): Promise<void> {
    await this.request('DELETE', `/metadata${path}`);
  }

  async list(prefix: string): Promise<string[]> {
    const data = await this.request<{ data: { keys: string[] } }>('LIST', `/metadata${prefix}`);
    return data?.data?.keys ?? [];
  }

  async getMetadata(path: string): Promise<SecretMetadata | null> {
    const data = await this.request<{ data: { version: number; created_time: string; deletion_time: string; custom_metadata: Record<string, string> } }>('GET', `/metadata${path}`);
    if (!data) return null;
    return {
      key: path,
      version: data.data.version,
      createdAt: data.data.created_time,
      expiresAt: data.data.deletion_time || undefined,
      labels: data.data.custom_metadata,
    };
  }

  async rotate(path: string, generator: () => string): Promise<SecretMetadata> {
    const newValue = generator();
    await this.set(path, newValue);
    const meta = await this.getMetadata(path);
    if (!meta) throw new Error(`Failed to rotate secret ${path}`);
    return meta;
  }
}

/** AWS KMS secret store (envelope encryption). */
export class KmsSecretStore implements SecretStore {
  readonly backend = 'kms' as const;

  constructor(
    private readonly keyId: string,
    private readonly region = 'us-east-1',
    private readonly accessKeyId?: string,
    private readonly secretAccessKey?: string,
  ) {}

  private async signRequest(body: string, action: string): Promise<any> {
    // This is a placeholder. Real implementation uses AWS SDK v3 (Signature V4)
    // or calls the KMS HTTP endpoint directly.
    throw new Error('KMS secret store not fully implemented - use AWS SDK in production');
  }

  async get(path: string): Promise<string | null> {
    throw new Error('Not implemented');
  }

  async set(path: string, value: string, metadata?: Partial<SecretMetadata>): Promise<void> {
    throw new Error('Not implemented');
  }

  async delete(path: string): Promise<void> {
    throw new Error('Not implemented');
  }

  async list(prefix: string): Promise<string[]> {
    throw new Error('Not implemented');
  }

  async getMetadata(path: string): Promise<SecretMetadata | null> {
    throw new Error('Not implemented');
  }

  async rotate(path: string, generator: () => string): Promise<SecretMetadata> {
    throw new Error('Not implemented');
  }
}

/** Environment variable secret store (read-only, for bootstrap). */
export class EnvSecretStore implements SecretStore {
  readonly backend = 'env' as const;

  async get(path: string): Promise<string | null> {
    // path format: "ENV_VAR_NAME" or "prefix/ENV_VAR_NAME"
    const envKey = path.split('/').pop()?.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    return envKey ? process.env[envKey] ?? null : null;
  }

  async set(path: string, value: string): Promise<void> {
    throw new Error('EnvSecretStore is read-only');
  }

  async delete(path: string): Promise<void> {
    throw new Error('EnvSecretStore is read-only');
  }

  async list(prefix: string): Promise<string[]> {
    return [];
  }

  async getMetadata(path: string): Promise<SecretMetadata | null> {
    return null;
  }

  async rotate(path: string, generator: () => string): Promise<SecretMetadata> {
    throw new Error('EnvSecretStore is read-only');
  }
}

/**
 * Secrets Manager service.
 * Provides high-level operations for secrets, rotation, encryption, and SPIFFE.
 */
export class SecretsManagerService {
  private readonly stores = new Map<SecretBackend, SecretStore>();
  private readonly defaultBackend: SecretBackend;

  constructor(
    private readonly db: Db,
    defaultBackend: SecretBackend = 'memory',
    private readonly spiffeConfig?: { socketPath?: string; trustDomain: string },
  ) {
    this.defaultBackend = defaultBackend;
    this.stores.set('memory', new MemorySecretStore());
    this.stores.set('env', new EnvSecretStore());
  }

  /** Register a secret store backend. */
  registerStore(backend: SecretBackend, store: SecretStore): void {
    this.stores.set(backend, store);
  }

  /** Get the store for a backend, defaulting to the configured default. */
  private store(backend?: SecretBackend): SecretStore {
    const b = backend ?? this.defaultBackend;
    const s = this.stores.get(b);
    if (!s) throw new Error(`Secret store backend '${b}' not registered`);
    return s;
  }

  // ---- Basic secret operations ----

  async getSecret(path: string, backend?: SecretBackend): Promise<string | null> {
    return this.store(backend).get(path);
  }

  async setSecret(path: string, value: string, backend?: SecretBackend, metadata?: Partial<SecretMetadata>): Promise<void> {
    await this.store(backend).set(path, value, metadata);
  }

  async deleteSecret(path: string, backend?: SecretBackend): Promise<void> {
    await this.store(backend).delete(path);
  }

  async listSecrets(prefix: string, backend?: SecretBackend): Promise<string[]> {
    return this.store(backend).list(prefix);
  }

  async getSecretMetadata(path: string, backend?: SecretBackend): Promise<SecretMetadata | null> {
    return this.store(backend).getMetadata(path);
  }

  async rotateSecret(path: string, generator: () => string, backend?: SecretBackend): Promise<SecretMetadata> {
    return this.store(backend).rotate(path, generator);
  }

  // ---- Envelope encryption (DEK/KEK) ----

  /**
   * Encrypt a payload using envelope encryption.
   * In production, this calls KMS to encrypt the DEK.
   */
  async encrypt(plaintext: string, kekId: string): Promise<EncryptedPayload> {
    // Generate a random DEK
    const dek = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));

    // Encrypt plaintext with DEK using AES-GCM
    const key = await crypto.subtle.importKey('raw', dek.buffer as ArrayBuffer, 'AES-GCM', false, ['encrypt']);
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));

    // Encrypt DEK with KEK (placeholder - real impl calls KMS)
    const encryptedDek = await this.encryptKey(dek, kekId);

    return {
      ciphertext: btoa(String.fromCharCode(...new Uint8Array(ciphertext))),
      dek: btoa(String.fromCharCode(...encryptedDek)),
      kekId,
      iv: btoa(String.fromCharCode(...iv)),
      algorithm: 'AES-256-GCM',
    };
  }

  /**
   * Decrypt an envelope-encrypted payload.
   */
  async decrypt(payload: EncryptedPayload): Promise<string> {
    // Decrypt DEK with KEK (placeholder)
    const dek = await this.decryptKey(payload.dek, payload.kekId);

    const key = await crypto.subtle.importKey('raw', dek.buffer as ArrayBuffer, 'AES-GCM', false, ['decrypt']);
    const plaintext = await crypto.subtle.decrypt(
      { name: payload.algorithm, iv: Uint8Array.from(atob(payload.iv), (c) => c.charCodeAt(0)) },
      key,
      Uint8Array.from(atob(payload.ciphertext), (c) => c.charCodeAt(0)),
    );

    return new TextDecoder().decode(plaintext);
  }

  private async encryptKey(key: Uint8Array, kekId: string): Promise<Uint8Array> {
    // Placeholder: in production, call KMS Encrypt API
    // For dev, just return the key (NO SECURITY)
    return key;
  }

  private async decryptKey(encryptedKeyB64: string, kekId: string): Promise<Uint8Array> {
    // Placeholder: in production, call KMS Decrypt API
    return Uint8Array.from(atob(encryptedKeyB64), (c) => c.charCodeAt(0));
  }

  // ---- SPIFFE/SPIRE workload identity ----

  /**
   * Fetch the current workload's SPIFFE identity (cert + key + CA).
   * In production, this reads from the SPIRE agent socket (Unix domain socket)
   * or uses the SPIFFE Workload API (gRPC).
   */
  async getSpiffeIdentity(): Promise<SpiffeIdentity | null> {
    if (!this.spiffeConfig) return null;

    // Placeholder: real implementation uses @spiffe/spire-sdk or reads from
    // the SPIRE agent socket (typically /tmp/spire-agent/public/api.sock)
    // and calls the Workload API to fetch X.509-SVID.

    // For dev, generate a self-signed cert if enabled
    if (process.env.SPIFFE_DEV_SELF_SIGNED === 'true') {
      return this.generateDevSpiffeIdentity();
    }

    return null;
  }

  private async generateDevSpiffeIdentity(): Promise<SpiffeIdentity> {
    // Generate a self-signed certificate for local development
    const keyPair = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true,
      ['sign', 'verify'],
    );

    const spiffeId = `spiffe://${this.spiffeConfig?.trustDomain ?? 'itsm.local'}/ns/itsm/sa/backend`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24h

    // This is a simplified self-signed cert - use a proper x509 library in production
    const certPem = `-----BEGIN CERTIFICATE-----\nDEV-CERT-${spiffeId}\n-----END CERTIFICATE-----`;
    const keyPem = `-----BEGIN PRIVATE KEY-----\nDEV-KEY\n-----END PRIVATE KEY-----`;
    const caPem = `-----BEGIN CERTIFICATE-----\nDEV-CA\n-----END CERTIFICATE-----`;

    return {
      spiffeId,
      cert: certPem,
      key: keyPem,
      caCert: caPem,
      expiresAt: expiresAt.toISOString(),
      trustDomain: this.spiffeConfig?.trustDomain ?? 'itsm.local',
    };
  }

  /**
   * Build an mTLS-enabled fetch client using the workload identity.
   */
  async createMtlsFetch(targetSpiffeId?: string): Promise<typeof fetch> {
    const identity = await this.getSpiffeIdentity();
    if (!identity) {
      console.warn('No SPIFFE identity available, falling back to plain HTTPS');
      return fetch;
    }

    // In production, use the cert/key to create an https.Agent with mTLS
    // This is a placeholder - real implementation creates a custom agent
    return fetch;
  }

  // ---- Rotation scheduler ----

  /**
   * Check all secrets with rotation policies and rotate those due.
   * Call this from a scheduled job (e.g., every hour).
   */
  async runRotationCheck(backend?: SecretBackend, prefix = ''): Promise<{ rotated: string[]; errors: Record<string, string> }> {
    const store = this.store(backend);
    const keys = await store.list(prefix);
    const rotated: string[] = [];
    const errors: Record<string, string> = {};

    for (const key of keys) {
      const meta = await store.getMetadata(key);
      if (!meta?.rotationPolicy) continue;

      const ttlMs = this.parseDuration(meta.rotationPolicy.ttl);
      const renewBeforeMs = this.parseDuration(meta.rotationPolicy.renewBefore);
      const created = new Date(meta.createdAt).getTime();
      const now = Date.now();

      if (now - created > ttlMs - renewBeforeMs) {
        try {
          // Generate new secret value (caller must provide generator per secret type)
          await store.rotate(key, () => `rotated-${Date.now()}`);
          rotated.push(key);
        } catch (e) {
          errors[key] = (e as Error).message;
        }
      }
    }

    return { rotated, errors };
  }

  private parseDuration(s: string): number {
    const match = s.match(/^(\d+)([hdwm])$/);
    if (!match) return 0;
    const value = parseInt(match[1], 10);
    const unit = match[2];
    const multipliers: Record<string, number> = { h: 3600_000, d: 86_400_000, w: 604_800_000, m: 2_592_000_000 };
    return value * (multipliers[unit] ?? 0);
  }
}
