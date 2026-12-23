import { App, Notice, SuggestModal } from 'obsidian';
import type { TFile, TFolder } from 'obsidian';
import type { WorkspaceAttachment } from './types';
import { KNOWLEDGE_TEXT_EXTENSIONS, KNOWLEDGE_MAX_FILENAME_CHARACTERS, knowledgeFileFamily, extensionOf } from './knowledge-files';

export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

/** The one sentence the message ceiling carries, wherever it shows: the
 *  store error, the composer notice, the vault-attach notice share it. */
export function attachmentsCeilingMessage(): string {
  return `A message carries up to ${MAX_ATTACHMENTS_PER_MESSAGE} attachments.`;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_NAME_CHARACTERS = KNOWLEDGE_MAX_FILENAME_CHARACTERS;
export const TEXT_BUDGET_CHARACTERS = 16_000;

const TEXT_MEDIA_TYPE: Record<string, string> = {
  csv: 'text/csv',
  json: 'application/json',
  canvas: 'application/json',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  xml: 'application/xml',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  toml: 'application/toml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  jsx: 'text/jsx',
  ts: 'text/typescript',
  mts: 'text/typescript',
  cts: 'text/typescript',
  tsx: 'text/tsx',
  sql: 'application/sql',
  sh: 'text/x-shellscript',
  bash: 'text/x-shellscript',
  zsh: 'text/x-shellscript',
  ps1: 'text/x-powershell',
  py: 'text/x-python',
  rb: 'text/x-ruby',
  php: 'text/x-php',
  java: 'text/x-java',
  go: 'text/x-go',
  rs: 'text/x-rust',
  swift: 'text/x-swift',
  kt: 'text/x-kotlin',
  c: 'text/x-c',
  h: 'text/x-c',
  cpp: 'text/x-c++',
  cxx: 'text/x-c++',
  hpp: 'text/x-c++',
  hh: 'text/x-c++',
  cs: 'text/x-csharp',
  vue: 'text/x-vue',
  svelte: 'text/x-svelte',
  astro: 'text/x-astro',
};

const IMAGE_MEDIA_TYPE: Record<string, string> = {
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export class AttachFileModal extends SuggestModal<TFile> {
  private readonly onPick: (file: TFile) => void;

  constructor(app: App, onPick: (file: TFile) => void) {
    super(app);
    this.onPick = onPick;
    this.setPlaceholder('Which file becomes context?');
  }

  getInstructions(): string {
    return 'Small notes and images ride the message. PDFs, Office files and large notes index in the knowledge library.';
  }

  getSuggestions(query: string): TFile[] {
    const q = query.trim().toLowerCase();
    const files = this.app.vault.getFiles();
    return q === '' ? files : files.filter((file) => file.name.toLowerCase().includes(q));
  }

  renderSuggestion(file: TFile, el: HTMLElement): void {
    el.setText(file.name);
  }

  onChooseSuggestion(file: TFile): void {
    this.onPick(file);
  }
}

/** The route a vault file takes: `inline` rides the message as before,
 *  `knowledge` goes through the pipeline (binds to the chat, RAG-read), and
 *  null is the unsupported set (images above 5 MB, unknown types). */
export function vaultFileRoute(file: { name: string; size: number }): 'inline' | 'knowledge' | null {
  const extension = extensionOf(file.name);
  if (IMAGE_MEDIA_TYPE[extension] !== undefined) return file.size <= MAX_IMAGE_BYTES ? 'inline' : null;
  if (KNOWLEDGE_TEXT_EXTENSIONS.includes(extension)) return file.size <= TEXT_BUDGET_CHARACTERS ? 'inline' : 'knowledge';
  if (knowledgeFileFamily(file.name) !== null) return 'knowledge';
  return null;
}

export async function readFileAsAttachment(app: App, file: TFile): Promise<WorkspaceAttachment | null> {
  const name = file.name;
  if (name.length > MAX_NAME_CHARACTERS) {
    new Notice('That file name is too long.');
    return null;
  }
  if (file.stat.size === 0) {
    new Notice('That file is empty.');
    return null;
  }
  const extension = extensionOf(name);
  const mediaType = IMAGE_MEDIA_TYPE[extension];
  if (mediaType !== undefined) {
    if (file.stat.size > MAX_IMAGE_BYTES) {
      new Notice('Images above 5 MB do not fit the message.');
      return null;
    }
    const bytes = new Uint8Array(await app.vault.adapter.readBinary(file.path));
    return {
      id: attachmentId(name, file.stat.size, file.stat.mtime),
      name,
      size: file.stat.size,
      type: mediaType,
      kind: 'image',
      base64: toBase64(bytes),
    };
  }
  const textType = TEXT_MEDIA_TYPE[extension];
  if (textType === undefined) {
    new Notice('This file type does not ride a message.');
    return null;
  }
  return textAttachment({
    id: attachmentId(name, file.stat.size, file.stat.mtime),
    name,
    size: file.stat.size,
    type: textType,
    text: await app.vault.adapter.read(file.path),
  });
}

export async function readClipboardFile(file: File): Promise<WorkspaceAttachment | null> {
  const name = file.name;
  if (name.length > MAX_NAME_CHARACTERS) {
    new Notice('That file name is too long.');
    return null;
  }
  if (file.size === 0) {
    new Notice('That file is empty.');
    return null;
  }
  const extension = extensionOf(name);
  const mediaType = IMAGE_MEDIA_TYPE[extension];
  if (mediaType !== undefined) {
    if (file.size > MAX_IMAGE_BYTES) {
      new Notice('Images above 5 MB do not fit the message.');
      return null;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    return {
      id: attachmentId(name, file.size, file.lastModified),
      name,
      size: file.size,
      type: mediaType,
      kind: 'image',
      base64: toBase64(bytes),
    };
  }
  const textType = TEXT_MEDIA_TYPE[extension];
  if (textType === undefined) {
    new Notice('PDFs and Office documents travel through the web app.');
    return null;
  }
  return textAttachment({
    id: attachmentId(name, file.size, file.lastModified),
    name,
    size: file.size,
    type: textType,
    text: await file.text(),
  });
}

export function selectionAttachment(file: TFile, selection: string): WorkspaceAttachment | null {
  const text = selection.trim();
  if (text === '') return null;
  return textAttachment({
    id: `selection:${file.path}:${contentTag(text)}`,
    name: selectionName(file),
    type: TEXT_MEDIA_TYPE[extensionOf(file.name)] ?? 'text/plain',
    text,
  });
}

/** A passage selected in the conversation: it rides the next message once,
 *  next to the files, as the context the prompt is about. */
export function chatSelectionAttachment(selection: string): WorkspaceAttachment | null {
  const text = selection.trim();
  if (text === '') return null;
  return textAttachment({
    id: `chat-selection:${contentTag(text)}`,
    name: 'Chat selection',
    type: 'text/markdown',
    text,
  });
}

export function folderManifestAttachment(app: App, folder: TFolder): WorkspaceAttachment {
  const prefix = folder.path === '/' ? '' : `${folder.path}/`;
  const files = app.vault.getFiles().filter((file: TFile) => file.path.startsWith(prefix));
  const cap = 500;
  const lines = files.slice(0, cap).map((file: TFile) => `- ${file.path}`);
  if (files.length > cap) lines.push(`- and ${files.length - cap} more files`);
  return textAttachment({
    id: `folder:${folder.path}`,
    name: folder.name === '' ? 'vault' : folder.name,
    type: 'text/plain',
    text: `Folder ${folder.path}: ${files.length} files\n${lines.join('\n')}`,
  });
}

/** The one text attachment builder: the budget and the truncation flag stay in
 *  one place, and `size` reports the source size when the caller knows it. */
function textAttachment(input: {
  id: string;
  name: string;
  type: string;
  text: string;
  size?: number;
}): WorkspaceAttachment {
  let content = input.text;
  let truncated = false;
  if (content.length > TEXT_BUDGET_CHARACTERS) {
    content = content.slice(0, TEXT_BUDGET_CHARACTERS);
    truncated = true;
  }
  return {
    id: input.id,
    name: input.name,
    size: input.size ?? content.length,
    type: input.type,
    kind: 'text',
    content,
    truncated,
  };
}

function attachmentId(name: string, size: number, mtimeMs: number): string {
  return `${name}-${size}-${mtimeMs}`;
}

function selectionName(file: TFile): string {
  const suffix = ' selection';
  const wanted = `${file.path}${suffix}`;
  if (wanted.length <= MAX_NAME_CHARACTERS) return wanted;
  return `${file.name.slice(0, MAX_NAME_CHARACTERS - suffix.length)}${suffix}`;
}

function contentTag(text: string): string {
  let hash = 5381;
  for (let at = 0; at < text.length; at += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(at)) | 0;
  }
  return Math.abs(hash).toString(36);
}


function toBase64(bytes: Uint8Array): string {
  const slice = 0x8000;
  let binary = '';
  for (let at = 0; at < bytes.length; at += slice) {
    binary += String.fromCharCode(...bytes.subarray(at, at + slice));
  }
  return btoa(binary);
}