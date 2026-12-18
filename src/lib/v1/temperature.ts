/**
 * V1 Hallucination -> Prompt Temperature Coupling & Thermostat
 * Inspired by craighckby-stack/V1 `temperature.ts` stage-graded entropy control:
 * - Maps the UI Hallucination slider (0..100) into empirically safe LLM sampling temperatures
 *   so code/JSON stages never collapse into HTTP 400s or malformed JSON token salad.
 * - Couples CHAOTIC / OVERDRIVE regimes to structural framing directives instead of runaway logits.
 * - Supports stagnation-based adaptive temperature bumps in autonomous self-enhancement.
 */

export type PromptTemperatureStage =
  | 'propose'
  | 'chat'
  | 'debate'
  | 'orchestra'
  | 'impact'
  | 'synthesizer'
  | 'compile'
  | 'self-enhance';

export type HallucinationRegime = 'CONSERVATIVE' | 'ADAPTIVE' | 'CHAOTIC' | 'OVERDRIVE';

export const DEFAULT_HALLUCINATION_LEVEL = 50;

/** Evaluates normalizeHallucinationLevel cleanly within temperature.ts. */
export function normalizeHallucinationLevel(raw: unknown, fallback = DEFAULT_HALLUCINATION_LEVEL): number {
  let value: number = fallback;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    value = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      value = parsed;
    }
  }
  return Math.min(100, Math.max(0, value));
}

export function getHallucinationRegime(rawHallucination: unknown): HallucinationRegime {
  const level = normalizeHallucinationLevel(rawHallucination);
  if (level < 33) return 'CONSERVATIVE';
  if (level < 66) return 'ADAPTIVE';
  if (level < 85) return 'CHAOTIC';
  return 'OVERDRIVE';
}

/**
 * Calibrated temperature mapping per stage (0..100 -> safe [min..max]):
 * Keeps structured JSON / code stages within [0.10 .. 1.15] so NIM & Gemini 3.5 models
 * stay syntactically coherent, while chat/orchestra explore up to 1.30.
 */
export function hallucinationToTemperature(
  rawHallucination: unknown,
  options?: {
    stage?: PromptTemperatureStage;
    fallbackHallucination?: number;
  }
): number {
  const stage = options?.stage ?? 'propose';
  const level = normalizeHallucinationLevel(rawHallucination, options?.fallbackHallucination ?? DEFAULT_HALLUCINATION_LEVEL);
  const linear = level / 100;
  const ratio = linear <= 0.5 ? linear : 0.5 + Math.pow((linear - 0.5) * 2, 0.9) * 0.5;

  let min = 0.1;
  let max = 1.15;

  switch (stage) {
    case 'propose':
      min = 0.1;
      max = 1.15;
      break;
    case 'debate':
      min = 0.15;
      max = 1.15;
      break;
    case 'self-enhance':
      min = 0.15;
      max = 1.1;
      break;
    case 'orchestra':
    case 'chat':
      min = 0.15;
      max = 1.3;
      break;
    case 'impact':
    case 'synthesizer':
    case 'compile':
      min = 0.05;
      max = 0.85;
      break;
  }

  return Number((min + ratio * (max - min)).toFixed(2));
}

/**
 * Nucleus sampling (top_p) paired with the hallucination meter:
 * narrows tail probability at low hallucination and opens exploration up to 0.98 cleanly.
 */
export function hallucinationToTopP(
  rawHallucination: unknown,
  fallbackHallucination = DEFAULT_HALLUCINATION_LEVEL
): number {
  const level = normalizeHallucinationLevel(rawHallucination, fallbackHallucination);
  const ratio = level / 100;
  return Number((0.65 + ratio * 0.33).toFixed(2));
}

/**
 * Prompt-level entropy directive coupled to the Hallucination Meter so creative divergence
 * happens in architectural framing while keeping JSON & AST contracts strictly valid.
 */
export function buildHallucinationPromptDirective(
  rawHallucination: unknown,
  stage: PromptTemperatureStage = 'propose',
  fallbackHallucination = DEFAULT_HALLUCINATION_LEVEL
): string {
  const level = Math.round(normalizeHallucinationLevel(rawHallucination, fallbackHallucination));
  const regime = getHallucinationRegime(level);
  const temp = hallucinationToTemperature(level, { stage, fallbackHallucination });
  const topP = hallucinationToTopP(level, fallbackHallucination);

  if (regime === 'CONSERVATIVE') {
    return `[HALLUCINATION METER: ${level}% (${regime}) | T=${temp}, topP=${topP}]
Stay strictly grounded, deterministic, and minimal. Only apply targeted bug fixes or strict type-safety hardening with zero speculative churn.`;
  }
  if (regime === 'ADAPTIVE') {
    return `[HALLUCINATION METER: ${level}% (${regime}) | T=${temp}, topP=${topP}]
Balance factual precision with creative architectural improvements, cleaner abstractions, and robust edge-case handling.`;
  }
  if (regime === 'CHAOTIC') {
    return `[HALLUCINATION METER: ${level}% (${regime}) | T=${temp}, topP=${topP}]
HIGH-DIVERGENCE FRAMING: Break repetitive patterns. Propose bold structural refactorings, novel abstractions, and lateral solutions while keeping JSON syntax and exported contracts strictly valid.`;
  }
  return `[HALLUCINATION METER: ${level}% (${regime}) | T=${temp}, topP=${topP}]
OVERDRIVE EXPLORATION FRAMING: Challenge existing architecture fearlessly and explore unconventional cross-domain designs, while strictly preserving valid JSON output and deterministic AST/runtime safety.`;
}

/**
 * Stagnation thermostat for autonomous self-enhancement:
 * starts from calibrated temperature and raises entropy (+0.08 per consecutive no-op)
 * up to 1.20 while V1 gates enforce API contracts and safety invariants.
 */
export function getSelfEnhanceAdaptiveTemperature(
  rawHallucination: unknown,
  consecutiveNoOps = 0
): number {
  const baseTemp = hallucinationToTemperature(rawHallucination, {
    stage: 'self-enhance',
    fallbackHallucination: 50,
  });
  const bump = Math.max(0, Math.floor(consecutiveNoOps)) * 0.08;
  return Number(Math.min(1.2, baseTemp + bump).toFixed(2));
}
