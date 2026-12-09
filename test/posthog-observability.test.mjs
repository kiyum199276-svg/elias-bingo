import test from "node:test";
import assert from "node:assert/strict";
import { captureWorkerException, createPosthogClient, createPosthogConfigResponse, sanitizeErrorText } from "../src/posthog-observability.mjs";
test("missing PostHog token leaves the Worker client disabled", () => { assert.equal(createPosthogClient(class {}, {}, {}), null); });
test("Worker client uses edge-safe immediate flush and request waitUntil", () => {
  let constructed; class FakePostHog { constructor(token, options) { constructed = { token, options }; } }
  let waitUntilThis = null; const waitUntil = function () { waitUntilThis = this; }; const ctx = { waitUntil };
  const client = createPosthogClient(FakePostHog, { POSTHOG_PROJECT_TOKEN: "phc_public_project_key", POSTHOG_HOST: "https://us.i.posthog.com" }, ctx);
  assert.ok(client); assert.equal(constructed.token, "phc_public_project_key");
  assert.equal(constructed.options.flushAt, 1); assert.equal(constructed.options.flushInterval, 0);
  constructed.options.waitUntil(); assert.equal(waitUntilThis, ctx);
});
test("config endpoint returns only public PostHog configuration and CORS headers", async () => {
  const response = createPosthogConfigResponse({ POSTHOG_PROJECT_TOKEN: "phc_public_project_key", POSTHOG_HOST: "https://us.i.posthog.com", POSTHOG_ENVIRONMENT: "staging", OWNER_PASSWORD: "must-not-leak" }, new Request("https://worker.example/observability/posthog-config"));
  assert.equal(response.status, 200); assert.equal(response.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(await response.json(), { enabled: true, token: "phc_public_project_key", host: "https://us.i.posthog.com", environment: "staging" });
});
test("config endpoint supports preflight and rejects non-GET requests", () => {
  assert.equal(createPosthogConfigResponse({}, new Request("https://worker.example/observability/posthog-config", { method: "OPTIONS" })).status, 204);
  assert.equal(createPosthogConfigResponse({}, new Request("https://worker.example/observability/posthog-config", { method: "POST" })).status, 405);
});
test("worker exception capture sends safe route metadata without request secrets", () => {
  let captured; const error = new Error("database failed"); const posthog = { captureException: (...args) => { captured = args; } };
  assert.equal(captureWorkerException(posthog, error, { environment: "staging", method: "POST", path: "/owner/admins", stage: "admin-create", phone: "0912345678", password: "do-not-send" }), true);
  assert.notEqual(captured[0], error); assert.equal(captured[0].message, "database failed");
  assert.deepEqual(captured[1].properties, { $process_person_profile: false, service: "elias-bingo-worker", environment: "staging", request_method: "POST", request_path: "/owner/admins", error_stage: "admin-create" });
  assert.equal(JSON.stringify(captured).includes("0912345678"), false); assert.equal(JSON.stringify(captured).includes("do-not-send"), false);
});
test("error text redacts Ethiopian phone numbers, long identifiers, and credentials", () => {
  assert.equal(sanitizeErrorText("failed for 0912345678 id 123456789 password=secret Bearer abc.def"), "failed for [redacted-phone] id [redacted-number] password=[redacted] Bearer [redacted]");
});
test("PostHog capture failures never replace the application error", () => {
  assert.equal(captureWorkerException({ captureException() { throw new Error("ingestion unavailable"); } }, new Error("original")), false);
});

test("PostHog constructor failures do not interrupt Worker requests", () => {
  class BrokenPostHog { constructor() { throw new Error("SDK unavailable"); } }
  assert.equal(createPosthogClient(BrokenPostHog, { POSTHOG_PROJECT_TOKEN: "phc_public_project_key" }, {}), null);
});

test("browser monitor sends exceptions only and strips URL query data", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../posthog-error-tracking.js", import.meta.url), "utf8");
  assert.match(source, /autocapture: false/);
  assert.match(source, /capture_pageview: false/);
  assert.match(source, /capture_exceptions: true/);
  assert.match(source, /disable_session_recording: true/);
  assert.match(source, /\$current_url/);
  assert.match(source, /url\.origin \+ url\.pathname/);
});
