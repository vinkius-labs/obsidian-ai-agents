import type { AuthManager } from './auth';
import { findPreset, isContextWindowTokens, type ByokProviderKind } from './byok-presets';

/** Validation failure before a request is made. The message is user-facing. */
export class ByokValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ByokValidationError';
  }
}

export interface ByokProviderDraft {
  kind: ByokProviderKind | (string & {});
  name: string;
  baseUrl: string;
  apiFormat: string;
  /** Empty or undefined keeps the stored credential when editing. */
  apiKey?: string;
  /** Present when editing an existing provider; the API reuses POST for updates. */
  providerId?: string;
  /** True when the server already holds a key for this provider, so an empty apiKey keeps it. */
  hasCredential?: boolean;
}

export interface ByokModelDraft {
  providerId: string;
  modelId: string;
  name: string;
  contextWindowTokens: number;
  inputCostPerMillion?: number | null;
  outputCostPerMillion?: number | null;
  supportsImageInput?: boolean;
}

/** A model without its provider yet; `provisionProvider` fills in the id after the
 *  provider row is created. Mirrors the web app's create flow, which adds the
 *  provider and its first models in one shot so a new provider is usable. */
export interface ByokModelDraftSpec {
  modelId: string;
  name: string;
  contextWindowTokens: number;
  inputCostPerMillion?: number | null;
  outputCostPerMillion?: number | null;
  supportsImageInput?: boolean;
}

interface ByokModelConfiguration {
  contextWindowTokens?: number;
  inputCostPerMillion?: number | null;
  outputCostPerMillion?: number | null;
}

const NAME_LIMIT = 128;

/** Mirrors the wizard: trimmed, trailing slashes stripped, must be a parseable http(s) URL. */
function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

export function isValidUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Loopback and private ranges the Vinkius servers cannot reach: runs call the
 *  provider from the server, so a base URL pointing at the user's own machine
 *  would fail at request time with a connection error nobody can fix. */
function isLocalAddress(value: string): boolean {
  let host: string;
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (host === '0.0.0.0' || host === '::' || host === '[::]' || host === '::1' || host === '[::1]') return true;
  const octets = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (octets === null) return false;
  const a = Number(octets[1]);
  const b = Number(octets[2]);
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/** The create/update response is the provider row, optionally wrapped in an
 *  envelope. Return its id, or null when the shape is not what the control
 *  plane promises. */
function providerIdFromResponse(response: unknown): string | null {
  const payload = (response as { data?: unknown } | null)?.data ?? response;
  const id = (payload as Record<string, unknown> | null)?.id;
  return typeof id === 'string' && id !== '' ? id : null;
}

/** The BYOK control-plane CRUD, one method per endpoint of the Vinkius app
 *  (the Vinkius web app MODELS routes). Keys are write-only:
 *  the server answers with `has_credential` and never echoes key material back. */
export class ByokApi {
  constructor(private readonly auth: AuthManager) {}

  async saveProvider(draft: ByokProviderDraft): Promise<string> {
    const preset = findPreset(String(draft.kind));
    if (preset === null) throw new ByokValidationError('Unknown provider.');
    const name = draft.name.trim();
    if (name === '') throw new ByokValidationError('Set a display name for the provider.');
    const baseUrl = normalizeBaseUrl(draft.baseUrl);
    if (!isValidUrl(baseUrl)) throw new ByokValidationError('The base URL must start with http:// or https://.');
    if (isLocalAddress(baseUrl)) {
      throw new ByokValidationError(
        'Vinkius runs provider calls on its own servers, so it cannot reach an address on your machine. Use a public endpoint, or expose your machine with a tunnel.',
      );
    }
    const keyMissing = draft.apiKey === undefined || draft.apiKey === '';
    if (preset.requiresCredential && keyMissing && draft.hasCredential !== true) {
      throw new ByokValidationError('This provider needs an API key.');
    }
    const body: Record<string, unknown> = {
      kind: preset.kind,
      name,
      base_url: baseUrl,
      api_format: draft.apiFormat,
    };
    if (draft.apiKey !== undefined && draft.apiKey !== '') body.api_key = draft.apiKey;
    if (draft.providerId !== undefined) body.provider_id = draft.providerId;
    const response = await this.auth.controlPath('/byok-models/providers', 'POST', body);
    return providerIdFromResponse(response) ?? draft.providerId ?? '';
  }

  /** Create the provider and its first models in one shot, like the web wizard.
   *  The provider id comes from the create response and is threaded into each
   *  model row so a freshly added provider is immediately runnable. */
  async provisionProvider(draft: ByokProviderDraft, models: ByokModelDraftSpec[]): Promise<string> {
    const providerId = await this.saveProvider(draft);
    if (providerId === '') {
      throw new ByokValidationError(
        'The provider was saved, but Vinkius did not confirm its id. Open it from the provider list to add its models.',
      );
    }
    for (const model of models) {
      await this.addModel({
        providerId,
        modelId: model.modelId,
        name: model.name,
        contextWindowTokens: model.contextWindowTokens,
        inputCostPerMillion: model.inputCostPerMillion,
        outputCostPerMillion: model.outputCostPerMillion,
        supportsImageInput: model.supportsImageInput,
      });
    }
    return providerId;
  }

  async deleteProvider(providerId: string): Promise<void> {
    if (providerId === '') throw new ByokValidationError('Missing provider.');
    await this.auth.controlPath(`/byok-models/providers/${encodeURIComponent(providerId)}`, 'DELETE');
  }

  async addModel(draft: ByokModelDraft): Promise<void> {
    this.validateModelDraft(draft);
    const body: Record<string, unknown> = {
      provider_id: draft.providerId,
      model_id: draft.modelId.trim(),
      name: draft.name.trim(),
      context_window_tokens: draft.contextWindowTokens,
    };
    this.applyCosts(body, draft);
    if (draft.supportsImageInput !== undefined) body.supports_image_input = draft.supportsImageInput;
    await this.auth.controlPath('/byok-models/entries', 'POST', body);
  }

  async updateModel(currentModelId: string, draft: ByokModelDraft): Promise<void> {
    this.validateModelDraft(draft);
    if (currentModelId === '') throw new ByokValidationError('Missing model.');
    const body: Record<string, unknown> = {
      model_id: draft.modelId.trim(),
      name: draft.name.trim(),
      context_window_tokens: draft.contextWindowTokens,
    };
    this.applyCosts(body, draft);
    if (draft.supportsImageInput !== undefined) body.supports_image_input = draft.supportsImageInput;
    await this.auth.controlPath(
      `/byok-models/entries/${encodeURIComponent(draft.providerId)}/${encodeURIComponent(currentModelId)}`,
      'PUT',
      body,
    );
  }

  async removeModel(providerId: string, modelId: string): Promise<void> {
    if (providerId === '' || modelId === '') throw new ByokValidationError('Missing model.');
    await this.auth.controlPath(
      `/byok-models/entries/${encodeURIComponent(providerId)}/${encodeURIComponent(modelId)}`,
      'DELETE',
    );
  }

  async setModelEnabled(
    providerId: string,
    modelId: string,
    enabled: boolean,
    configuration?: ByokModelConfiguration,
  ): Promise<void> {
    if (providerId === '' || modelId === '') throw new ByokValidationError('Missing model.');
    const body: Record<string, unknown> = { provider_id: providerId, model_id: modelId, enabled };
    const config: Record<string, unknown> = {};
    if (configuration?.contextWindowTokens !== undefined) config.context_window_tokens = configuration.contextWindowTokens;
    if (configuration?.inputCostPerMillion !== undefined) config.input_cost_per_million = configuration.inputCostPerMillion;
    if (configuration?.outputCostPerMillion !== undefined) config.output_cost_per_million = configuration.outputCostPerMillion;
    if (Object.keys(config).length > 0) body.configuration = config;
    await this.auth.controlPath('/byok-models/entries/toggle', 'PATCH', body);
  }

  /** An empty reference clears the active model (the runtime falls back). */
  async setActiveModel(ref: { providerId: string; modelId: string } | null): Promise<void> {
    const body = ref === null
      ? {}
      : { provider_id: ref.providerId, model_id: ref.modelId };
    await this.auth.controlPath('/byok-models/active', 'POST', body);
  }

  private validateModelDraft(draft: ByokModelDraft): void {
    if (draft.providerId === '') throw new ByokValidationError('Missing provider.');
    if (draft.name.trim() === '') throw new ByokValidationError('Set a name for the model.');
    if (draft.modelId.trim() === '') throw new ByokValidationError('Set the model ID exactly as your provider lists it.');
    if (draft.name.trim().length > NAME_LIMIT || draft.modelId.trim().length > NAME_LIMIT) {
      throw new ByokValidationError('Name and model ID must stay under 128 characters.');
    }
    if (!isContextWindowTokens(draft.contextWindowTokens)) {
      throw new ByokValidationError('Pick a context window from the list.');
    }
  }

  private applyCosts(body: Record<string, unknown>, draft: ByokModelDraft): void {
    if (draft.inputCostPerMillion !== undefined && draft.inputCostPerMillion !== null) {
      body.input_cost_per_million = draft.inputCostPerMillion;
    }
    if (draft.outputCostPerMillion !== undefined && draft.outputCostPerMillion !== null) {
      body.output_cost_per_million = draft.outputCostPerMillion;
    }
  }
}

