/** Provider presets mirrored from the Vinkius app (its model table
 *  and provider key-guide table). The web app stays the source of truth; this table is the
 *  plugin's read-only copy so settings can offer the same choices without a server round trip.
 *
 *  Logo URLs point at the assets the Vinkius app serves from `cloud.vinkius.com/providers/`,
 *  verified live: image content types confirmed per file; `mistral`, `perplexity` and
 *  `minimax` ship SVG, the rest PNG; there is no logo for `openai-compatible` (the app
 *  draws a globe instead), and `custom.png` is an SPA fallback, not an image. */

/* These lists feed the ByokProviderKind and ByokApiFormat types below. Their
 * values are never imported, but the export is what keeps the linter from
 * calling them dead (used only as a type); the check is not ours to disable.
 * Dropping the export was tested: it brings the warning back. */
export const BYOK_PROVIDER_KINDS = [
  'openai',
  'anthropic',
  'google',
  'openai-compatible',
  'ollama',
  'openrouter',
  'groq',
  'deepseek',
  'mistral',
  'xai',
  'aws-bedrock',
  'perplexity',
  'qwen',
  'moonshot',
  'zai',
  'minimax',
  'huggingface',
  'requesty',
  'together',
  'fireworks',
] as const;

export type ByokProviderKind = (typeof BYOK_PROVIDER_KINDS)[number];

export const BYOK_API_FORMATS = ['openai-responses', 'openai-chat-completions', 'anthropic-messages'] as const;

export type ByokApiFormat = (typeof BYOK_API_FORMATS)[number];

export interface ByokProviderPreset {
  kind: ByokProviderKind;
  /** Display name suggested in forms; editable. */
  label: string;
  /** Prefilled base URL; '' when the user supplies their own endpoint. */
  defaultBaseUrl: string;
  apiFormats: readonly ByokApiFormat[];
  defaultApiFormat: ByokApiFormat;
  /** Providers that cannot run without an API key. */
  requiresCredential: boolean;
  /** Console page where the provider issues keys; '' when there is no key to create. */
  keyUrl: string;
  brandColor: string;
  /** 'light': light ink on the brand tile; 'dark': dark ink on a bright tile. */
  brandForeground: 'light' | 'dark';
  /** Brand logo URL; null when the app shows a globe for the kind. */
  logoUrl: string | null;
  /** Dark-theme variant of the logo; null when the app has no dark asset. */
  logoDarkUrl: string | null;
}

const LOGO_BASE = 'https://cloud.vinkius.com/providers/';

/** Ink for tiles, following the app's PROVIDER_BRAND_INK pair. */
export function tileInk(brandForeground: 'light' | 'dark'): string {
  return brandForeground === 'light' ? '#ffffff' : '#1f2328';
}

export const BYOK_PROVIDER_PRESETS: ByokProviderPreset[] = [
  {
    kind: 'openai-compatible',
    label: 'Custom',
    defaultBaseUrl: '',
    apiFormats: ['openai-chat-completions', 'openai-responses', 'anthropic-messages'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: false,
    keyUrl: '',
    brandColor: '#6b7280',
    brandForeground: 'light',
    logoUrl: null,
    logoDarkUrl: null,
  },
  {
    kind: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    apiFormats: ['openai-responses', 'openai-chat-completions'],
    defaultApiFormat: 'openai-responses',
    requiresCredential: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    brandColor: '#10a37f',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}openai.png`,
    logoDarkUrl: `${LOGO_BASE}dark/openai.png`,
  },
  {
    kind: 'anthropic',
    label: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    apiFormats: ['anthropic-messages'],
    defaultApiFormat: 'anthropic-messages',
    requiresCredential: true,
    keyUrl: 'https://platform.claude.com/settings/keys',
    brandColor: '#cc785c',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}anthropic.png`,
    logoDarkUrl: `${LOGO_BASE}dark/anthropic.png`,
  },
  {
    kind: 'google',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://aistudio.google.com/app/apikey',
    brandColor: '#4285f4',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}google.png`,
    logoDarkUrl: `${LOGO_BASE}dark/google.png`,
  },
  {
    kind: 'ollama',
    label: 'Ollama',
    defaultBaseUrl: 'https://ollama.com',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: false,
    keyUrl: 'https://ollama.com/download',
    brandColor: '#0d0d0d',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}ollama.png`,
    logoDarkUrl: `${LOGO_BASE}dark/ollama.png`,
  },
  {
    kind: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://openrouter.ai/settings/keys',
    brandColor: '#191927',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}openrouter.png`,
    logoDarkUrl: null,
  },
  {
    kind: 'groq',
    label: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://console.groq.com/keys',
    brandColor: '#f43e01',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}groq.png`,
    logoDarkUrl: `${LOGO_BASE}dark/groq.png`,
  },
  {
    kind: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    brandColor: '#4d6bfe',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}deepseek.png`,
    logoDarkUrl: `${LOGO_BASE}dark/deepseek.png`,
  },
  {
    kind: 'mistral',
    label: 'Mistral AI',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://console.mistral.ai/api-keys',
    brandColor: '#fa520f',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}mistral.svg`,
    logoDarkUrl: `${LOGO_BASE}dark/mistral.svg`,
  },
  {
    kind: 'xai',
    label: 'xAI',
    defaultBaseUrl: 'https://api.x.ai/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://console.x.ai/team/default/api-keys',
    brandColor: '#000000',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}xai.png`,
    logoDarkUrl: `${LOGO_BASE}dark/xai.png`,
  },
  {
    kind: 'aws-bedrock',
    label: 'AWS Bedrock',
    defaultBaseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://console.aws.amazon.com/bedrock',
    brandColor: '#ff9900',
    brandForeground: 'dark',
    logoUrl: `${LOGO_BASE}aws-bedrock.png`,
    logoDarkUrl: null,
  },
  {
    kind: 'perplexity',
    label: 'Perplexity',
    defaultBaseUrl: 'https://api.perplexity.ai',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://console.perplexity.ai',
    brandColor: '#20808d',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}perplexity.svg`,
    logoDarkUrl: null,
  },
  {
    kind: 'qwen',
    label: 'Alibaba Qwen',
    defaultBaseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key',
    brandColor: '#6236ff',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}qwen.png`,
    logoDarkUrl: `${LOGO_BASE}dark/qwen.png`,
  },
  {
    kind: 'moonshot',
    label: 'Kimi (Moonshot)',
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://platform.kimi.ai/console',
    brandColor: '#16161a',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}moonshot.png`,
    logoDarkUrl: `${LOGO_BASE}dark/moonshot.png`,
  },
  {
    kind: 'zai',
    label: 'Z.ai',
    defaultBaseUrl: 'https://api.z.ai/api/paas/v4',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
    brandColor: '#17171b',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}zai.png`,
    logoDarkUrl: `${LOGO_BASE}dark/zai.png`,
  },
  {
    kind: 'minimax',
    label: 'MiniMax MiMo',
    defaultBaseUrl: 'https://api.minimax.io/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://platform.minimax.io',
    brandColor: '#0d0d0d',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}minimax.svg`,
    logoDarkUrl: `${LOGO_BASE}dark/minimax.svg`,
  },
  {
    kind: 'huggingface',
    label: 'Hugging Face',
    defaultBaseUrl: 'https://router.huggingface.co/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://huggingface.co/settings/tokens',
    brandColor: '#ffd21e',
    brandForeground: 'dark',
    logoUrl: `${LOGO_BASE}huggingface.png`,
    logoDarkUrl: `${LOGO_BASE}dark/huggingface.png`,
  },
  {
    kind: 'requesty',
    label: 'Requesty',
    defaultBaseUrl: 'https://router.requesty.ai/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://app.requesty.ai',
    brandColor: '#6366f1',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}requesty.png`,
    logoDarkUrl: null,
  },
  {
    kind: 'together',
    label: 'Together AI',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://api.together.ai/settings/projects/~current/api-keys',
    brandColor: '#0f172a',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}together.png`,
    logoDarkUrl: null,
  },
  {
    kind: 'fireworks',
    label: 'Fireworks AI',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    apiFormats: ['openai-chat-completions'],
    defaultApiFormat: 'openai-chat-completions',
    requiresCredential: true,
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    brandColor: '#ff6b35',
    brandForeground: 'light',
    logoUrl: `${LOGO_BASE}fireworks.png`,
    logoDarkUrl: null,
  },
];

export function findPreset(kind: string): ByokProviderPreset | null {
  const found = BYOK_PROVIDER_PRESETS.find((preset) => preset.kind === kind);
  return found ?? null;
}

/** The context window choices the Vinkius app offers (model.ts MODEL_CONTEXT_WINDOW_OPTIONS). */
export const MODEL_CONTEXT_WINDOW_OPTIONS = [
  { label: '4K', tokens: 4_096 },
  { label: '8K', tokens: 8_192 },
  { label: '16K', tokens: 16_384 },
  { label: '32K', tokens: 32_768 },
  { label: '64K', tokens: 65_536 },
  { label: '128K', tokens: 131_072 },
  { label: '256K', tokens: 262_144 },
  { label: '512K', tokens: 524_288 },
  { label: '1M', tokens: 1_048_576 },
] as const;

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 1_048_576;

export function isContextWindowTokens(value: number): boolean {
  return MODEL_CONTEXT_WINDOW_OPTIONS.some((option) => option.tokens === value);
}