import type { VinkiusClient } from './client';
import { EventFrame, StreamEndReason, eventStreamTransport } from './sse';
import { isLiveRunStatus } from './projection';
import { ApiError } from './http';

const RECONNECT_DELAYS_MS = [0, 50, 100, 250, 500, 1000, 2000, 5000];

export interface RunStreamHooks {
  onFrame: (frame: EventFrame) => void;
  onEnd: (reason: StreamEndReason) => void;
  onDebug?: (line: string) => void;
}

export function openRunEventStream(runId: string, after: number, hooks: RunStreamHooks, client: VinkiusClient): () => void {
  let lastSequence = after;
  let attempts = 0;
  let stopped = false;
  let openDispose: (() => void) | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const replayTailAndEnd = async (): Promise<void> => {
    try {
      const trace = await client.trace(runId);
      const rows = trace?.events ?? [];
      for (const row of rows) {
        if (row.sequence <= lastSequence) continue;
        lastSequence = row.sequence;
        hooks.onFrame({
          id: row.sequence,
          event: row.type,
          payload: row.payload,
          // Replayed rows carry the engine's own clock when it has one; live
          // frames instead stamp the arrival in sse.ts.
          ...(row.atMs !== undefined ? { atMs: row.atMs } : {}),
        });
      }
      hooks.onDebug?.(`trace replay: ${rows.length} rows, tail from ${after}`);
    } catch (error) {
      hooks.onDebug?.(`trace replay failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    hooks.onEnd('closed');
  };

  const scheduleReconnect = (): void => {
    const delay = RECONNECT_DELAYS_MS[Math.min(attempts, RECONNECT_DELAYS_MS.length - 1)] ?? 250;
    attempts += 1;
    reconnectTimer = setTimeout(() => {
      if (stopped) return;
      open();
    }, delay);
  };

  const open = (): void => {
    hooks.onDebug?.(`stream open (after ${lastSequence})`);
    openDispose = eventStreamTransport.open({
      path: `/runs/${encodeURIComponent(runId)}/events?after=${lastSequence}`,
      getHeaders: () => client.eventStreamHeaders(),
      getFreshHeaders: () => client.freshEventStreamHeaders(),
      onFrame: (frame) => {
        if (frame.id !== null) lastSequence = frame.id;
        attempts = 0;
        hooks.onFrame(frame);
      },
      onEnd: (reason, detail) => {
        openDispose = null;
        if (stopped) return;
        if (reason === 'unauthorized') {
          hooks.onEnd(reason);
          return;
        }
        void (async () => {
          try {
            const record = await client.runRecord(runId);
            hooks.onDebug?.(`stream end (${reason}${detail === undefined ? '' : `: ${detail}`}): record live=${record?.live} status=${record?.status ?? 'none'}`);
            if (record !== null && isLiveRunStatus(record.status)) {
              scheduleReconnect();
            } else {
              await replayTailAndEnd();
            }
          } catch (error) {
            hooks.onDebug?.(`stream end (${reason}): record fetch failed ${error instanceof Error ? error.message : String(error)}`);
            if (error instanceof ApiError && error.status === 404) {
              await replayTailAndEnd();
            } else {
              scheduleReconnect();
            }
          }
        })();
      },
    });
  };
  open();
  return () => {
    stopped = true;
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
    openDispose?.();
  };
}