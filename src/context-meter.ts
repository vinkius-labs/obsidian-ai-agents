import type { PromptComposition, WorkspaceMessage } from './types';

/**
 * The context meter, ported from the cloud's context-meter.ts: the same
 * reading the cloud's CanvasContextIndicator draws, resolved from the same
 * inputs. The provider's live `context-usage` frame wins while a run is
 * responding; otherwise the latest measured prompt on the session supplies
 * the tokens, the composition and the cache samples.
 */

export interface ContextMeterReading {
  usedTokens: number;
  maxTokens: number;
  costUsd: number | null;
  latestCacheHitRate: number;
  sessionCacheHitRate: number | null;
  sessionCacheSampledRequests: number;
  composition: PromptComposition;
  source: 'live' | 'measured';
}

export type ContextMeterStatusKind = 'no-model' | 'idle' | 'live' | 'measured';

export interface ContextMeterStatus {
  status: ContextMeterStatusKind;
  reading: ContextMeterReading | null;
}

/** The active model's descriptor fields the reading needs. */
export interface ContextMeterModel {
  contextWindowTokens: number | null;
  inputCostPerMillion: number | null;
}

/** The live frame's values, while the run responds. */
export interface ContextMeterLive {
  inputTokens: number;
  cacheReadTokens: number;
  composition?: PromptComposition;
}

export interface ContextMeterInputs {
  hasModel: boolean;
  descriptor: ContextMeterModel | null;
  isResponding: boolean;
  live: ContextMeterLive | null;
  messages: readonly WorkspaceMessage[];
}

export interface CacheUsageSample {
  inputTokens: number;
  cacheReadTokens?: number;
}

export interface CacheHitSummary {
  hitRate: number;
  sampledRequests: number;
}

const ZERO_COMPOSITION: PromptComposition = {
  systemPromptChars: 0,
  metaContextChars: 0,
  connectionsChars: 0,
  systemToolsChars: 0,
  messagesChars: 0,
};

export function summarizeCacheHitRate(
  samples: readonly CacheUsageSample[],
): CacheHitSummary | null {
  let cacheReadTokens = 0;
  let inputTokens = 0;
  let sampledRequests = 0;
  for (const sample of samples) {
    if (sample.inputTokens <= 0) continue;
    if (typeof sample.cacheReadTokens !== 'number' || sample.cacheReadTokens < 0) continue;
    cacheReadTokens += sample.cacheReadTokens;
    inputTokens += sample.inputTokens;
    sampledRequests += 1;
  }
  if (sampledRequests === 0 || inputTokens <= 0) return null;
  return {
    hitRate: Math.min(1, Math.max(0, cacheReadTokens / inputTokens)),
    sampledRequests,
  };
}

function latestMeasuredContext(messages: readonly WorkspaceMessage[]): {
  inputTokens: number;
  cacheReadTokens?: number;
  composition?: PromptComposition;
  contextWindowTokens?: number;
} | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const context = messages[index]?.generation?.context;
    if (typeof context?.actualInputTokens !== 'number') continue;
    return {
      inputTokens: context.actualInputTokens,
      ...(typeof context.cacheReadTokens === 'number'
        ? { cacheReadTokens: context.cacheReadTokens }
        : {}),
      ...(context.promptComposition !== undefined
        ? { composition: context.promptComposition }
        : {}),
      contextWindowTokens: context.contextWindowTokens,
    };
  }
  return null;
}

function measuredCacheSamples(messages: readonly WorkspaceMessage[]): CacheUsageSample[] {
  const samples: CacheUsageSample[] = [];
  for (const message of messages) {
    const context = message.generation?.context;
    if (typeof context?.actualInputTokens !== 'number') continue;
    samples.push({
      inputTokens: context.actualInputTokens,
      ...(typeof context.cacheReadTokens === 'number'
        ? { cacheReadTokens: context.cacheReadTokens }
        : {}),
    });
  }
  return samples;
}

function resolveReading(
  inputs: ContextMeterInputs,
  latestMeasured: ReturnType<typeof latestMeasuredContext>,
  measuredSamples: CacheUsageSample[],
): ContextMeterReading {
  const liveTokens = inputs.isResponding && inputs.live !== null && inputs.live.inputTokens > 0
    ? inputs.live.inputTokens
    : null;
  const live = liveTokens !== null;
  const usedTokens = liveTokens ?? latestMeasured?.inputTokens ?? 0;
  const maxTokens = inputs.descriptor?.contextWindowTokens ?? latestMeasured?.contextWindowTokens ?? 0;
  const cacheReadTokens = live
    ? inputs.live?.cacheReadTokens
    : latestMeasured?.cacheReadTokens;
  const latestCacheHitRate = usedTokens > 0
    && cacheReadTokens !== null
    && cacheReadTokens !== undefined
    && cacheReadTokens > 0
    ? Math.min(1, cacheReadTokens / usedTokens)
    : 0;
  const sessionSamples: CacheUsageSample[] = live
    ? [{
        inputTokens: liveTokens,
        ...(inputs.live?.cacheReadTokens !== undefined
          ? { cacheReadTokens: inputs.live.cacheReadTokens }
          : {}),
      }, ...measuredSamples]
    : [...measuredSamples];
  const sessionSummary = summarizeCacheHitRate(sessionSamples);
  const composition = (live ? inputs.live?.composition : latestMeasured?.composition)
    ?? ZERO_COMPOSITION;
  const inputCostPerMillion = inputs.descriptor?.inputCostPerMillion ?? null;
  const costUsd = inputCostPerMillion !== null
    ? usedTokens * inputCostPerMillion / 1_000_000
    : null;
  return {
    usedTokens,
    maxTokens,
    costUsd,
    latestCacheHitRate,
    sessionCacheHitRate: sessionSummary?.hitRate ?? 0,
    sessionCacheSampledRequests: sessionSummary?.sampledRequests ?? 0,
    composition,
    source: live ? 'live' : 'measured',
  };
}

/** The cloud's useContextMeter fold: idle until a model is chosen, the live
 *  frame while responding, the latest measured prompt after that. */
export function contextMeterStatus(inputs: ContextMeterInputs): ContextMeterStatus {
  if (!inputs.hasModel) return { status: 'no-model', reading: null };
  if (!inputs.isResponding && inputs.messages.length === 0) {
    const windowTokens = inputs.descriptor?.contextWindowTokens ?? 0;
    return {
      status: 'idle',
      reading: windowTokens > 0
        ? {
            usedTokens: 0,
            maxTokens: windowTokens,
            costUsd: inputs.descriptor?.inputCostPerMillion != null ? 0 : null,
            latestCacheHitRate: 0,
            sessionCacheHitRate: null,
            sessionCacheSampledRequests: 0,
            composition: ZERO_COMPOSITION,
            source: 'measured',
          }
        : null,
    };
  }
  const latestMeasured = latestMeasuredContext(inputs.messages);
  const reading = resolveReading(inputs, latestMeasured, measuredCacheSamples(inputs.messages));
  return { status: reading.source, reading };
}
