/* The quota regression suite: the knowledge refusal only fires when the error
 * body's machine code reaches `ApiError.code`, and the API names that code in
 * the `error` field for the knowledge vault (KnowledgeQuotaExceeded.php:413).
 * This suite proves the reader (parseErrorBody) pulls it, that prose in `error`
 * never becomes a code, and that the refusal is recognised end-to-end (the card
 * and the engine both gate on it). The live sendRequest rides the fixture, so
 * the org-context 403 path runs the same reading the plugin runs in production.
 * Run: node test-harness/build-bundles.cjs && node test-harness/http-quota-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
require('./renderer-mirror.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const HTTP = requireFromPlugin(path.join(tmp, 'a2ui-check', 'http-bundle.js'));
const { parseErrorBody, ApiError, sendRequest, setRequestFixture } = HTTP;

/* The exact body the server renders for a 413 quota refusal
 * (the Vinkius cloud API): the code rides
 * in `error`, not `code`, and the numbers sit alongside. */
const SERVER_QUOTA_BODY = {
  error: 'knowledge_quota_exceeded',
  message: "This file does not fit in your plan's knowledge storage.",
  usedBytes: 523000000,
  quotaBytes: 524288000,
  fileBytes: 4096,
};

function testQuotaCodeExtracted() {
  const detail = parseErrorBody(413, SERVER_QUOTA_BODY);
  assert.equal(detail.status, 413);
  assert.equal(detail.code, 'knowledge_quota_exceeded');
  assert.equal(detail.message, "This file does not fit in your plan's knowledge storage.");
}

function testQuotaNumbersRideTheDetail() {
  const detail = parseErrorBody(413, SERVER_QUOTA_BODY);
  assert.deepStrictEqual(detail.quota, { usedBytes: 523000000, quotaBytes: 524288000, fileBytes: 4096 });
  const error = new ApiError(detail);
  assert.deepStrictEqual(error.quota, { usedBytes: 523000000, quotaBytes: 524288000, fileBytes: 4096 });

  // A refusal without the numbers reads clean: undefined on the detail, null
  // on the error, no crash anywhere.
  const bare = parseErrorBody(413, { error: 'knowledge_quota_exceeded', message: 'full' });
  assert.equal(bare.quota, undefined);
  assert.equal(new ApiError(bare).quota, null);

  // A server that stringifies its integers still rides the numbers.
  const stringified = parseErrorBody(413, { ...SERVER_QUOTA_BODY, usedBytes: '523000000', quotaBytes: '524288000', fileBytes: '4096' });
  assert.deepStrictEqual(stringified.quota, { usedBytes: 523000000, quotaBytes: 524288000, fileBytes: 4096 });
}

function testCodeTakesPrecedence() {
  // When both channels are present, `code` wins and stays the source of truth.
  const detail = parseErrorBody(403, { code: 'not_a_member', error: 'seat_suspended' });
  assert.equal(detail.code, 'not_a_member');

  // A machine code with no message still fills the code; the message falls back
  // to the code text the server sent (secondary; the store shows its own copy).
  const errorOnly = parseErrorBody(429, { error: 'throttled' });
  assert.equal(errorOnly.code, 'throttled');
  assert.equal(errorOnly.message, 'throttled');
}

function testCodeChannelValidatedAsMachineToken() {
  // The `code` channel carries the same rule as `error`: a bare lowercase token
  // is a code, a sentence is not. When `code` holds prose, the `error` channel
  // is the fallback; when both hold prose, nothing becomes a code.
  const mixed = parseErrorBody(402, { code: 'Paid Plan Required', error: 'paid_plan_required' });
  assert.equal(mixed.code, 'paid_plan_required');

  const bothProse = parseErrorBody(422, { code: 'Not Found', error: 'Unauthenticated.' });
  assert.equal(bothProse.code, null);
  assert.equal(bothProse.message, 'Unauthenticated.');

  // Short tokens pose as nothing: under the three-character floor they never
  // become codes, in either channel.
  assert.equal(parseErrorBody(422, { code: '2' }).code, null);
  assert.equal(parseErrorBody(422, { error: 'a' }).code, null);
}

function testProseNeverBecomesCode() {
  // The server uses `error` for human sentences too; none of these should turn
  // into a machine code the store could branch on.
  const proseBodies = [
    { error: 'Not Found' },
    { error: 'Unauthenticated.' },
    { error: 'No billing account found.' },
    { error: 'This plan is not available for your account.' },
    { error: 'You already have an active subscription. To change your plan, use the plan change flow.' },
  ];
  for (const body of proseBodies) {
    const detail = parseErrorBody(422, body);
    assert.equal(detail.code, null, `prose must not become a code: ${JSON.stringify(body)}`);
    assert.equal(detail.message, body.error, 'the prose stays the message');
  }
}

function testDetailsFillTheMessage() {
  // Laravel validation bodies name the field, not the sentence: when no
  // explicit message rides, the first field message becomes the message.
  const detail = parseErrorBody(422, { error: 'validation', details: { email: ['The email field is required.'] } });
  assert.equal(detail.code, 'validation');
  assert.equal(detail.message, 'The email field is required.');

  // An explicit message always wins over the field prose.
  const explicit = parseErrorBody(422, { error: 'validation', message: 'Check your answers.', details: { email: ['The email field is required.'] } });
  assert.equal(explicit.message, 'Check your answers.');
}

function testNonStringAndEmpty() {
  // A malformed or empty body leaves the code null and the status the default.
  assert.equal(parseErrorBody(500, null).code, null);
  assert.equal(parseErrorBody(500, 'plain text').code, null);
  const empty = parseErrorBody(422, { error: '', message: '' });
  assert.equal(empty.code, null);
}

function testQuotaCodeIsRecognisedAsRefusal() {
  const detail = parseErrorBody(413, SERVER_QUOTA_BODY);
  const fq = new ApiError(detail);
  assert.equal(fq.code, 'knowledge_quota_exceeded');
  assert.equal(fq.isRefusal(), true);

  // A prose error stays a non-refusal: no machine code, nothing to branch on.
  const fqProse = new ApiError(parseErrorBody(422, { error: 'No billing account found.' }));
  assert.equal(fqProse.code, null);
  assert.equal(fqProse.isRefusal(), false);
}

/* The paid-plan refusal: the server names the upgrade path with `upgrade_url`,
 * and the plugin rides it instead of hard-coding a link (the refusal card and
 * the composer both read it). A refusal without the URL reads clean (null). */
function testUpgradeUrlExtracted() {
  const detail = parseErrorBody(403, {
    message: 'This feature requires a paid plan subscription.',
    error: 'paid_plan_required',
    code: 'paid_plan_required',
    upgrade_url: 'https://cloud.vinkius.com/settings/upgrade',
  });
  assert.equal(detail.code, 'paid_plan_required');
  assert.equal(detail.upgradeUrl, 'https://cloud.vinkius.com/settings/upgrade');
  const err = new ApiError(detail);
  assert.equal(err.upgradeUrl, 'https://cloud.vinkius.com/settings/upgrade');
  assert.equal(err.isRefusal(), true);

  // A refusal without an upgrade link: undefined on the detail, null on the
  // error, so a caller falls back to the app's own upgrade page.
  const bare = parseErrorBody(403, { error: 'paid_plan_required' });
  assert.equal(bare.upgradeUrl, undefined);
  assert.equal(new ApiError(bare).upgradeUrl, null);
}

/* The live sendRequest against the fixture: the org-context 403 path reads the
 * `error` channel end to end (ResolveOrganizationContext sends
 * `not_a_member`/`seat_suspended`/`no_organization` there). */
async function testSendRequestReadsOrgRefusals() {
  const deps = {
    onUnauthorized: async () => null,
    onOrganizationLost: async () => null,
  };

  setRequestFixture(() => ({ status: 200, text: '{"ok":true}', json: { ok: true } }));
  const ok = await sendRequest('https://api.example.com/health', { method: 'GET' }, deps);
  assert.deepStrictEqual(ok, { ok: true });

  let lostCalls = 0;
  setRequestFixture(() => ({ status: 403, text: JSON.stringify({ error: 'not_a_member', message: 'You are not a member of this organization.' }), json: null }));
  await assert.rejects(
    () => sendRequest('https://api.example.com/knowledge/usage', { method: 'GET' }, { ...deps, onOrganizationLost: async () => { lostCalls += 1; return null; } }),
    (error) => {
      assert.equal(lostCalls, 1, 'the org-lost hook fires for not_a_member');
      return error instanceof ApiError && error.code === 'not_a_member' && error.status === 403;
    },
  );

  // Prose 403: no org hook, the message stays the prose.
  setRequestFixture(() => ({ status: 403, text: JSON.stringify({ error: 'Forbidden' }), json: null }));
  await assert.rejects(
    () => sendRequest('https://api.example.com/knowledge/usage', { method: 'GET' }, deps),
    (error) => {
      assert.equal(lostCalls, 1, 'a prose 403 must not fire the org hook');
      return error instanceof ApiError && error.code === null && error.message === 'Forbidden';
    },
  );

  setRequestFixture(null);
}

/* The live sendRequest against the fixture: a paid-plan mint refusal (the
 * control plane's 403 `paid_plan_required`) carries the upgrade path end to
 * end, so the refusal card can point the person at the app. */
async function testSendRequestCarriesUpgradeUrl() {
  const deps = { onUnauthorized: async () => null };

  setRequestFixture(() => ({
    status: 403,
    text: JSON.stringify({
      message: 'This feature requires a paid plan subscription.',
      error: 'paid_plan_required',
      code: 'paid_plan_required',
      upgrade_url: 'https://cloud.vinkius.com/settings/upgrade',
    }),
    json: null,
  }));
  await assert.rejects(
    () => sendRequest('https://api.vinkius.com/agents/session', { method: 'POST' }, deps),
    (error) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.code, 'paid_plan_required');
      assert.equal(error.status, 403);
      assert.equal(error.upgradeUrl, 'https://cloud.vinkius.com/settings/upgrade');
      assert.equal(error.isRefusal(), true);
      return true;
    },
  );

  setRequestFixture(null);
}

(async () => {
  testQuotaCodeExtracted();
  console.log('PASS quota code extracted from error field');
  testQuotaNumbersRideTheDetail();
  console.log('PASS quota numbers ride the detail and the error');
  testCodeTakesPrecedence();
  console.log('PASS code channel precedence');
  testCodeChannelValidatedAsMachineToken();
  console.log('PASS code channel validated as a machine token');
  testProseNeverBecomesCode();
  console.log('PASS prose never becomes a code');
  testDetailsFillTheMessage();
  console.log('PASS details fill the message');
  testNonStringAndEmpty();
  console.log('PASS empty and non-object bodies');
  testQuotaCodeIsRecognisedAsRefusal();
  console.log('PASS quota recognised as a refusal');
  testUpgradeUrlExtracted();
  console.log('PASS upgrade_url extracted into the refusal detail and error');
  await testSendRequestReadsOrgRefusals();
  console.log('PASS sendRequest reads the org 403 refusals end to end');
  await testSendRequestCarriesUpgradeUrl();
  console.log('PASS sendRequest carries the paid-plan upgrade_url end to end');
  console.log('HTTP QUOTA SMOKE: all assertions passed');
})().catch((error) => {
  console.error('FAIL', error);
  process.exitCode = 1;
});