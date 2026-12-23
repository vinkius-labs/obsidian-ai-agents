export type DebugSink = (line: string) => void;

export class DebugLog {
  private sink: DebugSink | null = null;
  private readonly startedAtMs = Date.now();

  setSink(sink: DebugSink | null): void {
    this.sink = sink;
  }

  log(event: string, detail?: string): void {
    if (this.sink === null) return;
    const line = `${new Date().toISOString()} +${Date.now() - this.startedAtMs}ms ${event}${detail !== undefined && detail !== '' ? ` ${detail}` : ''}`;
    try {
      this.sink(line);
    // eslint-disable-next-line no-empty -- the sink is a host callback: a write failure must not crash the panel
    } catch {
    }
  }
}