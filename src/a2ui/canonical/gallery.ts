/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, num, str, text } from './helpers';

type GalleryLayout = 'mosaic' | 'row' | 'grid';

export interface GalleryImage {
  url: string;
  full?: string;
  alt?: string;
  credit?: string;
  href?: string;
}

export interface GalleryBlock {
  type: 'gallery';
  query?: string;
  images: GalleryImage[];
  layout: GalleryLayout;
  limit: number;
}

const LAYOUTS: GalleryLayout[] = ['mosaic', 'row', 'grid'];

function httpUrl(value: unknown): string {
  const url = str(value).trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

function coerceImage(raw: unknown): GalleryImage | null {
  if (!isPlainObject(raw)) return null;
  const url = httpUrl(raw.url ?? raw.src ?? raw.image);
  if (!url) return null;
  const full = httpUrl(raw.full ?? raw.original ?? raw.fullUrl);
  const alt = text(raw.alt ?? raw.title ?? raw.caption, 300);
  const credit = text(raw.credit ?? raw.attribution ?? raw.author, 300);
  const href = httpUrl(raw.href ?? raw.link ?? raw.source);
  return {
    url,
    ...(full && full !== url ? { full } : {}),
    ...(alt ? { alt } : {}),
    ...(credit ? { credit } : {}),
    ...(href ? { href } : {}),
  };
}

export function canonicalGalleryBlock(record: Record<string, unknown>): GalleryBlock | null {
  const query = text(record.query ?? record.search ?? record.q, 200).trim();
  const images = asArray(record.images ?? record.photos ?? record.items)
    .map(coerceImage)
    .filter((i): i is GalleryImage => i !== null)
    .slice(0, 24);
  if (!query && images.length === 0) return null;
  const rawLayout = str(record.layout ?? record.variant).toLowerCase();
  const layout = LAYOUTS.includes(rawLayout as GalleryLayout) ? (rawLayout as GalleryLayout) : 'mosaic';
  const limitRaw = num(record, 'limit', 'count', 'max');
  const limit = limitRaw !== undefined ? Math.max(1, Math.min(24, Math.round(limitRaw))) : 9;
  return {
    type: 'gallery',
    ...(query ? { query } : {}),
    images,
    layout,
    limit,
  };
}