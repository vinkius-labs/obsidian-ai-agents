export interface SpaceColor {
  id: string;
  hex: string;
}

export const SPACE_COLORS: SpaceColor[] = [
  { id: 'red', hex: '#ef4444' },
  { id: 'orange', hex: '#f97316' },
  { id: 'amber', hex: '#f59e0b' },
  { id: 'yellow', hex: '#eab308' },
  { id: 'lime', hex: '#84cc16' },
  { id: 'green', hex: '#22c55e' },
  { id: 'teal', hex: '#14b8a6' },
  { id: 'sky', hex: '#0ea5e9' },
  { id: 'blue', hex: '#3b82f6' },
  { id: 'indigo', hex: '#6366f1' },
  { id: 'violet', hex: '#8b5cf6' },
  { id: 'pink', hex: '#ec4899' },
  { id: 'gray', hex: '#6b7280' },
];

export const SPACE_TAG_SUGGESTIONS = [
  'Research',
  'Data analysis',
  'Automation',
  'Content',
  'Monitoring',
  'Planning',
  'Integrations',
  'Operations',
  'Experiments',
  'Reporting',
];

export function resolveSpaceColor(hex: string | null | undefined): string | null {
  if (!hex) return null;
  return SPACE_COLORS.find((candidate) => candidate.hex.toLowerCase() === hex.toLowerCase())?.hex ?? null;
}

export const DEFAULT_TITLE_MARKERS = new Set([
  'new chat',
  'novo chat',
  'nuevo chat',
  'nouveau chat',
  'neuer chat',
  '新規チャット',
  'new session',
]);

export function normalizeChatTitle(title: string): string {
  return DEFAULT_TITLE_MARKERS.has(title.trim().toLowerCase()) ? 'New session' : title;
}