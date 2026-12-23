import { ENGINE_BASE } from './config';

export interface EventFrame {
  id: number | null;
  event: string;
  payload: unknown;
  /** When this frame reached the client, epoch ms: the step clocks, the run
   *  span and the stall detector key off it on the live path, as the engine's
   *  `atMs` does on replay. */
  atMs?: number;
}

export type StreamEndReason = 'closed' | 'error' | 'unauthorized';

export interface StreamOpenDeps {
  path: string;
  getHeaders: () => Promise<Record<string, string>>;
  getFreshHeaders: () => Promise<Record<string, string> | null>;
  onFrame: (frame: EventFrame) => void;
  onEnd: (reason: StreamEndReason, detail?: string) => void;
}

export interface EventStreamTransport {
  open(deps: StreamOpenDeps): () => void;
}

const HEARTBEAT_ANNOUNCEMENT = /^: heartbeat-ms (\d+)$/;

const MISSED_HEARTBEATS = 2;

const RESPONSE_DEADLINE_MS = 20_000;

class SseFrameParser {
  private buffer = '';
  private frameId: number | null = null;
  private frameEvent: string | null = null;
  private frameData = '';

  onHeartbeat: (limitMs: number) => void = () => {};

  feed(text: string): EventFrame[] {
    const frames: EventFrame[] = [];
    this.buffer += text;
    let newlineIndex: number;
    while ((newlineIndex = this.buffer.indexOf('\n\n')) !== -1) {
      const rawFrame = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 2);
      this.parseFrame(rawFrame, frames);
    }
    return frames;
  }

  private parseFrame(rawFrame: string, out: EventFrame[]): void {
    this.frameId = null;
    this.frameEvent = null;
    this.frameData = '';
    for (const line of rawFrame.split('\n')) {
      const trimmed = line.replace(/\r$/, '');
      const announced = HEARTBEAT_ANNOUNCEMENT.exec(trimmed);
      if (announced !== null) {
        this.onHeartbeat(Number(announced[1]) * MISSED_HEARTBEATS);
        continue;
      }
      if (trimmed === '' || trimmed.startsWith(':')) continue;
      if (trimmed.startsWith('id: ')) {
        const parsed = Number.parseInt(trimmed.slice(4), 10);
        this.frameId = Number.isFinite(parsed) ? parsed : null;
      } else if (trimmed.startsWith('event: ')) {
        this.frameEvent = trimmed.slice(7);
      } else if (trimmed.startsWith('data: ')) {
        this.frameData = this.frameData === '' ? trimmed.slice(6) : `${this.frameData}\n${trimmed.slice(6)}`;
      }
    }
      if (this.frameEvent !== null) {
        let payload: unknown = {};
        if (this.frameData !== '') {
          try {
            payload = JSON.parse(this.frameData);
          } catch {
            payload = {};
          }
        }
        out.push({ id: this.frameId, event: this.frameEvent, payload, atMs: Date.now() });
      }
  }
}

class SilenceWatchdog {
  private limitMs: number | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly onDead: () => void) {}

  setLimit(limitMs: number): void {
    this.limitMs = limitMs;
    this.heard();
  }

  heard(): void {
    if (this.limitMs === null) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.onDead(), this.limitMs);
  }

  stop(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

function engineUrl(path: string): string {
  return `${ENGINE_BASE}${path}`;
}

interface NodeModule {
  request: (
    url: string,
    options: { headers: Record<string, string>; method: string },
    callback: (response: NodeResponse) => void,
  ) => NodeRequest;
}

interface NodeRequest {
  destroy: () => void;
  setTimeout: (milliseconds: number, callback: () => void) => void;
  on: (event: 'error', listener: (error: unknown) => void) => void;
}

interface NodeResponse {
  statusCode: number;
  setEncoding: (encoding: string) => void;
  on: (event: 'data' | 'end' | 'error', listener: (chunk?: unknown) => void) => void;
}

function nodeModules(): NodeModule[] {
  const found: NodeModule[] = [];
  try {
    found.push(require('https') as NodeModule);
  } catch {
  }
  try {
    found.push(require('http') as NodeModule);
  } catch {
  }
  return found;
}

const NODE_MODULES = nodeModules();
const NODE_HTTPS = NODE_MODULES[0];

function nodeTransport(): EventStreamTransport {
  return {
    open(deps: StreamOpenDeps): () => void {
      const parser = new SseFrameParser();
      let request: NodeRequest | null = null;
      let silentDeath = false;
      const watched = new SilenceWatchdog(() => {
        silentDeath = true;
        request?.destroy();
        deps.onEnd('error');
      });
      parser.onHeartbeat = (limitMs) => watched.setLimit(limitMs);

      const read = (response: NodeResponse): void => {
        if (response.statusCode === 401) {
          void (async () => {
            const fresh = await deps.getFreshHeaders();
            if (fresh === null) {
              deps.onEnd('unauthorized');
              return;
            }
            open(fresh);
          })().catch(() => deps.onEnd('error'));
          return;
        }
        if (response.statusCode !== 200) {
          request?.destroy();
          deps.onEnd('error');
          return;
        }
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          watched.heard();
          for (const frame of parser.feed(String(chunk))) deps.onFrame(frame);
        });
        response.on('end', () => {
          watched.stop();
          if (!silentDeath) deps.onEnd('closed');
        });
        response.on('error', () => {
          watched.stop();
          if (!silentDeath) deps.onEnd('error');
        });
      };

      const open = (headers: Record<string, string>): void => {
        const module = engineUrl(deps.path).startsWith('https:') ? NODE_HTTPS : NODE_MODULES[1];
        if (module === undefined) {
          deps.onEnd('error');
          return;
        }
        request = module.request(engineUrl(deps.path), { headers, method: 'GET' }, read);
        request.on('error', () => {
          if (silentDeath) return;
          silentDeath = true;
          deps.onEnd('error');
        });
        request.setTimeout(RESPONSE_DEADLINE_MS, () => {
          if (silentDeath) return;
          silentDeath = true;
          request?.destroy();
          deps.onEnd('error');
        });
      };

      void deps.getHeaders().then(open, () => deps.onEnd('error'));

      return () => {
        watched.stop();
        request?.destroy();
      };
    },
  };
}

function fetchTransport(): EventStreamTransport {
  return {
    open(deps: StreamOpenDeps): () => void {
      const controller = new AbortController();
      let silentDeath = false;
      const parser = new SseFrameParser();
      const watched = new SilenceWatchdog(() => {
        silentDeath = true;
        controller.abort();
        deps.onEnd('error');
      });
      parser.onHeartbeat = (limitMs) => watched.setLimit(limitMs);
      let responseDeadline: ReturnType<typeof setTimeout> | null = null;
      const armDeadline = (): void => {
        if (responseDeadline !== null) clearTimeout(responseDeadline);
        responseDeadline = setTimeout(() => controller.abort(), RESPONSE_DEADLINE_MS);
      };
      const clearDeadline = (): void => {
        if (responseDeadline !== null) {
          clearTimeout(responseDeadline);
          responseDeadline = null;
        }
      };
      void (async () => {
        const opener = async (headers: Record<string, string>): Promise<Response> => {
          armDeadline();
          return fetch(engineUrl(deps.path), { headers: { ...headers, Accept: 'text/event-stream' }, signal: controller.signal });
        };
        let response = await opener(await deps.getHeaders());
        if (response.status === 401) {
          const fresh = await deps.getFreshHeaders();
          if (fresh === null) {
            clearDeadline();
            deps.onEnd('unauthorized');
            return;
          }
          response = await opener(fresh);
        }
        const reader = response.body?.getReader();
        if (!response.ok || reader === undefined) {
          clearDeadline();
          deps.onEnd(response.status === 401 ? 'unauthorized' : 'error');
          return;
        }
        const decoder = new TextDecoder();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          watched.heard();
          armDeadline();
          for (const frame of parser.feed(decoder.decode(value, { stream: true }))) deps.onFrame(frame);
        }
        clearDeadline();
        watched.stop();
        if (!silentDeath) deps.onEnd('closed');
      })().catch((error: unknown) => {
        clearDeadline();
        watched.stop();
        if (!silentDeath) deps.onEnd('error', error instanceof Error ? error.message : String(error));
      });
      return () => {
        watched.stop();
        controller.abort();
      };
    },
  };
}

export const eventStreamTransport: EventStreamTransport =
  typeof fetch === 'function' ? fetchTransport() : nodeTransport();