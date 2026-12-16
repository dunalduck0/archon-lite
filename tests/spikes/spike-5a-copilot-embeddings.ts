/**
 * Disposable human-executed `--live` validation spike (Go/No-Go Item 5a):
 * Probes either:
 *   (a) Default Copilot embeddings endpoint `POST https://api.github.com/embeddings`
 *       (`model: "metis-1024-I16-Binary"`, `X-GitHub-Api-Version: 2025-05-01`,
 *       optional `inputType: "query" | "document"`, wire schema `inputs`/`model`/`embeddings[].embedding`)
 *       using a real GitHub App `ghu_*` acting-user token, OR
 *   (b) Optional plain-`fetch` OpenAI-compatible / Azure OpenAI 1024-dim override
 *       authenticated via `LinuxSecretKeyProvider.getEmbeddingFallbackApiKey()` (zero `@azure/*` SDKs).
 *
 * Excluded from `test:integration` and `npm run gate`. Never runs without `--live`.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  EmbeddingProviderError,
  EmbeddingValidationError,
  LinuxSecretKeyProvider,
  redactSensitive,
} from '../../src/shared/index.js';

export interface EmbeddingProbeSummary {
  readonly mode: 'copilot' | 'openai_compatible';
  readonly model: string;
  readonly dimensions: number;
  readonly l2Norm: number;
  readonly inputTypeTested?: 'query' | 'document';
}

export function validateVector1024(vector: unknown): {
  readonly dimensions: number;
  readonly l2Norm: number;
} {
  if (!Array.isArray(vector) || vector.length !== 1024) {
    throw new EmbeddingValidationError(
      `Expected 1024-dim embedding vector, got ${Array.isArray(vector) ? vector.length : typeof vector}.`,
    );
  }
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) {
    const val = vector[i];
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new EmbeddingValidationError(`Vector contains non-finite value at index ${i}.`);
    }
    sumSq += val * val;
  }
  const l2Norm = Math.sqrt(sumSq);
  if (l2Norm === 0) {
    throw new EmbeddingValidationError('Received zero-norm embedding vector.');
  }
  return { dimensions: vector.length, l2Norm };
}

export function assertHttpsProbeEndpoint(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new EmbeddingValidationError('Live embedding override URL is not a valid URL.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new EmbeddingValidationError('Live embedding override URL must not embed credentials.');
  }
  if (parsed.protocol !== 'https:') {
    throw new EmbeddingValidationError(
      'Live embedding override URL must use https:// (refusing to transmit API key over plaintext HTTP).',
    );
  }
  return parsed.toString();
}

export async function probeCopilotEmbeddings(
  ghuToken: string,
  inputType: 'query' | 'document' = 'query',
): Promise<EmbeddingProbeSummary> {
  const response = await fetch('https://api.github.com/embeddings', {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${ghuToken}`,
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2025-05-01',
      'User-Agent': 'archon-lite-spike-5a/0.1.0',
    },
    body: JSON.stringify({
      model: 'metis-1024-I16-Binary',
      inputs: ['Archon-Lite local pgvector RRF hybrid search verification probe'],
      inputType,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const body = redactSensitive(await response.text()).redacted;
    throw new EmbeddingProviderError(
      `Copilot embeddings probe failed with HTTP ${response.status}: ${body.slice(0, 300)}`,
    );
  }

  const parsed = (await response.json()) as {
    readonly embeddings?: ReadonlyArray<{ readonly embedding?: unknown }>;
  };
  const firstVector = parsed.embeddings?.[0]?.embedding;
  const stats = validateVector1024(firstVector);

  return {
    mode: 'copilot',
    model: 'metis-1024-I16-Binary',
    dimensions: stats.dimensions,
    l2Norm: stats.l2Norm,
    inputTypeTested: inputType,
  };
}

export async function probeOpenAiCompatibleOverride(options: {
  readonly url: string;
  readonly model: string;
  readonly apiKey: string;
}): Promise<EmbeddingProbeSummary> {
  const safeUrl = assertHttpsProbeEndpoint(options.url);
  const response = await fetch(safeUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': 'archon-lite-spike-5a/0.1.0',
    },
    body: JSON.stringify({
      model: options.model,
      input: ['Archon-Lite plain-fetch 1024-dim embedding override verification probe'],
      dimensions: 1024,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const body = redactSensitive(await response.text()).redacted;
    throw new EmbeddingProviderError(
      `Fallback embeddings probe failed with HTTP ${response.status}: ${body.slice(0, 300)}`,
    );
  }

  const parsed = (await response.json()) as {
    readonly data?: ReadonlyArray<{ readonly embedding?: unknown }>;
  };
  const firstVector = parsed.data?.[0]?.embedding;
  const stats = validateVector1024(firstVector);

  return {
    mode: 'openai_compatible',
    model: options.model,
    dimensions: stats.dimensions,
    l2Norm: stats.l2Norm,
  };
}

async function main(): Promise<void> {
  if (!process.argv.includes('--live')) {
    console.log(
      'Spike 5a is a human-executed --live probe. Re-run with `--live` (and SPIKE_GHU_TOKEN, or `--override` with EMBEDDING_FALLBACK_URL, EMBEDDING_FALLBACK_MODEL, and CREDENTIALS_DIRECTORY/ARCHON_KEYFILE_PATH).',
    );
    return;
  }

  if (process.argv.includes('--override')) {
    const rawUrl = process.env.EMBEDDING_FALLBACK_URL?.trim() ?? '';
    const model = process.env.EMBEDDING_FALLBACK_MODEL?.trim() ?? '';
    if (!rawUrl || !model) {
      console.error('Missing EMBEDDING_FALLBACK_URL or EMBEDDING_FALLBACK_MODEL.');
      process.exit(1);
    }
    const url = assertHttpsProbeEndpoint(rawUrl);
    const provider = new LinuxSecretKeyProvider({
      ...(process.env.CREDENTIALS_DIRECTORY
        ? { credentialsDirectory: process.env.CREDENTIALS_DIRECTORY }
        : {}),
      ...(process.env.ARCHON_KEYFILE_PATH
        ? { keyfilePath: process.env.ARCHON_KEYFILE_PATH }
        : {}),
      allowAdminBootstrap: false,
    });
    const apiKey = await provider.getEmbeddingFallbackApiKey({ required: true });
    const summary = await probeOpenAiCompatibleOverride({ url, model, apiKey: apiKey! });
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const ghuToken = process.env.SPIKE_GHU_TOKEN?.trim() ?? '';
  if (!ghuToken) {
    console.error('Missing required SPIKE_GHU_TOKEN (GitHub App ghu_* acting-user token).');
    process.exit(1);
  }
  const querySummary = await probeCopilotEmbeddings(ghuToken, 'query');
  const docSummary = await probeCopilotEmbeddings(ghuToken, 'document');
  console.log(JSON.stringify({ querySummary, docSummary }, null, 2));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  main().catch((err: unknown) => {
    const safe = redactSensitive(err instanceof Error ? err.message : String(err)).redacted;
    console.error(`Spike 5a failed: ${safe}`);
    process.exit(1);
  });
}
