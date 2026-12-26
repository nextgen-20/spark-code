// Provider presentation helpers for the renderer. Model ids come from the existing
// provider integrations ("gemini:…", "groq:…", "openai:…", "openrouter:…", "nvidia:…",
// or a bare id from FreeLLM / the shared backend). Nothing here stores or reads keys.

export type ProviderGroup = { id: string; label: string; models: string[] };

const PREFIXES: [string, string][] = [
  ['gemini', 'Google AI Studio'],
  ['groq', 'Groq'],
  ['openai', 'OpenAI'],
  ['openrouter', 'OpenRouter'],
  ['nvidia', 'NVIDIA'],
  ['freellm', 'FreeLLM'],
  ['custom', 'Custom'],
];

export const providerOf = (model: string): { id: string; label: string } => {
  if (model === 'auto' || model === 'auto:fast') return { id: 'auto', label: 'Auto' };
  const prefix = model.includes(':') ? model.split(':')[0] : '';
  const hit = PREFIXES.find(([id]) => id === prefix);
  return hit ? { id: hit[0], label: hit[1] } : { id: 'freellm', label: 'FreeLLM' };
};

export const modelName = (model: string) =>
  model === 'auto' ? 'Auto' : model === 'auto:fast' ? 'Auto · Fast' : model.replace(/^(gemini|groq|openai|openrouter|nvidia|freellm|custom):/, '');

export function groupModels(models: string[]): ProviderGroup[] {
  const groups = new Map<string, ProviderGroup>();
  for (const m of models) {
    const p = providerOf(m);
    if (!groups.has(p.id)) groups.set(p.id, { id: p.id, label: p.label, models: [] });
    groups.get(p.id)!.models.push(m);
  }
  const order = ['auto', ...PREFIXES.map(([id]) => id)];
  return [...groups.values()].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

// Integration point for the future SPARQ local model.
// Intentionally NOT available: no model ids are listed and nothing can be selected.
// When SPARQ ships, add its provider prefix to PREFIXES, return its models from the
// main process like any other provider, and flip `available` to true.
export const SPARQ = { id: 'sparq', label: 'SPARQ (local)', available: false } as const;

export type ConnectionMode = 'local' | 'shared' | 'personal';
export const modeOf = (mode: unknown): ConnectionMode => (mode === 'local' ? 'local' : mode === 'personal' ? 'personal' : 'shared');
export const MODE_LABEL: Record<ConnectionMode, string> = { local: 'Local (FreeLLM)', shared: 'Shared AI', personal: 'Own key' };

/** Mirror of the main-process routing rule: can this model id be used in this mode? */
export function modelFitsMode(mode: ConnectionMode, id: string): boolean {
  if (!id || id === 'auto') return true;
  if (mode === 'local') return true;
  const prefix = id.includes(':') ? id.split(':')[0].toLowerCase() : '';
  if (!prefix) return true;
  if (mode === 'shared') return ['gemini', 'nvidia', 'groq'].includes(prefix);
  return ['gemini', 'groq', 'openai', 'openrouter', 'custom'].includes(prefix);
}
