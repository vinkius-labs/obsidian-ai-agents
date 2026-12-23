import { Vault, normalizePath } from 'obsidian';
import { SESSIONS_FOLDER, ARTIFACTS_FOLDER } from './config';
import { UUID_PATTERN } from './actions';

export interface RunArtifact {
  runId: string;
  status: string;
  cost?: number;
  durationMs?: number;
  sessionId: string;
  sessionTitle: string;
  projectSlug: string;
  content: string;
}

export async function commitRun(vault: Vault, artifact: RunArtifact): Promise<void> {
  const transcriptPath = transcriptPathFor(artifact.projectSlug, artifact.sessionTitle);
  await appendTranscript(vault, transcriptPath, 'assistant', artifact.content);
  await writeArtifact(vault, artifact);
}

export async function appendTranscript(vault: Vault, path: string, role: 'user' | 'assistant', content: string): Promise<void> {
  await ensureFolder(vault, parentOf(path));
  const body = role === 'user' ? `## You\n\n${content}\n` : `## Vinkius\n\n${content}\n`;
  const existing = await readOrEmpty(vault, path);
  const stamp = existing.length === 0 ? '' : '\n';
  await vault.adapter.write(path, `${existing}${stamp}${body}`);
}

export async function writeArtifact(vault: Vault, artifact: RunArtifact): Promise<void> {
  const path = artifactPath(artifact.runId);
  if (path === null) return;
  await ensureFolder(vault, parentOf(path));
  const lines = [
    '---',
    `vinkius-run: "${artifact.runId}"`,
    `vinkius-run-status: ${artifact.status}`,
  ];
  if (typeof artifact.cost === 'number') lines.push(`vinkius-cost: ${artifact.cost}`);
  if (typeof artifact.durationMs === 'number') lines.push(`vinkius-duration-ms: ${artifact.durationMs}`);
  lines.push('---', '');
  lines.push(artifact.content || '_The run produced no text._', '');
  await vault.adapter.write(path, lines.join('\n'));
}

export function transcriptPathFor(projectSlug: string, title: string): string {
  return normalizePath(`${SESSIONS_FOLDER}/${slugify(projectSlug)}/${slugify(title)}.md`);
}

/** The run id names a file inside the vault, so it must be an id and nothing
 * else: normalizePath collapses slashes but never resolves `..` segments, so a
 * malformed id from the wire could place the file outside the artifacts
 * folder. UUID is the ecosystem's id shape (the engine's run ids, the session
 * refs). A non-matching id writes no artifact; the transcript stays the
 * durable record. */
function artifactPath(runId: string): string | null {
  return UUID_PATTERN.test(runId) ? normalizePath(`${ARTIFACTS_FOLDER}/${runId}.md`) : null;
}

function parentOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut === -1 ? '' : path.slice(0, cut);
}

async function ensureFolder(vault: Vault, path: string): Promise<void> {
  if (path === '') return;
  const parts = path.split('/');
  let walked = '';
  for (const part of parts) {
    walked = walked === '' ? part : `${walked}/${part}`;
    if (vault.getAbstractFileByPath(walked) === null) {
      await vault.createFolder(walked);
    }
  }
}

async function readOrEmpty(vault: Vault, path: string): Promise<string> {
  const file = vault.getAbstractFileByPath(path);
  if (file === null) return '';
  try {
    return await vault.adapter.read(path);
  } catch {
    return '';
  }
}

export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug === '' ? 'session' : slug;
}