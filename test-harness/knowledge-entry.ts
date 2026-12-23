/** The bundle entry of the knowledge smoke suites: the files, wire tools and
 *  the sync engine, re-exported whole so the suites assert the real modules
 *  (not copies). Run: node test-harness/build-bundles.cjs, then
 *  node test-harness/knowledge-sync-smoke.cjs */

export {
  KNOWLEDGE_MAX_FILE_BYTES,
  KNOWLEDGE_MAX_FILENAME_CHARACTERS,
  KNOWLEDGE_MAX_BIND_DOCUMENTS,
  KNOWLEDGE_DOCUMENT_EXTENSIONS,
  KNOWLEDGE_TEXT_EXTENSIONS,
  KNOWLEDGE_UPLOAD_EXTENSIONS,
  KNOWLEDGE_FILE_FAMILIES,
  knowledgeFileFamily,
  knowledgeFileRefusal,
  isAsciiName,
  knowledgeContentType,
} from '../src/knowledge-files';

export {
  buildKnowledgeMultipart,
  readKnowledgeMultipart,
} from '../src/knowledge';

// The engine's own ApiError (same module graph as KnowledgeSync): the suites
// throw it for the 404 arm, and instanceof must hold inside the bundle.
export { ApiError } from '../src/http';

export {
  contentHash,
  syncFileInScope,
  defaultKnowledgeSyncSettings,
  KnowledgeSync,
  knowledgeStatusLine,
  SYNC_PLAN_UNAVAILABLE,
  SYNC_QUOTA_EXCEEDED,
  KNOWLEDGE_DEFAULT_MAX_FILE_BYTES,
  type KnowledgeSyncClient,
  type KnowledgeVaultRead,
  type KnowledgeSyncSettings,
} from '../src/knowledge-sync';

export {
  vaultFileRoute,
  MAX_ATTACHMENTS_PER_MESSAGE,
  TEXT_BUDGET_CHARACTERS,
} from '../src/attachments';