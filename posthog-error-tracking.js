(function () {
  "use strict";
  const isPreview = /(^|\.)pages\.dev$/i.test(location.hostname) ||
    (location.hostname === "localhost" && location.protocol !== "capacitor:") || location.hostname === "127.0.0.1";
  const workerOrigin = isPreview ? "https://elias-bingo-staging.elum199276kk.workers.dev" : "https://elias-bingo.elum199276kk.workers.dev";
  const workerHost = new URL(workerOrigin).hostname;
  const pendingErrors = []; let initialized = false;
  function sanitizeText(value) {
    return String(value || "Application error")
      .replace(/\b0[79]\d{8}\b/g, "[redacted-phone]").replace(/\b\d{7,}\b/g, "[redacted-number]")
      .replace(/\b(password|token|authorization|account(?:number)?)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
      .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]");
  }
  function capture(error, details) {
    const original = error instanceof Error ? error : new Error(String(error || "Application error"));
    const normalized = new Error(sanitizeText(original.message)); normalized.name = String(original.name || "Error");
    if (original.stack) normalized.stack = sanitizeText(original.stack);
    if (!initialized) { if (pendingErrors.length < 25) pendingErrors.push([normalized, details || {}]); return; }
    try {
      if (!window.posthog || typeof window.posthog.captureException !== "function") return;
      window.posthog.captureException(normalized, Object.assign({ service: "elias-bingo-web" }, details || {}));
    } catch (_) { /* Monitoring must never interrupt game or payment flows. */ }
  }
  function earlyErrorHandler(event) {
    let sourceFile = "unknown"; try { if (event.filename) sourceFile = new URL(event.filename, location.href).pathname; } catch (_) {}
    capture(event.error || new Error(event.message || "Uncaught browser error"), { error_kind: "browser_error", source_file: sourceFile });
  }
  function earlyRejectionHandler(event) { capture(event.reason || new Error("Unhandled promise rejection"), { error_kind: "unhandled_promise_rejection" }); }
  window.addEventListener("error", earlyErrorHandler); window.addEventListener("unhandledrejection", earlyRejectionHandler);
  function installApiFailureMonitoring() {
    if (typeof window.fetch !== "function" || window.fetch.__eliasBingoPostHog) return;
    const nativeFetch = window.fetch.bind(window);
    const monitoredFetch = function (input, init) {
      let url;
      try {
        const rawUrl = typeof input === "string" || input instanceof URL ? String(input) : input && input.url;
        url = new URL(rawUrl, location.href);
      } catch (_) { return nativeFetch(input, init); }
      if (url.hostname !== workerHost || url.pathname === "/observability/posthog-config") return nativeFetch(input, init);
      const method = String(init && init.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
      return nativeFetch(input, init).then(function (response) {
        if (response.status >= 500) capture(new Error("Worker API returned HTTP " + response.status), {
          error_kind: "api_http_error", request_method: method, request_path: url.pathname, http_status: response.status,
        });
        return response;
      }).catch(function (error) {
        capture(error, { error_kind: "api_network_error", request_method: method, request_path: url.pathname });
        throw error;
      });
    };
    monitoredFetch.__eliasBingoPostHog = true; window.fetch = monitoredFetch;
  }
  function installIframeErrorMonitoring() {
    document.querySelectorAll("iframe").forEach(function (frame) {
      let attachedWindow = null;
      function attach() {
        try {
          const frameWindow = frame.contentWindow; if (!frameWindow || frameWindow === attachedWindow) return;
          attachedWindow = frameWindow; const framePath = new URL(frame.src, location.href).pathname;
          frameWindow.addEventListener("error", function (event) {
            capture(event.error || new Error(event.message || "Embedded game frame error"), { error_kind: "iframe_error", frame_path: framePath });
          });
          frameWindow.addEventListener("unhandledrejection", function (event) {
            capture(event.reason || new Error("Unhandled promise rejection in embedded game frame"), { error_kind: "iframe_unhandled_rejection", frame_path: framePath });
          });
        } catch (_) { /* Cross-origin frames are intentionally not inspected. */ }
      }
      frame.addEventListener("load", attach);
      try { if (frame.contentDocument && frame.contentDocument.readyState === "complete") attach(); } catch (_) {}
    });
  }
  function loadPostHog(token, host) {
    !function (t, e) {
      var o, n, p, r;
      e.__SV || (window.posthog && window.posthog.__loaded) || (
        window.posthog = e, e._i = [],
        e.init = function (i, s, a) {
          function g(t, e) { var o = e.split("."); 2 == o.length && (t = t[o[0]], e = o[1]); t[e] = function () { t.push([e].concat(Array.prototype.slice.call(arguments, 0))); }; }
          p || (p = t.createElement("script"), p.type = "text/javascript", p.crossOrigin = "anonymous", p.async = !0,
            p.src = s.api_host.replace(".i.posthog.com", "-assets.i.posthog.com") + "/static/array.js",
            p.onerror = function () { p = null; }, (r = t.getElementsByTagName("script")[0]).parentNode.insertBefore(p, r));
          var u = e;
          for (void 0 !== a ? u = e[a] = [] : a = "posthog", u.people = u.people || [],
            Object.defineProperty(u, "toString", { configurable: !0, enumerable: !0, writable: !0, value: function (t) { var e = "posthog"; return "posthog" !== a && (e += "." + a), t || (e += " (stub)"), e; } }),
            Object.defineProperty(u.people, "toString", { configurable: !0, enumerable: !0, writable: !0, value: function () { return u.toString(1) + " (stub)"; } }),
            o = "init capture captureException register register_once register_for_session unregister unregister_for_session identify reset get_distinct_id get_session_id".split(" "),
            n = 0; n < o.length; n++) g(u, o[n]);
          e._i.push([i, s, a]);
        }, e.__SV = 1
      );
    }(document, window.posthog || []);
    window.posthog.init(token, {
      api_host: host, defaults: "2026-08-30", autocapture: false,
      capture_pageview: false, capture_pageleave: false, capture_exceptions: true, disable_session_recording: true,
      before_send: function (event) {
        const properties = event && event.properties;
        if (properties) {
          ["$current_url", "$referrer"].forEach(function (key) {
            if (typeof properties[key] !== "string") return;
            try {
              const url = new URL(properties[key], location.href);
              properties[key] = sanitizeText(url.origin + url.pathname);
            } catch (_) {
              properties[key] = sanitizeText(properties[key].split(/[?#]/)[0]);
            }
          });
          if (typeof properties.$pathname === "string") properties.$pathname = sanitizeText(properties.$pathname.split(/[?#]/)[0]);
          const exceptions = properties.$exception_list;
          if (Array.isArray(exceptions)) exceptions.forEach(function (exception) {
            if (!exception) return;
            if (typeof exception.value === "string") exception.value = sanitizeText(exception.value);
            const frames = exception.stacktrace && exception.stacktrace.frames;
            if (Array.isArray(frames)) frames.forEach(function (frame) {
              if (frame && typeof frame.source === "string") frame.source = sanitizeText(frame.source.split(/[?#]/)[0]);
            });
          });
        }
        return event;
      },
    });
    initialized = true; window.removeEventListener("error", earlyErrorHandler); window.removeEventListener("unhandledrejection", earlyRejectionHandler);
    while (pendingErrors.length) { const item = pendingErrors.shift(); capture(item[0], item[1]); }
  }
  installApiFailureMonitoring(); installIframeErrorMonitoring();
  fetch(workerOrigin + "/observability/posthog-config", { method: "GET", mode: "cors", credentials: "omit", cache: "no-store" })
    .then(function (response) { if (!response.ok) throw new Error("PostHog config endpoint returned HTTP " + response.status); return response.json(); })
    .then(function (config) {
      if (!config || !config.enabled || !config.token || !config.host) {
        if (location.hostname === "localhost" || /(^|\.)pages\.dev$/i.test(location.hostname)) console.error("POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured");
        return;
      }
      loadPostHog(config.token, config.host);
    }).catch(function (error) {
      if (location.hostname === "localhost" || /(^|\.)pages\.dev$/i.test(location.hostname)) console.error("PostHog error monitoring could not initialize", error);
    });
})();
