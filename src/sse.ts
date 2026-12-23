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
  private timer: number | null = null;

  constructor(private readonly onDead: () => void) {}

  setLimit(limitMs: number): void {
    this.limitMs = limitMs;
    this.heard();
  }

  heard(): void {
    if (this.limitMs === null) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.onDead(), this.limitMs);
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

function engineUrl(path: string): string {
  return `${ENGINE_BASE}${path}`;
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
      let responseDeadline: number | null = null;
      const armDeadline = (): void => {
        if (responseDeadline !== null) window.clearTimeout(responseDeadline);
        responseDeadline = window.setTimeout(() => controller.abort(), RESPONSE_DEADLINE_MS);
      };
      const clearDeadline = (): void => {
        if (responseDeadline !== null) {
          window.clearTimeout(responseDeadline);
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

/** The stream rides fetch because the transport reads it as a live
 *  ReadableStream and frames arrive piece by piece. The built-in requestUrl
 *  hands back the whole body at once (arrayBuffer, json or text, never a
 *  reader), so it cannot carry a Server-Sent Events stream. This is the one
 *  place the fetch guidance does not apply: incremental reads need fetch, on
 *  the desktop and mobile renderers alike. */
export const eventStreamTransport: EventStreamTransport = fetchTransport();