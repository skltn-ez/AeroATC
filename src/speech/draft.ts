/**
 * Checks the tokens a partial already produced against a fresh decoder pass over the whole recording.
 * Returns the greedy tokens known so far and whether the sequence ended.
 */
export function checkDraft(
  logits: Float32Array,
  vocab: number,
  promptLength: number,
  draft: readonly number[],
  eos: number,
): { tokens: number[]; done: boolean } {
  const tokens: number[] = [];
  const predict = (k: number): number => {
    const row = (promptLength - 1 + k) * vocab;
    let best = 0;
    let score = -Infinity;
    for (let id = 0; id <= eos; id++) {
      const value = logits[row + id]!;
      if (value > score) {
        score = value;
        best = id;
      }
    }
    return best;
  };
  for (let k = 0; k < draft.length; k++) {
    const predicted = predict(k);
    if (predicted === eos) return { tokens, done: true };
    tokens.push(predicted);
    if (predicted !== draft[k]) return { tokens, done: false };
  }
  const next = predict(draft.length);
  if (next === eos) return { tokens, done: true };
  tokens.push(next);
  return { tokens, done: false };
}
