/**
 * WHAT THE KNOWLEDGE PIPELINE ACCEPTS: the plugin's copy of the API's rule
 * for every knowledge upload. Ported from the Vinkius web app
 * (its source module): that module
 * is the source of truth; this file carries it into the plugin because the
 * two live in separate repos and neither can import the other.
 *
 * The plugin refuses up front what the API would refuse, with the reason
 * (`KnowledgeUploadReceiver` on the server enforces the same set), instead of
 * an upload that fails late. The extensions below must stay in lockstep with
 * `KnowledgeFileFamilies` (PHP) and DoclingClient::DOCLING_EXTENSIONS.
 */

/** `KnowledgeDocument::MAX_FILE_SIZE` (64 MiB). */
export const KNOWLEDGE_MAX_FILE_BYTES = 64 * 1024 * 1024;

/** The longest file name the document row stores. */
export const KNOWLEDGE_MAX_FILENAME_CHARACTERS = 255;

/** The server's bind ceiling (`KnowledgeDocumentController::MAX_BIND_DOCUMENTS`). */
export const KNOWLEDGE_MAX_BIND_DOCUMENTS = 20;

/** Binary layouts Docling extracts (`DoclingClient::DOCLING_EXTENSIONS`). */
export const KNOWLEDGE_DOCUMENT_EXTENSIONS: readonly string[] = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'rtf', 'odt'];

/** Native text the pipeline reads as is. */
export const KNOWLEDGE_TEXT_EXTENSIONS: readonly string[] = ['md', 'txt', 'html', 'htm', 'json', 'csv'];

export const KNOWLEDGE_UPLOAD_EXTENSIONS: readonly string[] = [...KNOWLEDGE_DOCUMENT_EXTENSIONS, ...KNOWLEDGE_TEXT_EXTENSIONS];

/**
 * How the library groups what the pipeline accepts: a partition of the
 * extensions above, so every accepted file has exactly one family (the same
 * table `KnowledgeFileFamilies` declares on the server).
 */
export const KNOWLEDGE_FILE_FAMILIES = [
  { family: 'pdf', extensions: ['pdf'] },
  { family: 'document', extensions: ['doc', 'docx', 'rtf', 'odt'] },
  { family: 'spreadsheet', extensions: ['xls', 'xlsx', 'csv'] },
  { family: 'presentation', extensions: ['ppt', 'pptx'] },
  { family: 'markdown', extensions: ['md'] },
  { family: 'text', extensions: ['txt', 'html', 'htm', 'json'] },
] as const;

export type KnowledgeFileFamily = (typeof KNOWLEDGE_FILE_FAMILIES)[number]['family'];

/** The family a file name belongs to; null for a name outside the accepted formats. */
export function knowledgeFileFamily(filename: string): KnowledgeFileFamily | null {
  const extension = extensionOf(filename);
  return KNOWLEDGE_FILE_FAMILIES.find((entry) => (entry.extensions as readonly string[]).includes(extension))?.family ?? null;
}


/** Why a file cannot enter the pipeline; null when it can. Mirrors the server's refusals. */
export type KnowledgeFileRefusal = 'type' | 'empty' | 'tooLarge' | 'name';

/** The lowercased extension of a name (no dot, or an empty name: empty
 *  string). One reader for every consumer, so the edge rules cannot drift. */
export function extensionOf(name: string): string {
  const trimmed = name.trim().toLowerCase();
  const dot = trimmed.lastIndexOf('.');
  return dot > 0 ? trimmed.slice(dot + 1) : '';
}

export function knowledgeFileRefusal(file: { name: string; size: number }): KnowledgeFileRefusal | null {
  if (!KNOWLEDGE_UPLOAD_EXTENSIONS.includes(extensionOf(file.name))) return 'type';
  if (file.name.length > KNOWLEDGE_MAX_FILENAME_CHARACTERS) return 'name';
  if (file.size === 0) return 'empty';
  if (file.size > KNOWLEDGE_MAX_FILE_BYTES) return 'tooLarge';
  return null;
}

/** True when the name is safe to ride in a multipart part header: printable
 *  ASCII minus the two characters that end or escape the quoted value (`"`
 *  and `\`). Accented names and quotes are refused up front; the server
 *  would take the bytes, the header would lie. */
export function isAsciiName(filename: string): boolean {
  return !/[^\x20-\x7e]/.test(filename) && !/["\\]/.test(filename);
}

/** The content type the vault upload declares (mirrors the server's reader). */
export function knowledgeContentType(filename: string): string {
  const extension = extensionOf(filename);
  switch (extension) {
    case 'md':
      return 'text/markdown';
    case 'txt':
      return 'text/plain';
    case 'html':
    case 'htm':
      return 'text/html';
    case 'json':
      return 'application/json';
    case 'csv':
      return 'text/csv';
    case 'pdf':
      return 'application/pdf';
    case 'doc':
      return 'application/msword';
    case 'docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'rtf':
      return 'application/rtf';
    case 'odt':
      return 'application/vnd.oasis.opendocument.text';
    case 'xls':
      return 'application/vnd.ms-excel';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'ppt':
      return 'application/vnd.ms-powerpoint';
    case 'pptx':
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    default:
      return 'application/octet-stream';
  }
}