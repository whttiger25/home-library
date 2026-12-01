// Which Claude model handles each task. Defaults live here; the Settings screen can override
// any of them at runtime (stored in the settings table), so switching needs no redeploy.

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', note: 'most capable' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', note: 'about half the cost of Opus' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', note: 'fastest, about 1/40 the cost of Opus' },
] as const;
export type ModelId = (typeof MODELS)[number]['id'];
export const MODEL_IDS = MODELS.map((m) => m.id) as [ModelId, ...ModelId[]];

export const TASKS = [
  { id: 'read_shelf', label: 'Reading spines', default: 'claude-opus-5-5' },
  { id: 'layout', label: 'Finding shelves', default: 'claude-opus-5-5' },
  { id: 'identify_cover', label: 'Cover photos', default: 'claude-opus-5-5' },
  { id: 'classify', label: 'Classifying books', default: 'claude-haiku-5-5' },
  { id: 'parse_description', label: 'Understanding descriptions', default: 'claude-haiku-5-5' },
  { id: 'ask', label: 'Ask (plain-words search)', default: 'claude-haiku-5-5' },
  { id: 'plan', label: 'Reorganisation plans', default: 'claude-opus-5-5' },
] as const satisfies readonly { id: string; label: string; default: ModelId }[];
export type TaskId = (typeof TASKS)[number]['id'];
export const TASK_IDS = TASKS.map((t) => t.id) as [TaskId, ...TaskId[]];

export const settingKeyForTask = (task: TaskId) => `model.${task}`;

export function isModelId(v: unknown): v is ModelId {
  return typeof v === 'string' && (MODEL_IDS as string[]).includes(v);
}

/** Server-side refusal fallback is available on Opus 5.5 and Sonnet 5.5, not on Haiku 5.5. */
export function supportsServerFallback(model: string): boolean {
  return model === 'claude-opus-5-5' || model === 'claude-sonnet-5-5';
}

// ---------- spine-reading instructions ----------
// Two versions of the spine-reading prompt. "tight" asks for outlines round the visible spine
// only and not to list a book's own cover as another book. Scanning uses the one chosen in
// Settings (standard until switched); the comparison tool can run both side by side.

export const SPINE_PROMPTS = [
  { id: 'standard', label: 'Standard', short: '' },
  { id: 'tight', label: 'Tighter outlines', short: 'tight' },
] as const;
export type SpinePromptId = (typeof SPINE_PROMPTS)[number]['id'];
export const SPINE_PROMPT_SETTING = 'spine_prompt';

export function isSpinePromptId(v: unknown): v is SpinePromptId {
  return v === 'standard' || v === 'tight';
}

/** A comparison entry: a model, optionally with the tighter-outline instructions ("claude-opus-5-5+tight"). */
export function variantKey(model: ModelId, prompt: SpinePromptId = 'standard'): string {
  return prompt === 'standard' ? model : `${model}+${prompt}`;
}

export function parseVariant(v: string): { model: ModelId; prompt: SpinePromptId } | null {
  const [model, prompt = 'standard', ...rest] = v.split('+');
  if (rest.length || !isModelId(model) || !isSpinePromptId(prompt)) return null;
  return { model, prompt };
}

export function variantLabel(v: string, short = false): string {
  const p = parseVariant(v);
  if (!p) return v;
  const m = MODELS.find((x) => x.id === p.model)!.label;
  const name = short ? m.replace(/ [0-9.]+$/, '') : m;
  return p.prompt === 'standard' ? name : `${name} · ${short ? 'tight' : 'tighter outlines'}`;
}
