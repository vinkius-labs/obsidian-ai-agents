export type Segment =
  | { type: 'markdown'; text: string }
  | { type: 'a2ui'; messagesJson: string };

export function parseSegments(content: string): Segment[] {
  const segments: Segment[] = [];
  let lastIndex = 0;
  const fence = richArtifactFencePattern();
  let match: RegExpExecArray | null;
  while ((match = fence.exec(content)) !== null) {
    const blockStart = match.index + (match[1]?.length ?? 0);
    const precedingText = content.slice(lastIndex, blockStart);
    if (precedingText.trim()) segments.push({ type: 'markdown', text: precedingText });
    const body = (match[5] ?? '').trim();
    if (body) segments.push({ type: 'a2ui', messagesJson: body });
    lastIndex = fence.lastIndex;
  }
  pushTrailing(segments, content.slice(lastIndex));
  if (segments.length === 0) {
    return containsUnclosedFence(content) ? [] : [{ type: 'markdown', text: content }];
  }
  return segments;
}

export function truncateAtFenceStart(content: string): string {
  const fence = richArtifactFenceStartPattern();
  const match = fence.exec(content);
  return match === null ? content : content.slice(0, match.index).trimEnd();
}

export function containsUnclosedFence(content: string): boolean {
  return unclosedFencePattern().test(content);
}

function pushTrailing(segments: Segment[], text: string): void {
  const unclosed = unclosedFencePattern().exec(text);
  const before = unclosed === null ? text : text.slice(0, unclosed.index + (unclosed[1]?.length ?? 0));
  if (before.trim()) segments.push({ type: 'markdown', text: before });
  const body = unclosed === null ? null : unclosed[2] ?? null;
  if (body !== null && body.trim() !== '') segments.push({ type: 'a2ui', messagesJson: body.trim() });
}

function richArtifactFencePattern(): RegExp {
  return /(^|\n)([ \t]*)(`{3,})[ \t]*(a2ui)[ \t]*\n([\s\S]*?)\n[ \t]*\3[ \t]*(?=\n|$)/gi;
}

function richArtifactFenceStartPattern(): RegExp {
  return /(^|\n)[ \t]*`{3,}[ \t]*(a2ui)[ \t]*(?:\n|$)/i;
}

function unclosedFencePattern(): RegExp {
  return /(^|\n)[ \t]*`{3,}[ \t]*a2ui[ \t]*(?:\n([\s\S]*))?$/i;
}