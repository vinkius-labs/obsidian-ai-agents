export const CONTROL_BASE = 'https://api.vinkius.com';

export const ENGINE_BASE = 'https://agents.vinkius.com';

export const WEB_APP_URL = 'https://cloud.vinkius.com';
/** Where a person upgrades: the app's own plans page, the same target the
 *  server's `upgrade_url` names on a paid-plan refusal. The refusal card and
 *  the composer both point here, never a price table inside the plugin. */
export const UPGRADE_URL = `${WEB_APP_URL}/settings/upgrade`;
export const MODELS_URL = `${WEB_APP_URL}/models`;
export const AGENTS_URL = `${WEB_APP_URL}/agents`;
export const INSTRUCTIONS_URL = `${WEB_APP_URL}/instructions`;

/** The identity the OpenStreetMap services read (Nominatim's terms require a
 * User-Agent or Referer that identifies the caller): the plugin, named, with a
 * contact the policy can reach. */
export const GEO_USER_AGENT = 'Vinkius/1.0 (Obsidian plugin; https://vinkius.com)';

export const SESSIONS_FOLDER = 'Vinkius/Sessions';
export const ARTIFACTS_FOLDER = 'Vinkius/Artifacts';

/** How often coalesced run frames flush into a render pass. The pass itself
 *  is cheap while the structure is stable, the trace patches its text in
 *  place and the answer is the one full re-render, so the interval reads as
 *  a streaming cadence instead of a stutter (the cloud batches its deltas
 *  at 48 ms; a whole markdown re-parse at that rate would burn the plugin). */
export const RUN_RENDER_FLUSH_MS = 150;

export const SIDEBAR_PAGE_SIZE = 15;

export const ENGINE_REFRESH_MARGIN_MS = 60_000;

/** The knowledge sync map persists on this debounce: every vault event and
 *  poll result changes it, and data.json should not ride each one. */
export const KNOWLEDGE_PERSIST_FLUSH_MS = 2_000;

export const TOKEN_REFRESH_MARGIN_MS = 300_000;