// Claude API prices in USD per million tokens (Anthropic first-party rates).
// Update here if prices change; usage logging and the monthly cap both use this table.
export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-6': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  // Haiku 5.5: rate for prompts up to 100K tokens (this app's prompts are far smaller).
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

const FALLBACK_PRICE = { input: 8, output: 40, cacheRead: 0.2 }; // conservative: most expensive tier

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export function costUsd(model: string, u: TokenUsage): number {
  const p = PRICES[model] ?? FALLBACK_PRICE;
  const cacheWrite = (u.cache_creation_input_tokens ?? 0) * p.input * 1.25;
  return (
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      cacheWrite) /
    1_000_000
  );
}
