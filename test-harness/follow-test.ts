import { openRunEventStream } from '../src/run-events';
import type { EventFrame } from '../src/sse';

const RUN_ID = process.argv[2] ?? 'ea04bc75-2524-4759-9bf6-79ab5ac2730b';
const TOKEN = process.argv[3] ?? '';

const client = {
  eventStreamHeaders: async () => ({ 'x-agents-session': TOKEN, Accept: 'text/event-stream' }),
  freshEventStreamHeaders: async () => ({ 'x-agents-session': TOKEN, Accept: 'text/event-stream' }),
  runRecord: async () => {
    const res = await fetch(`https://agents.vinkius.com/runs/${RUN_ID}`, { headers: { 'x-agents-session': TOKEN } });
    return (await res.json()) as never;
  },
  trace: async () => {
    const res = await fetch(`https://agents.vinkius.com/runs/${RUN_ID}/trace`, { headers: { 'x-agents-session': TOKEN } });
    return (await res.json()) as never;
  },
} as never;

let frames = 0;
const started = Date.now();
const dispose = openRunEventStream(
  RUN_ID,
  0,
  {
    onFrame: (frame: EventFrame) => {
      frames += 1;
      console.log(`+${Date.now() - started}ms frame ${frame.id} ${frame.event}`);
    },
    onEnd: (reason) => {
      console.log(`END ${reason} after ${frames} frames, ${Date.now() - started}ms`);
      dispose();
      process.exit(frames > 0 ? 0 : 1);
    },
  },
  client as never,
);
setTimeout(() => {
  console.log(`TIMEOUT after ${frames} frames, ${Date.now() - started}ms`);
  process.exit(2);
}, 45000);