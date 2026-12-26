// The one place where a chat request meets credentials and a provider.
// Electron-free so the exact production path can be tested with mock servers.
import { localChat, sharedChat, testConnection } from '../ai-service';
import { createProviderRegistry, dispatchChat, normalizeMode, type ChatRequest } from './connection-manager';
import { callPersonalProviderChat, discoverPersonalModels, PERSONAL_PROVIDERS, type PersonalProviderId } from './personal-providers';

export type CredentialReader = (slot: string) => Promise<string>;
export type InstallationIdReader = () => Promise<string>;

export function personalBaseUrl(cfg: any, pid: PersonalProviderId): string | undefined {
  return cfg.baseUrlsByProvider?.[pid]
    || (pid === 'openai' ? cfg.externalBaseUrl : pid === 'gemini' ? cfg.geminiBaseUrl : pid === 'openrouter' ? cfg.openrouterBaseUrl : undefined)
    || undefined;
}

/** Route one chat request by the persisted mode. Never crosses modes. */
export function routeChat(
  cfg: any,
  request: ChatRequest,
  env: { credential: CredentialReader; installationId: InstallationIdReader },
) {
  const registry = createProviderRegistry({
    local: (route, req) => localChat(cfg, req.messages, req.tools, route.model, env.credential, req.abortSignal, req.onDelta),
    shared: (route, req) => sharedChat(cfg, req.messages, req.tools, route.model, route.provider, env.credential, env.installationId, (req.tier as any) || 'coding', req.abortSignal, req.onDelta),
    personal: async (route, req) => {
      const desc = PERSONAL_PROVIDERS[route.provider];
      const key = await env.credential(desc.keySlot);
      return callPersonalProviderChat({
        id: route.provider, key, customUrl: personalBaseUrl(cfg, route.provider), model: route.model,
        messages: req.messages, tools: req.tools, abortSignal: req.abortSignal, onDelta: req.onDelta,
      });
    },
  });
  return dispatchChat(registry, cfg, request);
}

/**
 * Test Connection for the PERSISTED active mode: exactly the configuration that
 * a chat request will use. The result says which mode and provider it checked.
 */
export async function testActiveConnection(
  cfg: any,
  env: { credential: CredentialReader; installationId: InstallationIdReader },
) {
  const mode = normalizeMode(cfg);
  if (mode === 'personal') {
    const pid = (PERSONAL_PROVIDERS[cfg.personalProvider as PersonalProviderId] ? cfg.personalProvider : 'gemini') as PersonalProviderId;
    const key = await env.credential(PERSONAL_PROVIDERS[pid].keySlot);
    const res = await discoverPersonalModels(pid, key, personalBaseUrl(cfg, pid));
    return { ...res, metadata: {}, providers: {}, mode, provider: pid };
  }
  const res = await testConnection(cfg, env.credential, env.installationId);
  return { ...res, discoverySupported: true, mode, provider: mode === 'local' ? 'freellm' : 'shared' };
}
