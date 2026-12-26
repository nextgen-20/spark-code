export type ProviderErrorKind =
  | 'auth'
  | 'model_unavailable'
  | 'quota'
  | 'rate_limit'
  | 'server'
  | 'network'
  | 'timeout'
  | 'bad_request'
  | 'aborted';

export class ProviderRequestError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status?: number;

  constructor(message: string, kind: ProviderErrorKind, retryable: boolean, status?: number) {
    super(message);
    this.name = 'ProviderRequestError';
    this.kind = kind;
    this.retryable = retryable;
    this.status = status;
  }
}

export function classifyProviderError(
  status: number,
  body: any,
  providerLabel: string,
  modelId?: string,
): ProviderRequestError {
  const code = String(body?.error?.code || body?.error?.type || '').toLowerCase();
  const rawMsg = String(body?.error?.message || '').trim();
  const lowerMsg = rawMsg.toLowerCase();

  // Google answers an invalid key with HTTP 400 "API key not valid", not 401.
  const invalidKey = /api[_ ]key (not valid|invalid)|api_key_invalid|invalid api key|incorrect api key/i.test(`${rawMsg} ${JSON.stringify(body?.error?.details || '')}`);
  if (status === 401 || status === 403 || (status === 400 && invalidKey)) {
    return new ProviderRequestError(
      `${providerLabel} authentication failed. Check your API key in Settings.`,
      'auth',
      true,
      status,
    );
  }
  if (status === 402 || /quota|insufficient_quota|billing|credits?/.test(code) || /quota|insufficient credits|billing/.test(lowerMsg)) {
    return new ProviderRequestError(
      `${providerLabel} quota or credits exhausted.`,
      'quota',
      true,
      status,
    );
  }
  if (status === 404 || /model_not_found|unknown_model/.test(code) || (status === 400 && /model.*not.*(found|available|supported)/.test(lowerMsg))) {
    return new ProviderRequestError(
      `Model "${modelId || 'selected'}" is unavailable on ${providerLabel}.`,
      'model_unavailable',
      true,
      status,
    );
  }
  if (status === 429) {
    return new ProviderRequestError(
      `${providerLabel} rate limit reached. Try again shortly.`,
      'rate_limit',
      true,
      status,
    );
  }
  if (status === 408 || status === 409 || status >= 500) {
    return new ProviderRequestError(
      `${providerLabel} is temporarily unavailable (HTTP ${status}).`,
      'server',
      true,
      status,
    );
  }
  return new ProviderRequestError(
    rawMsg ? `${providerLabel} rejected the request: ${rawMsg.slice(0, 160)}` : `${providerLabel} rejected the request.`,
    'bad_request',
    false,
    status,
  );
}

export function classifyNetworkError(
  error: any,
  providerLabel: string,
  userAborted = false,
  targetOrigin?: string,
): ProviderRequestError {
  if (userAborted) {
    return new ProviderRequestError('Task stopped by user.', 'aborted', false);
  }
  const code = String(error?.cause?.code || error?.code || '').trim();
  const target = targetOrigin ? ` (${targetOrigin})` : '';
  if (error?.name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') {
    return new ProviderRequestError(`${providerLabel}${target} timed out while connecting.`, 'timeout', true);
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new ProviderRequestError(`DNS lookup failed for ${providerLabel}${target} (${code}). Check the URL.`, 'network', true);
  }
  if (code === 'ECONNREFUSED') {
    return new ProviderRequestError(`Connection refused by ${providerLabel}${target} (${code}). Ensure the server is running.`, 'network', true);
  }
  if (/CERT|TLS|SSL/i.test(code) || /certificate|tls|ssl/i.test(String(error?.message || ''))) {
    return new ProviderRequestError(`TLS/SSL error connecting to ${providerLabel}${target}${code ? ` (${code})` : ''}.`, 'network', true);
  }
  return new ProviderRequestError(
    `Could not reach ${providerLabel}${target}${code ? ` (${code})` : ''}. Check your network connection or URL.`,
    'network',
    true,
  );
}

export type ProviderCandidate = {
  id: string;
  label: string;
};

export async function executeWithProviderFallback<T>(opts: {
  candidates: ProviderCandidate[];
  runCandidate: (candidate: ProviderCandidate) => Promise<T>;
  onFallback?: (from: ProviderCandidate, to: ProviderCandidate, reason: string) => void;
  abortSignal?: AbortSignal;
}): Promise<T> {
  const seen = new Set<string>();
  const unique = opts.candidates.filter(c => {
    if (!c.id || seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
  if (!unique.length) {
    throw new Error('No available AI model is configured.');
  }

  const failures: string[] = [];
  let lastError: any;

  for (let i = 0; i < unique.length; i++) {
    if (opts.abortSignal?.aborted) {
      throw new ProviderRequestError('Task stopped by user.', 'aborted', false);
    }
    const candidate = unique[i];
    if (i > 0) {
      opts.onFallback?.(unique[i - 1], candidate, failures[failures.length - 1] || 'Primary provider failed');
    }
    try {
      return await opts.runCandidate(candidate);
    } catch (error: any) {
      lastError = error;
      if (opts.abortSignal?.aborted || error?.kind === 'aborted') {
        throw error;
      }
      const msg = String(error?.message || error || 'Provider request failed.');
      failures.push(`${candidate.label}: ${msg}`);
      const retryable = error?.retryable === true;
      if (!retryable || i === unique.length - 1) {
        if (failures.length > 1) {
          throw new Error(`All configured providers failed:\n- ${failures.join('\n- ')}`);
        }
        throw error;
      }
    }
  }

  throw lastError || new Error('No available AI model is configured.');
}
