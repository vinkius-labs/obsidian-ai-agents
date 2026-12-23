/** Per-provider API key guides, ported from the Vinkius app
 *  (the Vinkius web app + `en.json` keyGuide copy)
 *  so the plugin shows the same steps the web app does. */

export interface ByokKeyGuide {
  intro: string;
  /** The console path in the provider's dashboard, shown as a mono hint. */
  path: string;
  /** What the API key field expects ("what to paste"). */
  note: string;
  steps: string[];
  consoleUrl: string;
  keyUrl: string;
}

export const BYOK_KEY_GUIDES: Record<string, ByokKeyGuide> = {
  'openai-compatible': {
    intro: 'A custom OpenAI-compatible endpoint may or may not need a key. If your host (vLLM, LiteLLM, LM Studio, etc.) requires auth, paste that service\u2019s own token; otherwise leave the field empty.',
    path: 'Depends on your host',
    note: 'The API key your own OpenAI-compatible host requires, or empty if it has no auth.',
    steps: [
      'Find the key your specific OpenAI-compatible host expects.',
      'If it needs no auth (a bare local endpoint), leave the key empty.',
      'Point the Base URL at your host\u2019s /v1 endpoint.',
    ],
    consoleUrl: 'Your endpoint',
    keyUrl: '',
  },
  openai: {
    intro: 'OpenAI issues project or organization API keys from the dashboard. Create a standard API key and paste it here: requests are then sent as `Authorization: Bearer`.',
    path: 'Dashboard → API Keys → Create new secret key',
    note: 'The sk-… secret key you just created. It is sent as `Authorization: Bearer`.',
    steps: [
      'Sign in at platform.openai.com with your OpenAI account.',
      'Open the API Keys page: platform.openai.com/api-keys.',
      'Click "Create new secret key" and pick the organization or project.',
      'Copy the key (starts with sk-). It is shown only once. Store it now.',
    ],
    consoleUrl: 'https://platform.openai.com',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  anthropic: {
    intro: 'Anthropic API keys (Claude API keys) live in the Claude Console. Keys are scoped to a personal or service account and start with sk-ant-.',
    path: 'Claude Console → API Keys → Create key',
    note: 'The sk-ant-… key. The Anthropic Messages API sends it in the `x-api-key` header.',
    steps: [
      'Sign in to the Claude Console at platform.claude.com.',
      'Open the "API keys" page (Settings → Keys).',
      'Click "Create key", name it and set an expiration.',
      'Copy the key (starts with sk-ant-). It is shown only once.',
    ],
    consoleUrl: 'https://platform.claude.com',
    keyUrl: 'https://platform.claude.com/settings/keys',
  },
  google: {
    intro: 'Google Gemini API keys are created in Google AI Studio. One key covers all Gemini models and works against the OpenAI-compatible endpoint used here.',
    path: 'AI Studio → API keys → Create API key',
    note: 'The AIza… API key from AI Studio, used as a Bearer token.',
    steps: [
      'Sign in to Google AI Studio at aistudio.google.com.',
      'Open the "API keys" page.',
      'Click “Create API key” (or “Get API key”).',
      'Copy the key (starts with AIza).',
    ],
    consoleUrl: 'https://aistudio.google.com',
    keyUrl: 'https://aistudio.google.com/app/apikey',
  },
  xai: {
    intro: 'xAI issues API keys from the xAI Console. A single key unlocks the Grok models on the OpenAI-compatible endpoint.',
    path: 'Console → API Keys → Create key',
    note: 'The xAI API key, used as a Bearer token.',
    steps: [
      'Sign up or sign in at console.x.ai and load it with credits.',
      'Open the "API Keys" page.',
      'Create a new key and copy it, then export it as an environment variable.',
    ],
    consoleUrl: 'https://console.x.ai',
    keyUrl: 'https://console.x.ai/team/default/api-keys',
  },
  mistral: {
    intro: 'Mistral API keys live in Studio, the Mistral console. Create a key under your organization to run the Mistral and Codestral models.',
    path: 'Studio → API Keys → New key',
    note: 'The Mistral API key, used as a Bearer token.',
    steps: [
      'Open the Studio console at console.mistral.ai.',
      'Go to "API Keys".',
      'Select "New key", set a name and an expiration, then create it.',
      'Copy the key immediately. It is shown only once.',
    ],
    consoleUrl: 'https://console.mistral.ai',
    keyUrl: 'https://console.mistral.ai/api-keys',
  },
  'aws-bedrock': {
    intro: 'Amazon Bedrock accepts a bearer API key (generated in the Bedrock console) or classic AWS IAM credentials. The API key is the simplest path; you must also enable model access to the models you want to use.',
    path: 'Bedrock console → API keys → Generate',
    note: 'A Bedrock API key (bearer token) or an AWS IAM access key pair. Also enable per-model access in the Bedrock console.',
    steps: [
      'In the AWS Console, open the Bedrock console.',
      'Enable model access for the models you need.',
      'Under "API keys", generate a long-term key (or a short-term bearer token).',
      'Copy the key. It is passed as `Authorization: Bearer`.',
    ],
    consoleUrl: 'https://console.aws.amazon.com/bedrock',
    keyUrl: 'https://console.aws.amazon.com/bedrock',
  },
  perplexity: {
    intro: 'Perplexity issues API keys from its API Console, scoped to a project. One key covers the sonar models on the OpenAI-compatible endpoint.',
    path: 'API Console → API Keys → + Generate API Key',
    note: 'The pplx-… key, used as a Bearer token. The project needs API credits.',
    steps: [
      'Sign in at console.perplexity.ai and create or select a project.',
      'Open "API Keys".',
      'Click "+ Generate API Key" and copy it (starts with pplx-).',
      'Copy the key before leaving the page. It is shown only once.',
    ],
    consoleUrl: 'https://console.perplexity.ai',
    keyUrl: 'https://console.perplexity.ai',
  },
  openrouter: {
    intro: 'OpenRouter is a single gateway to many models. Create one API key in your OpenRouter account and route to any supported model through it.',
    path: 'OpenRouter → Settings → Keys → Create Key',
    note: 'The sk-or-… OpenRouter key, used as a Bearer token.',
    steps: [
      'Sign in at openrouter.ai.',
      'Open Settings → Keys.',
      'Click "Create Key", name it and copy it (starts with sk-or-).',
    ],
    consoleUrl: 'https://openrouter.ai',
    keyUrl: 'https://openrouter.ai/settings/keys',
  },
  groq: {
    intro: 'Groq issues API keys from the Groq Console. One key unlocks the fast LPU inference endpoints on the OpenAI-compatible path.',
    path: 'Groq Console → API Keys → Create API Key',
    note: 'The gsk_… key, used as a Bearer token.',
    steps: [
      'Sign in to the Groq Console at console.groq.com.',
      'Open "API Keys".',
      'Click "Create API Key", name it and copy it (starts with gsk_).',
    ],
    consoleUrl: 'https://console.groq.com',
    keyUrl: 'https://console.groq.com/keys',
  },
  deepseek: {
    intro: 'DeepSeek API keys are managed at platform.deepseek.com. One key covers DeepSeek chat and reasoner models.',
    path: 'DeepSeek Platform → API Keys → Create new key',
    note: 'The sk-… DeepSeek key, used as a Bearer token.',
    steps: [
      'Sign in to platform.deepseek.com.',
      'Open "API Keys".',
      'Click "Create new key", name it and copy it (starts with sk-).',
    ],
    consoleUrl: 'https://platform.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
  },
  qwen: {
    intro: 'Alibaba\u2019s Qwen (DashScope) keys are created in Model Studio. Use the Singapore (international) console for the dashscope-intl endpoint used here.',
    path: 'Model Studio → API Key → Create API Key',
    note: 'The sk-… / sk-ws… DashScope key, used as a Bearer token.',
    steps: [
      'Sign in to Alibaba Cloud Model Studio (international console).',
      'Open the "API Key" page (Settings → API Key).',
      'Click "Create API Key", choose a workspace and copy it.',
      'Copy the key immediately; it is shown only once (starts with sk- / sk-ws).',
    ],
    consoleUrl: 'https://modelstudio.console.alibabacloud.com',
    keyUrl: 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key',
  },
  moonshot: {
    intro: 'Moonshot\u2019s platform is now the Kimi Open Platform (platform.kimi.ai). Create your API key in its User Center to call the Kimi models on api.moonshot.ai.',
    path: 'Kimi Console (User Center) → API Keys',
    note: 'The Moonshot/Kimi API key, used as a Bearer token against api.moonshot.ai/v1.',
    steps: [
      'Register / sign in to the Kimi Open Platform at platform.kimi.ai.',
      'Open the User Center (console).',
      'Create a new API key and copy it.',
    ],
    consoleUrl: 'https://platform.kimi.ai/console',
    keyUrl: 'https://platform.kimi.ai/console',
  },
  zai: {
    intro: 'Z.ai (Zhipu BigModel) issues API keys from its open platform. Manage them on the API Keys page; the base URL here points at api.z.ai.',
    path: 'Z.ai → API Keys → Create',
    note: 'The Z.ai/Zhipu API key, used as a Bearer token against api.z.ai/api/paas/v4.',
    steps: [
      'Sign in at z.ai (Z.AI Open Platform).',
      'Open the "API Keys" page (manage-apikey/apikey-list).',
      'Create a new key and copy it.',
    ],
    consoleUrl: 'https://z.ai',
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
  },
  minimax: {
    intro: 'MiniMax (MiMo) issues API keys from the MiniMax platform after you register an account. One key covers the MiMo models on the OpenAI-compatible endpoint.',
    path: 'MiniMax Platform → API Keys',
    note: 'The MiniMax API key, used as a Bearer token.',
    steps: [
      'Register / sign in to the MiniMax platform at platform.minimax.io.',
      'Open the API-key management area of your account.',
      'Create a new key and copy it.',
    ],
    consoleUrl: 'https://platform.minimax.io',
    keyUrl: 'https://platform.minimax.io',
  },
  huggingface: {
    intro: 'Hugging Face issues access tokens that act as the API key for the HF inference router. A read token is enough to call models.',
    path: 'Hugging Face → Settings → Access Tokens → New token',
    note: 'The hf_… token, used as a Bearer token.',
    steps: [
      'Sign in at huggingface.co.',
      'Open Settings → Access Tokens.',
      'Click "Create new token", choose "Read" and copy it (starts with hf_).',
    ],
    consoleUrl: 'https://huggingface.co/settings/tokens',
    keyUrl: 'https://huggingface.co/settings/tokens',
  },
  requesty: {
    intro: 'Requesty is a unified, OpenAI-compatible gateway to 600+ models. Create one API key in the Requesty dashboard and route to many models through a single base URL.',
    path: 'Requesty dashboard → API Keys → Create',
    note: 'The Requesty API key, used as a Bearer token against router.requesty.ai/v1.',
    steps: [
      'Sign in to the Requesty dashboard at app.requesty.ai.',
      'Open "API Keys" and create a new key.',
      'Copy the key and add spend limits if you want a budget cap.',
    ],
    consoleUrl: 'https://app.requesty.ai',
    keyUrl: 'https://app.requesty.ai',
  },
  together: {
    intro: 'Together AI issues API keys from its console. One key covers the hosted open models on the OpenAI-compatible endpoint.',
    path: 'Together → API Keys → Create key',
    note: 'The Together API key, used as a Bearer token against api.together.ai/v1.',
    steps: [
      'Register / sign in at api.together.ai.',
      'Open your project\u2019s "API keys" page.',
      'Click "Create key", name it and copy the value.',
    ],
    consoleUrl: 'https://api.together.ai',
    keyUrl: 'https://api.together.ai/settings/projects/~current/api-keys',
  },
  fireworks: {
    intro: 'Fireworks AI issues API keys from its dashboard. One key covers the serverless inference endpoint used here.',
    path: 'Fireworks dashboard → API Keys → Create API key',
    note: 'The Fireworks API key, used as a Bearer token.',
    steps: [
      'Sign in to the Fireworks dashboard at app.fireworks.ai.',
      'Open Settings → Users → API Keys.',
      'Click "Create API key" and store it in a safe location.',
    ],
    consoleUrl: 'https://app.fireworks.ai',
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
  },
  ollama: {
    intro: 'Ollama runs on your own machine and needs no API key. Point the Base URL at your local runtime and leave the key field empty.',
    path: 'Local, no key needed',
    note: 'None: Ollama is local. Leave the API key field empty.',
    steps: [
      'Install Ollama from ollama.com/download.',
      'Start it: `ollama serve` (default port 11434).',
      'Pull a model: `ollama pull <model>`.',
      'Set Base URL to http://localhost:11434/v1 and leave the key empty.',
    ],
    consoleUrl: 'https://ollama.com',
    keyUrl: 'https://ollama.com/download',
  },
};

export function findKeyGuide(kind: string): ByokKeyGuide | null {
  return BYOK_KEY_GUIDES[kind] ?? null;
}