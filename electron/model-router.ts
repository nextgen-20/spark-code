import type { RoutingTier } from './agent-brain';

export type ModelMetadataEntry = {
  provider?: string;
  contextLength?: number | null;
  capabilities?: Record<string, boolean>;
};

const NON_CHAT_RE = /(tts|whisper|guard|orpheus|image|embedding|aqa|robotics|computer-use|deep-research)/i;
const FAST_RE = /(flash-lite|flash|20b|8b|7b|mini|nano|instant)/i;
const REASONING_RE = /(pro|120b|70b|qwen3|r1|thinking|reason)/i;
const CODING_RE = /(120b|70b|pro|coder|qwen|flash|gpt-oss)/i;
const failedModels = new Map<string, number>();

export function recordModelFailure(modelId: string, cooldownMs = 90_000) {
  if (modelId) failedModels.set(modelId, Date.now() + cooldownMs);
}

export function clearModelFailure(modelId: string) {
  if (modelId) failedModels.delete(modelId);
}

export function isModelOnCooldown(modelId: string, now = Date.now()): boolean {
  const until = failedModels.get(modelId) || 0;
  if (until <= now) {
    if (until) failedModels.delete(modelId);
    return false;
  }
  return true;
}

function scoreModel(id: string, tier: RoutingTier, meta?: ModelMetadataEntry): number {
  let score = 0;
  const lower = id.toLowerCase();
  if (meta?.capabilities?.tools) score += 25;
  if (meta?.capabilities?.text !== false) score += 10;
  if (tier === 'fast') {
    if (FAST_RE.test(lower)) score += 30;
    if (lower.startsWith('groq:')) score += 15;
    if (lower.startsWith('gemini:')) score += 10;
  } else if (tier === 'reasoning') {
    if (REASONING_RE.test(lower)) score += 30;
    if (lower.startsWith('gemini:') || lower.startsWith('groq:')) score += 10;
  } else {
    if (CODING_RE.test(lower)) score += 25;
    if (lower.startsWith('groq:openai/gpt-oss-120b')) score += 20;
    if (lower.startsWith('gemini:models/gemini-2.5-flash')) score += 15;
  }
  return score;
}

export function planModelCandidates(
  availableModels: string[],
  tier: RoutingTier,
  manualModel?: string,
  metadata: Record<string, ModelMetadataEntry> = {},
): string[] {
  const usable = availableModels.filter(id => id && !NON_CHAT_RE.test(id));
  const healthy = usable.filter(id => !isModelOnCooldown(id));
  const pool = healthy.length ? healthy : usable;
  const ranked = [...pool].sort((a, b) => scoreModel(b, tier, metadata[b]) - scoreModel(a, tier, metadata[a]));
  if (manualModel && manualModel !== 'auto') {
    const rest = ranked.filter(id => id !== manualModel);
    return [manualModel, ...rest].slice(0, 5);
  }
  return ranked.slice(0, 5);
}
