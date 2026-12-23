import { requestUrl } from 'obsidian';
import { CONTROL_BASE, TOKEN_REFRESH_MARGIN_MS, ENGINE_REFRESH_MARGIN_MS } from './config';
import { sendRequest, bearerHeader } from './http';
import type { OrgSummary } from './types';

export interface DeviceFlowInitiation {
  device_code: string;
  user_code: string;
  verification_url: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

export interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: 'Bearer';
  expires_in: number;
}

export interface AuthState {
  accessToken: string;
  refreshToken: string;
  tokenExpiresAtMs: number;
  activeOrgId: string | null;
}

interface EngineSession {
  orgId: string;
  token: string;
  expiresAtSec: number;
}

export type DevicePollResult =
  | { status: 'pending'; intervalMs: number }
  | { status: 'slow-down'; intervalMs: number }
  | { status: 'approved'; tokens: TokenPair }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'unknown' };

export class AuthManager {
  /** Fires after every persistent change of the state (sign-in, refresh, org
   *  switch, sign-out), so the owner can seal the tokens outside the vault
   *  immediately — a rotated refresh token must never live only in memory. */
  onStateChanged: (() => void) | null = null;

  /** The single write path for persistent state: every change drops the
   *  engine session (org-bound) and notifies the owner. */
  private setState(state: AuthState | null): void {
    this.state = state;
    this.engine = null;
    this.onStateChanged?.();
  }

  private state: AuthState | null = null;
  private engine: EngineSession | null = null;

  load(state: AuthState | null): void {
    this.state = state;
    this.engine = null;
  }

  getState(): AuthState | null {
    return this.state;
  }

  isSignedIn(): boolean {
    return this.state !== null;
  }

  getActiveOrgId(): string | null {
    return this.state?.activeOrgId ?? null;
  }

  setActiveOrgId(orgId: string | null): void {
    if (this.state !== null) this.setState({ ...this.state, activeOrgId: orgId });
  }

  clear(): void {
    this.setState(null);
  }

  initiateDeviceFlow(): Promise<DeviceFlowInitiation> {
    return sendRequest<DeviceFlowInitiation>(
      `${CONTROL_BASE}/auth/device`,
      { method: 'POST', body: { client_name: 'Obsidian' } },
      { onUnauthorized: () => Promise.resolve(null) },
    );
  }

  async pollDeviceCode(deviceCode: string): Promise<DevicePollResult> {
    const res = await requestUrl({
      url: `${CONTROL_BASE}/auth/device/poll`,
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ device_code: deviceCode }),
      throw: false,
    });
    if (res.status === 200) {
      const pair = res.json as TokenPair;
      this.setState({
        accessToken: pair.access_token,
        refreshToken: pair.refresh_token,
        tokenExpiresAtMs: Date.now() + pair.expires_in * 1000,
        activeOrgId: null,
      });
      return { status: 'approved', tokens: pair };
    }
    const body = res.json as { error?: string } | null | undefined;
    const code = typeof body?.error === 'string' ? body.error : '';
    if (code === 'authorization_pending') return { status: 'pending', intervalMs: 5_000 };
    if (code === 'slow_down') return { status: 'slow-down', intervalMs: 10_000 };
    if (code === 'expired_token') return { status: 'expired' };
    if (code === 'invalid_grant') return { status: 'denied' };
    return { status: 'unknown' };
  }

  async ensureAccessToken(): Promise<string> {
    const state = this.state;
    if (state === null) throw new Error('Not signed in.');
    if (state.tokenExpiresAtMs - TOKEN_REFRESH_MARGIN_MS > Date.now()) return state.accessToken;
    return this.refreshTokens();
  }

  private async refreshTokens(): Promise<string> {
    const state = this.state;
    if (state === null) throw new Error('Not signed in.');
    const body = await sendRequest(
      `${CONTROL_BASE}/auth/refresh`,
      { method: 'POST', body: { refresh_token: state.refreshToken } },
      { onUnauthorized: () => Promise.resolve(null) },
    );
    const pair = body as TokenPair;
    this.setState({
      ...state,
      accessToken: pair.access_token,
      refreshToken: pair.refresh_token,
      tokenExpiresAtMs: Date.now() + pair.expires_in * 1000,
    });
    return pair.access_token;
  }

  onUnauthorized = async (): Promise<Record<string, string> | null> => {
    if (this.state === null) return null;
    try {
      const token = await this.refreshTokens();
      const headers = bearerHeader(token);
      const orgId = this.state.activeOrgId;
      if (orgId !== null) headers['X-Organization-Id'] = orgId;
      return headers;
    } catch {
      return null;
    }
  };

  async listOrganizations(): Promise<OrgSummary[]> {
    const body = await this.controlGet('/org/available');
    const parsed = body as { data?: OrgSummary[] };
    return Array.isArray(parsed.data) ? parsed.data : [];
  }

  async byokSnapshot(): Promise<unknown> {
    return this.controlGet('/byok-models/snapshot');
  }

  /** The account's plan name, lowercased, or null when unreadable. The picker
   *  locks own-model rows on Free, as the Vinkius app does. */
  async usagePlan(): Promise<string | null> {
    try {
      const body = await this.controlGet('/usage') as { data?: { plan?: unknown } } | null;
      const plan = body?.data?.plan;
      return typeof plan === 'string' ? plan.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  async listAgents(): Promise<unknown> {
    return this.controlGet('/agents');
  }

  private async controlGet(path: string): Promise<unknown> {
    const token = await this.ensureAccessToken();
    const headers = bearerHeader(token);
    const orgId = this.state?.activeOrgId ?? null;
    if (orgId !== null) headers['X-Organization-Id'] = orgId;
    return sendRequest(`${CONTROL_BASE}${path}`, { headers }, {
      onUnauthorized: this.onUnauthorized,
      onOrganizationLost: this.recoverOrgHeaders,
    });
  }

  async controlPath(
    path: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    body?: unknown,
    raw?: { contentType: string; body: ArrayBuffer },
  ): Promise<unknown> {
    const token = await this.ensureAccessToken();
    const headers = bearerHeader(token);
    const orgId = this.state?.activeOrgId ?? null;
    if (orgId !== null) headers['X-Organization-Id'] = orgId;
    return sendRequest(`${CONTROL_BASE}${path}`, { method, body, headers, raw }, {
      onUnauthorized: this.onUnauthorized,
      onOrganizationLost: this.recoverOrgHeaders,
    });
  }

  private readonly recoverOrgHeaders = async (): Promise<Record<string, string> | null> => {
    try {
      return await this.recoverOrganization();
    } catch {
      return null;
    }
  };

  async engineSessionToken(): Promise<string> {
    const orgId = this.state?.activeOrgId ?? null;
    if (orgId === null) throw new Error('No active organization.');
    if (this.engine !== null && this.engine.orgId === orgId) {
      const remainingMs = this.engine.expiresAtSec * 1000 - Date.now();
      if (remainingMs > ENGINE_REFRESH_MARGIN_MS) return this.engine.token;
    }
    const access = await this.ensureAccessToken();
    const body = await sendRequest(
      `${CONTROL_BASE}/agents/session`,
      { method: 'POST', headers: { ...bearerHeader(access), 'X-Organization-Id': orgId } },
      { onUnauthorized: this.onUnauthorized, onOrganizationLost: this.recoverOrgHeaders },
    );
    const parsed = body as { token?: string; expires_at?: number };
    if (typeof parsed.token !== 'string' || typeof parsed.expires_at !== 'number') {
      throw new Error('The runtime returned no usable session.');
    }
    this.engine = { orgId, token: parsed.token, expiresAtSec: parsed.expires_at };
    return this.engine.token;
  }

  async forceEngineSessionToken(): Promise<string> {
    this.engine = null;
    return this.engineSessionToken();
  }

  async recoverOrganization(): Promise<Record<string, string> | null> {
    const orgs = await this.listOrganizationsWithoutActiveHeader();
    const chosen = pickPreferredOrg(orgs);
    if (chosen === null) return null;
    this.setActiveOrgId(chosen.id);
    const token = await this.ensureAccessToken();
    const headers = bearerHeader(token);
    headers['X-Organization-Id'] = chosen.id;
    return headers;
  }

  async recoverEngineSession(): Promise<string | null> {
    const recovered = await this.recoverOrganization();
    if (recovered === null) return null;
    this.engine = null;
    return this.forceEngineSessionToken();
  }

  private async listOrganizationsWithoutActiveHeader(): Promise<OrgSummary[]> {
    const token = await this.ensureAccessToken();
    const body = await sendRequest(
      `${CONTROL_BASE}/org/available`,
      { headers: bearerHeader(token) },
      { onUnauthorized: this.onUnauthorized },
    );
    const parsed = body as { data?: OrgSummary[] };
    return Array.isArray(parsed.data) ? parsed.data : [];
  }
}

export function pickPreferredOrg(orgs: OrgSummary[]): OrgSummary | null {
  return orgs.find((org) => org.is_personal === true && org.my_role === 'Owner') ?? orgs[0] ?? null;
}