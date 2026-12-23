import { isAsciiName, knowledgeContentType } from './knowledge-files';

/**
 * The knowledge wire types, 1:1 with what the cloud returns
 * (the Vinkius cloud API →
 * `KnowledgeDocumentResource`): camelCase keys, no normalization layer. The
 * engine's `retrieveKnowledge` consumes the rows this shapes, so a field
 * added there must be typed here.
 */

/** One library or session document, as the API owns it. */
export interface KnowledgeDocumentSpace {
  id: string;
  name: string | null;
  color: string | null;
}

export interface KnowledgeDocument {
  id: string;
  /** Null: a global library document, read by every space's runs. */
  spaceId: string | null;
  /** The space it lives in, when the read joined it. */
  space: KnowledgeDocumentSpace | null;
  filename: string;
  contentType: string;
  sizeBytes: number;
  ingestedAt: string | null;
  /** `ingesting` while the job runs; `ready` when indexed; `failed` with `error`. */
  status: 'ingesting' | 'ready' | 'failed' | (string & {});
  error: string | null;
  /** Docling (or the native reader) succeeded. */
  extractedAt: string | null;
  totalChunks: number;
  /** `embeddedChunks < totalChunks` on a `ready` row: only part of the index is searchable. */
  embeddedChunks: number;
  /** The extracted text is readable (the chat attachment can enter a conversation). */
  textReady: boolean;
  /** True when the stored original is text (editable in place); false for PDF/Office. */
  originalIsText: boolean;
  scope: 'space' | 'session' | 'board_task' | (string & {});
  chatId: string | null;
  boardTaskId?: string | null;
  /** The first lines of the document (attachPreviews), null before ingestion. */
  preview: string | null;
  digestStatus: 'none' | 'generating' | 'ready' | 'failed' | (string & {}) | null;
  digestGeneratedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The plan's knowledge storage, the storage strip's denominator. */
export interface KnowledgeUsage {
  bytes: number;
  documents: number;
  byFamily: Array<{ family: string; bytes: number; documents: number }>;
  ready: number;
  ingesting: number;
  failed: number;
  attention: number;
  searchableChunks: number;
  quotaBytes: number;
  /** The organization's total across spaces: the quota is read against this. */
  organizationBytes: number;
  plan: string;
  planLabel: string;
}

/** One semantic search hit: the document plus its best chunk. */
export interface KnowledgeSearchHit {
  document: KnowledgeDocument;
  score: number;
  snippet: string;
}

/** The detail read (`GET /knowledge/documents/{id}`): the row, its live chunks
 *  and the kept digest. The sync poll reads this while a document ingests. */
export interface KnowledgeDocumentDetail {
  document: KnowledgeDocument;
  chunks: number;
  digest: string | null;
}

export interface KnowledgeListPage {
  documents: KnowledgeDocument[];
  total: number;
  page: number;
  per: number;
}

/** The query the semantic search accepts (`KnowledgeSearchService`). */
export interface KnowledgeSearchQuery {
  q: string;
  limit?: number;
  status?: 'ready' | 'ingesting' | 'failed';
  /** `ext[]`, the extensions of one family. */
  ext?: string[];
  space?: string;
  reach?: string;
}

/* ---------------------------------------------------------------- multipart */

/** The upload form the pipeline reads: one part, field `file`
 *  (`KnowledgeUploadReceiver::receive` validates `file`). */
const UPLOAD_FIELD = 'file';

const ENCODER = new TextEncoder();

/** A multipart body ready for `requestUrl`, plus the content type that declares it. */
export interface KnowledgeMultipartBody {
  contentType: string;
  body: ArrayBuffer;
}

/** Builds the multipart body of one part: `--boundary` + a part header + bytes.
 *  The headers are UTF-8 encoded here (the boundary is ASCII). A name that
 *  would end or escape the quoted header value is refused before the body is
 *  built: the header would lie, and every parser downstream would read a
 *  different filename than the one sent. */
export function buildKnowledgeMultipart(input: { filename: string; bytes: Uint8Array }): KnowledgeMultipartBody {
  if (!isAsciiName(input.filename)) {
    throw new Error('The file name carries characters the upload cannot carry.');
  }
  const boundary = `----VinkiusKnowledge${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
  const head = ENCODER.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${UPLOAD_FIELD}"; filename="${input.filename}"\r\n` +
      `Content-Type: ${knowledgeContentType(input.filename)}\r\n\r\n`,
  );
  const tail = ENCODER.encode(`\r\n--${boundary}--\r\n`);
  const total = head.length + input.bytes.length + tail.length;
  const body = new Uint8Array(total);
  body.set(head, 0);
  body.set(input.bytes, head.length);
  body.set(tail, head.length + input.bytes.length);
  return { contentType: `multipart/form-data; boundary=${boundary}`, body: body.buffer };
}

/** Re-reads one part of a multipart body (the smoke tests' parser: the round
 *  trip `buildKnowledgeMultipart` must survive byte for byte). */
export function readKnowledgeMultipart(body: ArrayBuffer, contentType: string): { filename: string; bytes: Uint8Array } | null {
  const boundary = parseBoundary(contentType);
  if (boundary === null) return null;
  const bytes = new Uint8Array(body);
  const marker = ENCODER.encode(`--${boundary}`);
  const starts: number[] = [];
  for (let at = 0; at + marker.length <= bytes.length; at += 1) {
    let matches = true;
    for (let i = 0; i < marker.length; i += 1) {
      if (bytes[at + i] !== marker[i]) {
        matches = false;
        break;
      }
    }
    if (matches) starts.push(at);
  }
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const end = starts[i + 1] ?? bytes.length;
    const part = bytes.subarray(start, end);
    const split = findHeaderEnd(part);
    if (split === -1) continue;
    const header = new TextDecoder().decode(part.subarray(0, split));
    const filename = parseFilename(header);
    if (filename === null) continue;
    const payload = stripCrlf(part.subarray(split + 4));
    return { filename, bytes: payload };
  }
  return null;
}

function parseBoundary(contentType: string): string | null {
  const match = /boundary=([^;]+)/.exec(contentType);
  return match === null ? null : match[1] ?? null;
}

/** The first CRLF CRLF after the part header. */
function findHeaderEnd(part: Uint8Array): number {
  for (let at = 0; at + 3 < part.length; at += 1) {
    if (part[at] === 0x0d && part[at + 1] === 0x0a && part[at + 2] === 0x0d && part[at + 3] === 0x0a) return at;
  }
  return -1;
}

function stripCrlf(payload: Uint8Array): Uint8Array {
  if (payload.length >= 2 && payload[payload.length - 2] === 0x0d && payload[payload.length - 1] === 0x0a) {
    return payload.subarray(0, payload.length - 2);
  }
  return payload;
}

function parseFilename(header: string): string | null {
  const match = /filename="([^"]*)"/.exec(header);
  return match === null ? null : match[1] ?? null;
}