/**
 * Multi-Provider LLM Manufacturer Registry
 * Defines all supported LLM manufacturers (NVIDIA NIM, Gemini, OpenAI, Anthropic,
 * DeepSeek, Groq, Mistral, xAI, OpenRouter, Together, Fireworks, Cerebras, Cohere,
 * Perplexity, Qwen/DashScope, Moonshot, and Custom OpenAI-compatible HTTPS endpoints),
 * plus strict SSRF validation for operator-supplied custom base URLs.
 */

export type LlmProviderId =
  | 'nvidia'
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'deepseek'
  | 'groq'
  | 'mistral'
  | 'xai'
  | 'openrouter'
  | 'together'
  | 'fireworks'
  | 'cerebras'
  | 'cohere'
  | 'perplexity'
  | 'qwen'
  | 'moonshot'
  | 'custom';

export type LlmProtocol = 'nvidia' | 'gemini' | 'openai-compatible' | 'anthropic';

export interface LlmProviderSpec {
  id: LlmProviderId;
  label: string;
  shortLabel: string;
  protocol: LlmProtocol;
  defaultBaseUrl: string;
  defaultModel: string;
  models: string[];
  keyPlaceholder: string;
  envKeys: string[];
  docsUrl: string;
  supportsGuidedJson: boolean;
  notes?: string;
}

export const LLM_PROVIDER_CATALOG: readonly LlmProviderSpec[] = [
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    shortLabel: 'NVIDIA',
    protocol: 'nvidia',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'poolside/laguna-xs-2.1',
    models: [
      'poolside/laguna-xs-2.1',
      'meta/llama-3.3-70b-instruct',
      'deepseek-ai/deepseek-r1',
      'qwen/qwen2.5-coder-32b-instruct',
      'mistralai/codestral-22b-instruct-v0.1',
      'nvidia/llama-3.1-nemotron-70b-instruct',
    ],
    keyPlaceholder: 'nvapi-...',
    envKeys: ['NVIDIA_API_KEY', 'NVIDIA_KEY'],
    docsUrl: 'https://build.nvidia.com',
    supportsGuidedJson: true,
    notes: 'Multi-model endpoint with automatic fallback rotation.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    shortLabel: 'Gemini',
    protocol: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    models: [
      'gemini-2.5-flash',
      'gemini-2.5-pro',
      'gemini-2.0-flash',
      'gemini-2.0-flash-lite',
    ],
    keyPlaceholder: 'AIza...',
    envKeys: ['GEMINI_API_KEY', 'NEXT_PUBLIC_GEMINI_API_KEY'],
    docsUrl: 'https://aistudio.google.com/apikey',
    supportsGuidedJson: true,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini', 'o3-mini', 'o4-mini'],
    keyPlaceholder: 'sk-proj-...',
    envKeys: ['OPENAI_API_KEY'],
    docsUrl: 'https://platform.openai.com/api-keys',
    supportsGuidedJson: true,
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    shortLabel: 'Anthropic',
    protocol: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    models: [
      'claude-sonnet-4-20250514',
      'claude-opus-4-20250514',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-haiku-20241022',
    ],
    keyPlaceholder: 'sk-ant-...',
    envKeys: ['ANTHROPIC_API_KEY'],
    docsUrl: 'https://console.anthropic.com/settings/keys',
    supportsGuidedJson: false,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyPlaceholder: 'sk-...',
    envKeys: ['DEEPSEEK_API_KEY'],
    docsUrl: 'https://platform.deepseek.com/api_keys',
    supportsGuidedJson: true,
  },
  {
    id: 'groq',
    label: 'Groq Cloud',
    shortLabel: 'Groq',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    models: [
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'qwen-qwq-32b',
      'deepseek-r1-distill-llama-70b',
    ],
    keyPlaceholder: 'gsk_...',
    envKeys: ['GROQ_API_KEY'],
    docsUrl: 'https://console.groq.com/keys',
    supportsGuidedJson: true,
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    shortLabel: 'Mistral',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'codestral-latest',
    models: [
      'codestral-latest',
      'mistral-large-latest',
      'mistral-medium-latest',
      'mistral-small-latest',
    ],
    keyPlaceholder: 'Mistral API key...',
    envKeys: ['MISTRAL_API_KEY'],
    docsUrl: 'https://console.mistral.ai/api-keys',
    supportsGuidedJson: true,
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    shortLabel: 'xAI',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3',
    models: ['grok-3', 'grok-3-mini', 'grok-2-latest'],
    keyPlaceholder: 'xai-...',
    envKeys: ['XAI_API_KEY'],
    docsUrl: 'https://console.x.ai',
    supportsGuidedJson: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OpenRouter',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    models: [
      'anthropic/claude-sonnet-4',
      'openai/gpt-4.1',
      'deepseek/deepseek-r1',
      'google/gemini-2.5-pro-preview',
      'qwen/qwen-2.5-coder-32b-instruct',
    ],
    keyPlaceholder: 'sk-or-v1-...',
    envKeys: ['OPENROUTER_API_KEY'],
    docsUrl: 'https://openrouter.ai/keys',
    supportsGuidedJson: true,
  },
  {
    id: 'together',
    label: 'Together AI',
    shortLabel: 'Together',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    models: [
      'meta-llama/Llama-3.3-70B-Instruct-Turbo',
      'Qwen/Qwen2.5-Coder-32B-Instruct',
      'deepseek-ai/DeepSeek-R1',
    ],
    keyPlaceholder: 'Together API key...',
    envKeys: ['TOGETHER_API_KEY'],
    docsUrl: 'https://api.together.xyz/settings/api-keys',
    supportsGuidedJson: true,
  },
  {
    id: 'fireworks',
    label: 'Fireworks AI',
    shortLabel: 'Fireworks',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
    models: [
      'accounts/fireworks/models/llama-v3p3-70b-instruct',
      'accounts/fireworks/models/deepseek-r1',
      'accounts/fireworks/models/qwen2p5-coder-32b-instruct',
    ],
    keyPlaceholder: 'fw_...',
    envKeys: ['FIREWORKS_API_KEY'],
    docsUrl: 'https://fireworks.ai/account/api-keys',
    supportsGuidedJson: true,
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    shortLabel: 'Cerebras',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'llama-3.3-70b',
    models: ['llama-3.3-70b', 'llama3.1-8b', 'qwen-3-32b'],
    keyPlaceholder: 'csk-...',
    envKeys: ['CEREBRAS_API_KEY'],
    docsUrl: 'https://cloud.cerebras.ai',
    supportsGuidedJson: true,
  },
  {
    id: 'cohere',
    label: 'Cohere',
    shortLabel: 'Cohere',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.cohere.ai/compatibility/v1',
    defaultModel: 'command-a-03-2025',
    models: ['command-a-03-2025', 'command-r-plus-08-2024', 'command-r-08-2024'],
    keyPlaceholder: 'Cohere API key...',
    envKeys: ['COHERE_API_KEY'],
    docsUrl: 'https://dashboard.cohere.com/api-keys',
    supportsGuidedJson: true,
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    shortLabel: 'Perplexity',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.perplexity.ai',
    defaultModel: 'sonar-pro',
    models: ['sonar-pro', 'sonar', 'sonar-reasoning-pro'],
    keyPlaceholder: 'pplx-...',
    envKeys: ['PERPLEXITY_API_KEY'],
    docsUrl: 'https://www.perplexity.ai/settings/api',
    supportsGuidedJson: false,
  },
  {
    id: 'qwen',
    label: 'Alibaba Qwen (DashScope)',
    shortLabel: 'Qwen',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-max',
    models: ['qwen-max', 'qwen-plus', 'qwen2.5-coder-32b-instruct', 'qwq-plus'],
    keyPlaceholder: 'sk-...',
    envKeys: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
    docsUrl: 'https://bailian.console.alibabacloud.com',
    supportsGuidedJson: true,
  },
  {
    id: 'moonshot',
    label: 'Moonshot (Kimi)',
    shortLabel: 'Moonshot',
    protocol: 'openai-compatible',
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k2-0711-preview',
    models: ['kimi-k2-0711-preview', 'moonshot-v1-128k', 'moonshot-v1-32k'],
    keyPlaceholder: 'sk-...',
    envKeys: ['MOONSHOT_API_KEY'],
    docsUrl: 'https://platform.moonshot.ai',
    supportsGuidedJson: true,
  },
  {
    id: 'custom',
    label: 'Custom OpenAI-Compatible',
    shortLabel: 'Custom',
    protocol: 'openai-compatible',
    defaultBaseUrl: '',
    defaultModel: '',
    models: [],
    keyPlaceholder: 'API key for custom HTTPS endpoint...',
    envKeys: ['CUSTOM_LLM_API_KEY'],
    docsUrl: '',
    supportsGuidedJson: false,
    notes: 'Requires a public HTTPS base URL ending in /v1 (private/local hosts are blocked).',
  },
] as const;

export const EXTRA_LLM_PROVIDER_SPECS: readonly LlmProviderSpec[] = LLM_PROVIDER_CATALOG.filter(
  (p) => p.id !== 'nvidia' && p.id !== 'gemini'
);

export const LLM_PROVIDER_IDS: readonly LlmProviderId[] = LLM_PROVIDER_CATALOG.map((p) => p.id);

const PROVIDER_MAP: ReadonlyMap<string, LlmProviderSpec> = new Map(
  LLM_PROVIDER_CATALOG.map((spec) => [spec.id, spec])
);

export const VALID_LLM_MODEL_RE = /^[a-zA-Z0-9._:/@+-]{1,160}$/;

export function isValidLlmProviderId(value: unknown): value is LlmProviderId {
  return typeof value === 'string' && PROVIDER_MAP.has(value.trim().toLowerCase());
}

export function normalizeLlmProviderId(value: unknown): LlmProviderId | undefined {
  if (typeof value !== 'string') return undefined;
  const lower = value.trim().toLowerCase();
  return PROVIDER_MAP.has(lower) ? (lower as LlmProviderId) : undefined;
}

export function getProviderSpec(id: LlmProviderId): LlmProviderSpec {
  return PROVIDER_MAP.get(id) ?? LLM_PROVIDER_CATALOG[0];
}

export function sanitizeLlmModel(raw: unknown, maxLen = 160): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || !VALID_LLM_MODEL_RE.test(trimmed)) return undefined;
  return trimmed;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return true;

  // Block localhost and internal domains
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata' ||
    host === 'metadata.google.internal' ||
    host === 'kubernetes.default' ||
    !host.includes('.')
  ) {
    // Allow literal IPv6 check to fall through below only if it has ':'
    if (!host.includes(':')) return true;
  }

  // Literal IPv4
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return isBlockedIpv4(host);
  }

  // Numeric/hex/octal obfuscated IPv4 literals (e.g., 0x7f000001, 2130706433)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    return true;
  }

  // Literal IPv6
  if (host.includes(':')) {
    if (
      host === '::' ||
      host === '::1' ||
      /^fe[89ab][0-9a-f]?:/i.test(host) || // link-local fe80::/10
      /^f[cd][0-9a-f]{2}:/i.test(host) || // unique local fc00::/7
      /^::ffff:/i.test(host) // IPv4-mapped IPv6
    ) {
      return true;
    }
  }

  return false;
}

export interface SafeBaseUrlValidation {
  ok: boolean;
  normalized?: string;
  error?: string;
}

/**
 * Validates that a custom OpenAI-compatible endpoint base URL uses public HTTPS,
 * contains no credentials or control characters, and does not target private,
 * loopback, link-local, or cloud metadata addresses.
 */
export function validateSafeCustomBaseUrl(rawUrl: unknown): SafeBaseUrlValidation {
  if (typeof rawUrl !== 'string') {
    return { ok: false, error: 'Custom base URL must be a string.' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Custom base URL is required.' };
  }
  if (/[\r\n\0\s]/.test(trimmed) || trimmed.length > 300) {
    return { ok: false, error: 'Custom base URL contains invalid characters or exceeds 300 chars.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Custom base URL is not a valid URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Custom base URL must use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Custom base URL must not embed credentials.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Custom base URL must not include query strings or fragments.' };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { ok: false, error: 'Custom base URL host is not allowed (must be a public domain or IP).' };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, normalized: `${parsed.origin}${normalizedPath}` };
}
