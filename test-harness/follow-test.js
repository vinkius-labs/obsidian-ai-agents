"use strict";

var ENGINE_BASE = "https://agents.vinkius.com";

var HEARTBEAT_ANNOUNCEMENT = /^: heartbeat-ms (\d+)$/;
var MISSED_HEARTBEATS = 2;
var RESPONSE_DEADLINE_MS = 2e4;
var SseFrameParser = class {
  constructor() {
    this.buffer = "";
    this.frameId = null;
    this.frameEvent = null;
    this.frameData = "";
    this.onHeartbeat = () => {
    };
  }
  feed(text) {
    const frames2 = [];
    this.buffer += text;
    let newlineIndex;
    while ((newlineIndex = this.buffer.indexOf("\n\n")) !== -1) {
      const rawFrame = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 2);
      this.parseFrame(rawFrame, frames2);
    }
    return frames2;
  }
  parseFrame(rawFrame, out) {
    this.frameId = null;
    this.frameEvent = null;
    this.frameData = "";
    for (const line of rawFrame.split("\n")) {
      const trimmed = line.replace(/\r$/, "");
      const announced = HEARTBEAT_ANNOUNCEMENT.exec(trimmed);
      if (announced !== null) {
        this.onHeartbeat(Number(announced[1]) * MISSED_HEARTBEATS);
        continue;
      }
      if (trimmed === "" || trimmed.startsWith(":")) continue;
      if (trimmed.startsWith("id: ")) {
        const parsed = Number.parseInt(trimmed.slice(4), 10);
        this.frameId = Number.isFinite(parsed) ? parsed : null;
      } else if (trimmed.startsWith("event: ")) {
        this.frameEvent = trimmed.slice(7);
      } else if (trimmed.startsWith("data: ")) {
        this.frameData = this.frameData === "" ? trimmed.slice(6) : `${this.frameData}
${trimmed.slice(6)}`;
      }
    }
    if (this.frameEvent !== null) {
      let payload = {};
      if (this.frameData !== "") {
        try {
          payload = JSON.parse(this.frameData);
        } catch {
          payload = {};
        }
      }
      out.push({ id: this.frameId, event: this.frameEvent, payload });
    }
  }
};
var SilenceWatchdog = class {
  constructor(onDead) {
    this.onDead = onDead;
    this.limitMs = null;
    this.timer = null;
  }
  setLimit(limitMs) {
    this.limitMs = limitMs;
    this.heard();
  }
  heard() {
    if (this.limitMs === null) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.onDead(), this.limitMs);
  }
  stop() {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
};
function engineUrl(path) {
  return `${ENGINE_BASE}${path}`;
}
function nodeModules() {
  const found = [];
  try {
    found.push(require("https"));
  } catch {
  }
  try {
    found.push(require("http"));
  } catch {
  }
  return found;
}
var NODE_MODULES = nodeModules();
var NODE_HTTPS = NODE_MODULES[0];
function nodeTransport() {
  return {
    open(deps) {
      const parser = new SseFrameParser();
      let request = null;
      let silentDeath = false;
      const watched = new SilenceWatchdog(() => {
        silentDeath = true;
        request?.destroy();
        deps.onEnd("error");
      });
      parser.onHeartbeat = (limitMs) => watched.setLimit(limitMs);
      const read = (response) => {
        if (response.statusCode === 401) {
          void (async () => {
            const fresh = await deps.getFreshHeaders();
            if (fresh === null) {
              deps.onEnd("unauthorized");
              return;
            }
            open(fresh);
          })().catch(() => deps.onEnd("error"));
          return;
        }
        if (response.statusCode !== 200) {
          request?.destroy();
          deps.onEnd("error");
          return;
        }
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          watched.heard();
          for (const frame of parser.feed(String(chunk))) deps.onFrame(frame);
        });
        response.on("end", () => {
          watched.stop();
          if (!silentDeath) deps.onEnd("closed");
        });
        response.on("error", () => {
          watched.stop();
          if (!silentDeath) deps.onEnd("error");
        });
      };
      const open = (headers) => {
        const module2 = engineUrl(deps.path).startsWith("https:") ? NODE_HTTPS : NODE_MODULES[1];
        if (module2 === void 0) {
          deps.onEnd("error");
          return;
        }
        request = module2.request(engineUrl(deps.path), { headers, method: "GET" }, read);
        request.on("error", () => {
          if (silentDeath) return;
          silentDeath = true;
          deps.onEnd("error");
        });
        request.setTimeout(RESPONSE_DEADLINE_MS, () => {
          if (silentDeath) return;
          silentDeath = true;
          request?.destroy();
          deps.onEnd("error");
        });
      };
      void deps.getHeaders().then(open, () => deps.onEnd("error"));
      return () => {
        watched.stop();
        request?.destroy();
      };
    }
  };
}
function fetchTransport() {
  return {
    open(deps) {
      const controller = new AbortController();
      let silentDeath = false;
      const parser = new SseFrameParser();
      const watched = new SilenceWatchdog(() => {
        silentDeath = true;
        controller.abort();
        deps.onEnd("error");
      });
      parser.onHeartbeat = (limitMs) => watched.setLimit(limitMs);
      let responseDeadline = null;
      const armDeadline = () => {
        if (responseDeadline !== null) clearTimeout(responseDeadline);
        responseDeadline = setTimeout(() => controller.abort(), RESPONSE_DEADLINE_MS);
      };
      const clearDeadline = () => {
        if (responseDeadline !== null) {
          clearTimeout(responseDeadline);
          responseDeadline = null;
        }
      };
      void (async () => {
        const opener = async (headers) => {
          armDeadline();
          return fetch(engineUrl(deps.path), { headers: { ...headers, Accept: "text/event-stream" }, signal: controller.signal });
        };
        let response = await opener(await deps.getHeaders());
        if (response.status === 401) {
          const fresh = await deps.getFreshHeaders();
          if (fresh === null) {
            clearDeadline();
            deps.onEnd("unauthorized");
            return;
          }
          response = await opener(fresh);
        }
        const reader = response.body?.getReader();
        if (!response.ok || reader === void 0) {
          clearDeadline();
          deps.onEnd(response.status === 401 ? "unauthorized" : "error");
          return;
        }
        const decoder = new TextDecoder();
        for (; ; ) {
          const { value, done } = await reader.read();
          if (done) break;
          watched.heard();
          armDeadline();
          for (const frame of parser.feed(decoder.decode(value, { stream: true }))) deps.onFrame(frame);
        }
        clearDeadline();
        watched.stop();
        if (!silentDeath) deps.onEnd("closed");
      })().catch(() => {
        clearDeadline();
        watched.stop();
        if (!silentDeath) deps.onEnd("error");
      });
      return () => {
        watched.stop();
        controller.abort();
      };
    }
  };
}
var eventStreamTransport = typeof fetch === "function" ? fetchTransport() : nodeTransport();

function isLiveRunStatus(status) {
  return status !== "completed" && status !== "failed-system" && status !== "cancelled";
}

var ApiError = class extends Error {
  constructor(detail) {
    super(detail.message);
    this.name = "ApiError";
    this.code = detail.code;
    this.status = detail.status;
  }
  isRefusal() {
    const refusalCodes = new Set([
      "ai-credits-payment-required",
      "ai-credits-exhausted",
      "ai-credits-unavailable",
      "own-model-plan-required",
      "too-many-live-runs",
      "paid-plan-required",
      "insufficient-credits"
    ]);
    return refusalCodes.has(this.code ?? "");
  }
};

var RECONNECT_DELAYS_MS = [0, 50, 100, 250];
function openRunEventStream(runId, after, hooks, client2) {
  let lastSequence = after;
  let attempts = 0;
  let stopped = false;
  let openDispose = null;
  let reconnectTimer;
  const replayTailAndEnd = async () => {
    try {
      const trace = await client2.trace(runId);
      const rows = trace?.events ?? [];
      for (const row of rows) {
        if (row.sequence <= lastSequence) continue;
        lastSequence = row.sequence;
        hooks.onFrame({ id: row.sequence, event: row.type, payload: row.payload });
      }
      hooks.onDebug?.(`trace replay: ${rows.length} rows, tail from ${after}`);
    } catch (error) {
      hooks.onDebug?.(`trace replay failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    hooks.onEnd("closed");
  };
  const scheduleReconnect = () => {
    const delay = RECONNECT_DELAYS_MS[Math.min(attempts, RECONNECT_DELAYS_MS.length - 1)] ?? 250;
    attempts += 1;
    reconnectTimer = setTimeout(() => {
      if (stopped) return;
      open();
    }, delay);
  };
  const open = () => {
    hooks.onDebug?.(`stream open (after ${lastSequence})`);
    openDispose = eventStreamTransport.open({
      path: `/runs/${encodeURIComponent(runId)}/events?after=${lastSequence}`,
      getHeaders: () => client2.eventStreamHeaders(),
      getFreshHeaders: () => client2.freshEventStreamHeaders(),
      onFrame: (frame) => {
        if (frame.id !== null) lastSequence = frame.id;
        attempts = 0;
        hooks.onFrame(frame);
      },
      onEnd: (reason) => {
        openDispose = null;
        if (stopped) return;
        if (reason === "unauthorized") {
          hooks.onEnd(reason);
          return;
        }
        void (async () => {
          try {
            const record = await client2.runRecord(runId);
            hooks.onDebug?.(`stream end (${reason}): record live=${record?.live} status=${record?.status ?? "none"}`);
            if (record !== null && (record.live === true || isLiveRunStatus(record.status))) {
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
      }
    });
  };
  open();
  return () => {
    stopped = true;
    if (reconnectTimer !== void 0) clearTimeout(reconnectTimer);
    openDispose?.();
  };
}

var RUN_ID = process.argv[2] ?? "ea04bc75-2524-4759-9bf6-79ab5ac2730b";
var TOKEN = process.argv[3] ?? "";
var client = {
  eventStreamHeaders: async () => ({ "x-agents-session": TOKEN, Accept: "text/event-stream" }),
  freshEventStreamHeaders: async () => ({ "x-agents-session": TOKEN, Accept: "text/event-stream" }),
  runRecord: async () => {
    const res = await fetch(`https://agents.vinkius.com/runs/${RUN_ID}`, { headers: { "x-agents-session": TOKEN } });
    return await res.json();
  },
  trace: async () => {
    const res = await fetch(`https://agents.vinkius.com/runs/${RUN_ID}/trace`, { headers: { "x-agents-session": TOKEN } });
    return await res.json();
  }
};
var frames = 0;
var started = Date.now();
var dispose = openRunEventStream(
  RUN_ID,
  0,
  {
    onFrame: (frame) => {
      frames += 1;
      console.log(`+${Date.now() - started}ms frame ${frame.id} ${frame.event}`);
    },
    onEnd: (reason) => {
      console.log(`END ${reason} after ${frames} frames, ${Date.now() - started}ms`);
      dispose();
      process.exit(frames > 0 ? 0 : 1);
    }
  },
  client
);
setTimeout(() => {
  console.log(`TIMEOUT after ${frames} frames, ${Date.now() - started}ms`);
  process.exit(2);
}, 45e3);
