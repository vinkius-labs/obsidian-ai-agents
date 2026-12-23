import { requestUrl } from 'obsidian';

/** The room numbers the quota refusal carries (KnowledgeQuotaExceeded.php). */
export interface KnowledgeQuotaNumbers {
  usedBytes: number;
  quotaBytes: number;
  fileBytes: number;
}

export interface ApiErrorDetail {
  code: string | null;
  status: number;
  message: string;
  /** Present when the server sent the knowledge quota numbers with the body. */
  quota?: KnowledgeQuotaNumbers;
  /** The upgrade path the server names with a paid-plan refusal (upgrade_url). */
  upgradeUrl?: string | null;
}

export class ApiError extends Error {
  readonly code: string | null;
  readonly status: number;
  readonly quota: KnowledgeQuotaNumbers | null;
  /** Where to upgrade, when the refusal carries it: the canonical path to a
   *  paid plan on the app (cloud.vinkius.com), never a hard-coded link here. */
  readonly upgradeUrl: string | null;

  constructor(detail: ApiErrorDetail) {
    super(detail.message);
    this.name = 'ApiError';
    this.code = detail.code;
    this.status = detail.status;
    this.quota = detail.quota ?? null;
    this.upgradeUrl = detail.upgradeUrl ?? null;
  }

  isRefusal(): boolean {
    const refusalCodes = new Set([
      // The agents runtime (its run-failure module).
      'ai-credits-payment-required',
      'ai-credits-exhausted',
      'ai-credits-unavailable',
      'own-model-plan-required',
      'too-many-live-runs',
      // The control plane (Domain/Billing/Support/PaidPlanRefusal.php).
      'paid_plan_required',
      // The knowledge vault's quota refusal: the API answers 413 with the room
      // left (usedBytes/quotaBytes/fileBytes), so the composer and the sync
      // show the same card the run's refusal does.
      'knowledge_quota_exceeded',
    ]);
    return refusalCodes.has(this.code ?? '');
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const REQUEST_DEADLINE_MS = 30_000;
/** A large knowledge upload: the deadline opens so a big original is not cut
 *  mid-flight (the server's ingestion is async, only the transfer needs the room). */
const UPLOAD_DEADLINE_MS = 180_000;

function withDeadline<T>(response: Promise<T>, deadlineMs: number = REQUEST_DEADLINE_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new ApiError({ code: 'timeout', status: 504, message: 'Vinkius did not answer in time.' }));
    }, deadlineMs);
    response.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

interface RequestOptions {
  method?: Method;
  body?: unknown;
  /** A body already built as bytes (a multipart upload): sent as-is with its
   *  content type, bypassing the JSON serialization (requestUrl accepts
   *  `body: string | ArrayBuffer`). */
  raw?: { contentType: string; body: ArrayBuffer };
  headers?: Record<string, string>;
  /** Overrides the default 30 s deadline. */
  deadlineMs?: number;
}

interface RawErrorBody {
  message?: unknown;
  error?: unknown;
  code?: unknown;
  errors?: Record<string, string[]>;
  details?: Record<string, string[]>;
  usedBytes?: unknown;
  quotaBytes?: unknown;
  fileBytes?: unknown;
  upgrade_url?: unknown;
}

/** A machine code: a bare lowercase token of three characters or more, like
 *  `knowledge_quota_exceeded`, `throttled` or `agent-not-found`. Anything else
 *  a server puts in `error` or `code` is a human sentence ("Not Found",
 *  "Unauthenticated.") and says nothing an operator can branch on. The length
 *  floor keeps short tokens ("2", "a") from posing as identifiers. */
const MACHINE_CODE = /^[a-z0-9_-]{3,}$/;

function numberOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  // A server that stringifies its integers still rides the quota numbers.
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function firstDetailMessage(raw: RawErrorBody): string | null {
  for (const source of [raw.errors, raw.details]) {
    if (source === null || source === undefined || typeof source !== 'object') continue;
    for (const key of Object.keys(source)) {
      const messages = source[key];
      if (Array.isArray(messages) && typeof messages[0] === 'string' && messages[0].length > 0) return messages[0];
    }
  }
  return null;
}

/**
 * Reads the error body into the detail the store branches on. The API names its
 * machine codes two ways: `code` (runs, organizations, boards, credits) and
 * `error` (knowledge quota, auth, checkout). Both channels carry the code, so
 * `code` is filled from whichever holds a machine identifier; a human sentence
 * in either channel never becomes a code, staying a message instead. When the
 * server sends field-level prose (`errors`, `details`) and no explicit
 * message, the first field message becomes the message. The knowledge quota
 * numbers ride alongside and travel in `quota`.
 *
 * Exported as a tested seam: the quota refusal is only as good as this reading,
 * so it is asserted against the server's real bodies.
 */
export function parseErrorBody(status: number, body: unknown): ApiErrorDetail {
  let message = `Request failed (${status})`;
  let code: string | null = null;
  let quota: KnowledgeQuotaNumbers | null = null;
  let upgradeUrl: string | null = null;
  if (body !== null && typeof body === 'object') {
    const raw = body as RawErrorBody;
    const explicitMessage = typeof raw.message === 'string' && raw.message.length > 0;
    if (explicitMessage) message = raw.message as string;
    else if (typeof raw.error === 'string' && raw.error.length > 0) message = raw.error;
    if (typeof raw.code === 'string' && MACHINE_CODE.test(raw.code)) code = raw.code;
    if (code === null && typeof raw.error === 'string' && MACHINE_CODE.test(raw.error)) code = raw.error;
    if (!explicitMessage && MACHINE_CODE.test(message)) {
      const detail = firstDetailMessage(raw);
      if (detail !== null) message = detail;
    }
    const usedBytes = numberOf(raw.usedBytes);
    const quotaBytes = numberOf(raw.quotaBytes);
    const fileBytes = numberOf(raw.fileBytes);
    if (usedBytes !== null && quotaBytes !== null && fileBytes !== null) {
      quota = { usedBytes, quotaBytes, fileBytes };
    }
    if (typeof raw.upgrade_url === 'string' && raw.upgrade_url.length > 0) upgradeUrl = raw.upgrade_url;
  }
  return { code, status, message, ...(quota === null ? {} : { quota }), ...(upgradeUrl === null ? {} : { upgradeUrl }) };
}

export interface RequestDeps {
  onUnauthorized: () => Promise<Record<string, string> | null>;
  onOrganizationLost?: () => Promise<Record<string, string> | null>;
}

function orgCodeOf(text: string): string | null {
  // The org-context refusals ride the `error` channel (ResolveOrganizationContext
  // sends `not_a_member`, `seat_suspended`, `no_organization`), so the same
  // reader that fills ApiError reads them.
  try {
    return parseErrorBody(403, JSON.parse(text)).code;
  } catch {
    return null;
  }
}

export async function sendRequest<T = unknown>(
  url: string,
  options: RequestOptions,
  deps: RequestDeps,
): Promise<T> {
  const deadlineMs = options.method === 'POST' && options.raw !== undefined ? UPLOAD_DEADLINE_MS : (options.deadlineMs ?? REQUEST_DEADLINE_MS);
  const run = (extraHeaders: Record<string, string>) =>
    requestUrl({
      url,
      method: options.method ?? 'GET',
      contentType: options.raw !== undefined ? options.raw.contentType : options.body === undefined ? undefined : 'application/json',
      body: options.raw !== undefined ? options.raw.body : options.body === undefined ? undefined : JSON.stringify(options.body),
      headers: { ...(options.headers ?? {}), ...extraHeaders },
      throw: false,
    });

  let response = await withDeadline(run({}), deadlineMs);
  if (response.status === 401) {
    const retryHeaders = await deps.onUnauthorized();
    if (retryHeaders !== null) {
      response = await withDeadline(run(retryHeaders), deadlineMs);
    }
  }
  if (response.status === 403 && deps.onOrganizationLost !== undefined) {
    const code = orgCodeOf(response.text);
    if (code === 'not_a_member' || code === 'seat_suspended') {
      const retryHeaders = await deps.onOrganizationLost();
      if (retryHeaders !== null) {
        response = await withDeadline(run(retryHeaders), deadlineMs);
      }
    }
  }

  if (response.status >= 400) {
    let parsedBody: unknown = null;
    try {
      parsedBody = JSON.parse(response.text);
    } catch {
      // a non-JSON error body reads as no detail.
      parsedBody = null;
    }
    throw new ApiError(parseErrorBody(response.status, parsedBody));
  }
  if (response.status === 204) return null as T;
  return response.json as T;
}

export function bearerHeader(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}` };
}