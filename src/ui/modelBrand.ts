// Works out which company made a model from its id, so the picker and the chat can show
// the right mark. It only labels models the provider actually returned: it never adds models,
// and it never claims a model is available.
export type Brand = { id: string; label: string; mark?: string };

const RULES: [RegExp, Brand][] = [
  [/(^|[\/:_-])(meta-llama|llama)/i, { id: 'meta', label: 'Meta', mark: 'meta' }],
  [/(^|[\/:_-])(qwen|qwq)/i, { id: 'qwen', label: 'Qwen', mark: 'qwen' }],
  [/deepseek/i, { id: 'deepseek', label: 'DeepSeek', mark: 'deepseek' }],
  [/(mistral|mixtral|codestral|devstral|ministral|magistral)/i, { id: 'mistral', label: 'Mistral AI', mark: 'mistralai' }],
  [/(gemma|gemini)/i, { id: 'google', label: 'Google', mark: 'google' }],
  [/(nemotron|nvidia)/i, { id: 'nvidia', label: 'NVIDIA', mark: 'nvidia' }],
  [/gpt-oss|(^|[\/:])openai/i, { id: 'openai', label: 'OpenAI' }],
  [/(glm|zhipu|z-ai)/i, { id: 'zhipu', label: 'Z.ai (GLM)' }],
  [/(kimi|moonshot)/i, { id: 'moonshot', label: 'Moonshot AI' }],
  [/(phi-|microsoft)/i, { id: 'microsoft', label: 'Microsoft' }],
  [/(granite|ibm)/i, { id: 'ibm', label: 'IBM' }],
  [/(hermes|nousresearch)/i, { id: 'nous', label: 'Nous Research' }],
];

export function brandOf(model: string): Brand {
  const id = model.replace(/^(gemini|groq|openai|openrouter|nvidia|freellm|custom):/, '');
  for (const [re, brand] of RULES) if (re.test(id)) return brand;
  // Fall back to the hosting provider's mark when the model family is unknown.
  if (model.startsWith('gemini:')) return { id: 'google', label: 'Google', mark: 'google' };
  if (model.startsWith('nvidia:')) return { id: 'nvidia', label: 'NVIDIA', mark: 'nvidia' };
  if (model.startsWith('openai:')) return { id: 'openai', label: 'OpenAI' };
  return { id: 'other', label: 'Other' };
}

/** OpenRouter marks its no-cost variants with a ":free" suffix (or the "openrouter/free" router). */
export const isFreeModel = (model: string) => /:free$/i.test(model) || /(^|:)openrouter\/free$/i.test(model);
