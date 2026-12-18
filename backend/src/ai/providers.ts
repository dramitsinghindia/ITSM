/**
 * Concrete adapters for the AI services' ports (Embedder, Cache, LlmClassifier).
 * Embeddings use any OpenAI-compatible /embeddings endpoint. Without an API key
 * the AI features report "not configured" instead of failing obscurely.
 */
import { ServiceUnavailableException } from '@nestjs/common';
import type { Cache, Embedder } from './deflection.service';

export const EMBEDDER = 'AI_EMBEDDER';
export const AI_CACHE = 'AI_CACHE';
export const LLM_CLASSIFIER = 'AI_LLM_CLASSIFIER';

export class OpenAiEmbedder implements Embedder {
  constructor(
    private readonly apiKey: string,
    readonly model: string,
    readonly dimensions: number,
    private readonly baseUrl = 'https://api.openai.com/v1',
  ) {}

  async embed(texts: string[]): Promise<number[][]> {
    const res = await fetch(`${this.baseUrl}/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ model: this.model, input: texts, dimensions: this.dimensions }),
    });
    if (!res.ok) {
      throw new ServiceUnavailableException(`Embedding provider returned ${res.status}`);
    }
    const body = (await res.json()) as { data: Array<{ embedding: number[]; index: number }> };
    return body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}

export class DisabledEmbedder implements Embedder {
  readonly model = 'disabled';
  readonly dimensions = 1536;

  async embed(): Promise<number[][]> {
    throw new ServiceUnavailableException('AI features are not configured (set OPENAI_API_KEY)');
  }
}

/** Small in-process TTL cache; enough for query-embedding reuse on one instance. */
export class MemoryCache implements Cache {
  private readonly entries = new Map<string, { value: string; expires: number }>();

  constructor(private readonly maxEntries = 5000) {}

  async get(key: string): Promise<string | null> {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (hit.expires < Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return hit.value;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expires: Date.now() + ttlSeconds * 1000 });
  }
}
