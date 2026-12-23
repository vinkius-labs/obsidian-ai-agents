/**
 * THE OPEN PHOTOS: openly-licensed Openverse photos for a short query.
 * Ported from the Vinkius web app
 * (logic identical). A Media with no photo of its own looks for photos of
 * its query; results are remembered per query, so a surface that re-draws
 * never asks twice; any failure is simply no photo.
 */

import { requestUrl } from 'obsidian';
import { isRecord } from './model';
import type { GalleryImage } from './canonical/gallery';

const OPENVERSE_SEARCH = 'https://api.openverse.org/v1/images/';
const memo = new Map<string, Promise<GalleryImage[]>>();

interface OpenverseResult {
  readonly thumbnail?: string;
  readonly url?: string;
  readonly title?: string;
  readonly creator?: string;
  readonly license?: string;
  readonly license_version?: string;
  readonly attribution?: string;
  readonly foreign_landing_url?: string;
}

function toImage(result: OpenverseResult): GalleryImage | null {
  const url = result.thumbnail ?? result.url;
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  const full = typeof result.url === 'string' && /^https?:\/\//i.test(result.url) && result.url !== url ? result.url : undefined;
  const licenseTag = [result.license, result.license_version].filter(Boolean).join(' ').toUpperCase();
  const credit = result.attribution ?? [result.creator, licenseTag ? `(CC ${licenseTag})` : ''].filter(Boolean).join(' ');
  return {
    url,
    ...(full ? { full } : {}),
    ...(result.title ? { alt: result.title } : {}),
    ...(credit ? { credit } : {}),
    ...(result.foreign_landing_url ? { href: result.foreign_landing_url } : {}),
  };
}

async function request(query: string, limit: number): Promise<GalleryImage[]> {
  const params = new URLSearchParams({ q: query, page_size: String(limit), mature: 'false' });
  try {
    /* requestUrl, not fetch: the renderer's request rides the host's HTTP layer
     * (no CORS wall), and the search is a single buffered JSON GET. */
    const response = await requestUrl({ url: `${OPENVERSE_SEARCH}?${params.toString()}` });
    if (response.status < 200 || response.status >= 300) return [];
    const data: unknown = response.json;
    const results = isRecord(data) && Array.isArray(data.results) ? (data.results as unknown[]) : [];
    return results.map((entry) => (isRecord(entry) ? toImage(entry) : null)).filter((image): image is GalleryImage => image !== null);
  } catch {
    return [];
  }
}

/**
 * The phrasings tried in order: the query as written, then shorter tails of
 * it, because the open index matches long multi-word queries poorly
 * ("authentic Roman carbonara" finds nothing, "carbonara" does). The head
 * words are usually qualifiers; the subject is the tail.
 */
export function queryPhrasings(query: string): string[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  const phrasings = [words.join(' ')];
  for (let start = 1; start < words.length && phrasings.length < 4; start += 1) {
    const tail = words.slice(start).join(' ');
    if (tail.length >= 3) phrasings.push(tail);
  }
  return [...new Set(phrasings.filter(Boolean))];
}

/** Photos for a query; the same query (and limit) is fetched once per app session. */
export function searchOpenImages(query: string, limit = 6): Promise<GalleryImage[]> {
  const key = `${query.trim().toLowerCase()}|${limit}`;
  const known = memo.get(key);
  if (known) return known;
  const pending = (async () => {
    for (const phrasing of queryPhrasings(query)) {
      const images = await request(phrasing, limit);
      if (images.length > 0) return images;
    }
    return [] as GalleryImage[];
  })().then((images) => {
    if (images.length === 0) memo.delete(key);
    return images;
  });
  memo.set(key, pending);
  return pending;
}
