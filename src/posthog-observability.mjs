export function createPosthogClient(PostHog, env, ctx) {
  const token = typeof env?.POSTHOG_PROJECT_TOKEN === "string" ? env.POSTHOG_PROJECT_TOKEN.trim() : "";
  if (!token || typeof PostHog !== "function") return null;
  const options = { host: String(env.POSTHOG_HOST || "https://us.i.posthog.com"), flushAt: 1, flushInterval: 0 };
  if (typeof ctx?.waitUntil === "function") options.waitUntil = ctx.waitUntil.bind(ctx);
  try { return new PostHog(token, options); } catch { return null; }
}
export function createPosthogConfigResponse(env, request) {
  const headers = {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (request?.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request?.method !== "GET") return new Response(JSON.stringify({ error: "Method not allowed." }), { status: 405, headers });
  const token = typeof env?.POSTHOG_PROJECT_TOKEN === "string" ? env.POSTHOG_PROJECT_TOKEN.trim() : "";
  const enabled = Boolean(token);
  return new Response(JSON.stringify({
    enabled, token: enabled ? token : null,
    host: enabled ? String(env.POSTHOG_HOST || "https://us.i.posthog.com") : null,
    environment: enabled ? String(env.POSTHOG_ENVIRONMENT || "unknown") : null,
  }), { status: 200, headers });
}
export function sanitizeErrorText(value) {
  return String(value || "Application error")
    .replace(/\b0[79]\d{8}\b/g, "[redacted-phone]")
    .replace(/\b\d{7,}\b/g, "[redacted-number]")
    .replace(/\b(password|token|authorization|account(?:number)?)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]");
}
export function captureWorkerException(posthog, error, metadata = {}) {
  if (!posthog || typeof posthog.captureException !== "function") return false;
  try {
    const safeError = new Error(sanitizeErrorText(error instanceof Error ? error.message : error));
    safeError.name = String(error?.name || "Error");
    if (error?.stack) safeError.stack = sanitizeErrorText(error.stack);
    posthog.captureException(safeError, { properties: {
      $process_person_profile: false, service: "elias-bingo-worker",
      environment: String(metadata.environment || "unknown"),
      request_method: String(metadata.method || "unknown"),
      request_path: String(metadata.path || "unknown"),
      error_stage: String(metadata.stage || "fetch"),
    }});
    return true;
  } catch { return false; }
}
