import { openRunEventStream } from '../src/run-events';
import type { EventFrame } from '../src/sse';

const RUN_ID = 'ea04bc75-2524-4759-9bf6-79ab5ac2730b';
const TOKEN = process.argv[2] ?? '';

const client = {
  eventStreamHeaders: async () => {
    throw new Error('Simulated dead session: the mint refused.');
  },
  freshEventStreamHeaders: async () => {
    throw new Error('Simulated dead session: the re-mint refuses.');
  },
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
openRunEventStream(
  RUN_ID,
  0,
  {
    onFrame: (frame: EventFrame) => {
      frames += 1;
      console.log(`+${Date.now() - started}ms frame ${frame.id} ${frame.event}`);
    },
    onEnd: (reason) => {
      console.log(`END ${reason} after ${frames} frames, ${Date.now() - started}ms`);
      process.exit(0);
    },
  },
  client as never,
);
setTimeout(() => {
  console.log(`FROZEN after ${frames} frames, ${Date.now() - started}ms — no frame, no END, no error`);
  process.exit(1);
}, 8000);