// Connection manager: the single place that decides which AI route a request
// takes. Pure (no Electron imports) so it can be unit-tested.
//
// Modes
//   local    FreeLLM (or any OpenAI-compatible server) on this computer
//   shared   Spark Code hosted backend (guest/login auth, credentials server-side)
//   personal "Own key": the user's own Gemini/Groq/OpenAI/OpenRouter/custom key
//
// Rules enforced here:
//   * A request is routed by the ACTIVE mode only. A model id that belongs to
//     another mode is an error, never a silent reroute.
//   * Model ids are validated before they reach any network call.
//   * Fallbacks never cross a route (mode + provider).

export type ConnectionMode = 'local' | 'shared' | 'personal';
export type PersonalId = 'gemini' | 'groq' | 'openai' | 'freellm' | 'openrouter' | 'custom';

export const DEFAULT_LOCAL_URL = 'http://127.0.0.1:31415/v1';
export const SHARED_PREFIXES = ['gemini', 'nvidia', 'groq'] as const;
// Personal (own key) providers. FreeLLM is deliberately NOT one of them any
// more: it lives in Local mode so there is exactly one path to it.
export const OWN_KEY_PREFIXES = ['gemini', 'groq', 'openai', 'openrouter', 'custom'] as const;
const KNOWN_PREFIXES = ['gemini', 'nvidia', 'groq', 'openai', 'freellm', 'openrouter', 'custom', 'sparq'];

export class ConnectionError extends Error {
  readonly code: 'wrong_mode' | 'invalid_model' | 'provider_unavailable' | 'invalid_url';
  constructor(message: string, code: ConnectionError['code']) {
    super(message);
    this.name = 'ConnectionError';
    this.code = code;
  }
}

export const MODE_LABEL: Record<ConnectionMode, string> = {
  local: 'Local (FreeLLM)',
  shared: 'Shared AI',
  personal: 'Own key',
};

/** Normalises whatever is stored on disk into one of the three modes. */
export function normalizeMode(cfg: { mode?: unknown; personalProvider?: unknown } | null | undefined): ConnectionMode {
  const mode = cfg?.mode;
  if (mode === 'local') return 'local';
  if (mode === 'personal') return cfg?.personalProvider === 'freellm' ? 'local' : 'personal';
  return 'shared';
}

/** Model ids are opaque to us but must be sane before they hit a request. */
export function validateModelId(model: unknown): string {
  if (typeof model !== 'string') throw new ConnectionError('Model identifier must be text.', 'invalid_model');
  const id = model.trim();
  if (!id) throw new ConnectionError('No model selected.', 'invalid_model');
  if (id.length > 200 || !/^[A-Za-z0-9][\w.:/@+\-]*$/.test(id)) {
    throw new ConnectionError('The selected model identifier is not valid.', 'invalid_model');
  }
  return id;
}

function splitPrefix(id: string): { prefix: string; name: string } | null {
  const i = id.indexOf(':');
  if (i <= 0) return null;
  const prefix = id.slice(0, i).toLowerCase();
  if (!KNOWN_PREFIXES.includes(prefix)) return null;
  return { prefix, name: id.slice(i + 1) };
}

export type Route =
  | { mode: 'local'; routeKey: 'local'; model: string }
  | { mode: 'shared'; routeKey: string; model: string; provider: string }
  | { mode: 'personal'; routeKey: string; model: string; provider: PersonalId };

/**
 * Decide the route for `model` under the active mode. Throws ConnectionError
 * when the model belongs to a different mode. Never falls back silently.
 */
export function routeModel(mode: ConnectionMode, modelInput: unknown, opts: { personalProvider?: string; selectedProvider?: string } = {}): Route {
  const model = validateModelId(modelInput);
  const sp = splitPrefix(model);
  const wrong = (belongsTo: string) =>
    new ConnectionError(
      `Model "${model}" belongs to ${belongsTo}, but ${MODE_LABEL[mode]} is active. Switch the AI connection mode in Settings or pick a model from the current list. Spark Code does not switch automatically.`,
      'wrong_mode',
    );

  if (sp?.prefix === 'sparq') {
    throw new ConnectionError('SPARQ is not available yet.', 'provider_unavailable');
  }

  if (mode === 'local') {
    if (!sp || sp.prefix === 'freellm') {
      const name = sp ? sp.name : model;
      return { mode, routeKey: 'local', model: validateModelId(name || 'auto') };
    }
    // The local server is the authority for its own id space (FreeLLM can
    // expose ids such as "groq:llama-3"), so any other id is passed through
    // as-is and an unknown one becomes an honest "model unavailable" error.
    return { mode, routeKey: 'local', model };
  }

  if (mode === 'shared') {
    if (!sp) { const provider = opts.selectedProvider && SHARED_PREFIXES.includes(opts.selectedProvider as any) ? opts.selectedProvider : 'auto'; return { mode, routeKey: `shared:${provider}`, model, provider }; }
    if ((SHARED_PREFIXES as readonly string[]).includes(sp.prefix)) {
      return { mode, routeKey: `shared:${sp.prefix}`, model, provider: sp.prefix };
    }
    throw wrong(sp.prefix === 'freellm' ? 'Local mode' : `your own ${sp.prefix} key`);
  }

  // personal
  if (!sp) {
    const pid = (opts.personalProvider || 'gemini') as PersonalId;
    if (!(OWN_KEY_PREFIXES as readonly string[]).includes(pid)) throw wrong('Local mode');
    return { mode, routeKey: `personal:${pid}`, model, provider: pid };
  }
  if ((OWN_KEY_PREFIXES as readonly string[]).includes(sp.prefix)) {
    return { mode, routeKey: `personal:${sp.prefix}`, model, provider: sp.prefix as PersonalId };
  }
  throw wrong(sp.prefix === 'freellm' ? 'Local mode' : 'the Shared AI service');
}

/** Keep only fallback candidates that stay on the same route as the primary. */
export function sameRouteFallbacks(mode: ConnectionMode, primary: string, fallbacks: unknown, opts: { personalProvider?: string; selectedProvider?: string } = {}): string[] {
  if (!Array.isArray(fallbacks)) return [];
  let base: Route;
  try { base = routeModel(mode, primary, opts); } catch { return []; }
  const out: string[] = [];
  for (const item of fallbacks) {
    if (typeof item !== 'string' || item === primary || out.includes(item)) continue;
    try { if (routeModel(mode, item, opts).routeKey === base.routeKey) out.push(item); } catch { /* different route: dropped, never used */ }
  }
  return out;
}

/** Whether a model id from a model list may be offered in the active mode. */
export function modelBelongsToMode(mode: ConnectionMode, id: string, opts: { personalProvider?: string } = {}): boolean {
  if (id === 'auto' || id === 'auto:fast') return mode === 'local' || id === 'auto';
  if (mode === 'local') return true;
  try { routeModel(mode, id, opts); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------
// Common provider interface. The chat UI and agent loop only see ChatProvider;
// SPARQ later registers one more implementation without touching either.
// ---------------------------------------------------------------------------

export type ChatRequest = {
  messages: any[];
  tools: any[];
  model: string;
  tier?: string;
  abortSignal?: AbortSignal;
  onDelta?: (text: string) => void;
};

export interface ChatProvider {
  readonly id: string;
  readonly label: string;
  /** False for reserved integrations such as SPARQ. They are never selectable. */
  readonly available: boolean;
  chat(request: ChatRequest, route: Route): Promise<any>;
}

export type ProviderDeps = {
  local: (route: Extract<Route, { mode: 'local' }>, request: ChatRequest) => Promise<any>;
  shared: (route: Extract<Route, { mode: 'shared' }>, request: ChatRequest) => Promise<any>;
  personal: (route: Extract<Route, { mode: 'personal' }>, request: ChatRequest) => Promise<any>;
};

export function createProviderRegistry(deps: ProviderDeps): Record<string, ChatProvider> {
  return {
    local: { id: 'local', label: MODE_LABEL.local, available: true, chat: (r, route) => deps.local(route as any, r) },
    shared: { id: 'shared', label: MODE_LABEL.shared, available: true, chat: (r, route) => deps.shared(route as any, r) },
    personal: { id: 'personal', label: MODE_LABEL.personal, available: true, chat: (r, route) => deps.personal(route as any, r) },
    sparq: {
      id: 'sparq',
      label: 'SPARQ',
      available: false,
      async chat() { throw new ConnectionError('SPARQ is not available yet.', 'provider_unavailable'); },
    },
  };
}

/** Single entry point used by the agent loop. */
export async function dispatchChat(
  registry: Record<string, ChatProvider>,
  cfg: { mode?: unknown; personalProvider?: unknown; selectedProvider?: unknown },
  request: ChatRequest,
) {
  const mode = normalizeMode(cfg);
  const route = routeModel(mode, request.model, {
    personalProvider: typeof cfg.personalProvider === 'string' ? cfg.personalProvider : undefined,
    selectedProvider: typeof cfg.selectedProvider === 'string' ? cfg.selectedProvider : undefined,
  });
  const provider = registry[route.mode];
  if (!provider?.available) throw new ConnectionError(`${route.mode} provider is not available.`, 'provider_unavailable');
  return provider.chat({ ...request, model: route.model }, route);
}
