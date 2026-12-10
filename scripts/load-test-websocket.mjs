#!/usr/bin/env node
/**
 * Staging-only sustained WebSocket capacity test for ELIAS BINGO.
 * Opens isolated-room WebSockets and sends application PING/PONG heartbeats.
 * It never purchases cards, debits wallets, starts games, or calls production.
 */
import assert from "node:assert/strict";
import { writeFileSync, appendFileSync } from "node:fs";

const args = new Map(process.argv.slice(2).map((arg) => {
  const [key, ...rest] = arg.replace(/^--/, "").split("=");
  return [key, rest.length ? rest.join("=") : "true"];
}));
if (args.get("confirm-staging") !== "true") throw new Error("Safety stop: pass --confirm-staging.");
const base = new URL(process.env.STAGING_URL || "https://elias-bingo-staging.elum199276kk.workers.dev");
if (!base.hostname.includes("staging")) throw new Error("Safety stop: STAGING_URL must contain 'staging'. Production is forbidden.");

const players = Number(args.get("players") || 2000);
const games = Number(args.get("games") || 20);
const batchSize = Number(args.get("batch") || 10);
const batchDelayMs = Number(args.get("batch-delay-ms") || 1000);
const timeoutMs = Number(args.get("timeout-ms") || 20000);
const holdMs = Number(args.get("hold-ms") || process.env.HOLD_MS || 10000);
const heartbeatIntervalMs = Number(args.get("heartbeat-interval-ms") || 15000);
const heartbeatTimeoutMs = Number(args.get("heartbeat-timeout-ms") || 10000);
const shardId = String(process.env.SHARD_ID || "single").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 32);
const runId = String(process.env.GITHUB_RUN_ID || Date.now().toString(36));
assert.ok(Number.isInteger(players) && players > 0 && players <= 10000, "--players must be 1–10000");
assert.ok(Number.isInteger(games) && games > 0 && games <= 100, "--games must be 1–100");
assert.ok(Number.isInteger(batchSize) && batchSize > 0 && batchSize <= 200, "--batch must be 1–200");
assert.ok(Number.isInteger(batchDelayMs) && batchDelayMs >= 0 && batchDelayMs <= 10000, "--batch-delay-ms must be 0–10000");
assert.ok(players >= games, "players must be at least games");
assert.ok(Number.isInteger(holdMs) && holdMs >= 1000 && holdMs <= 180000, "--hold-ms must be 1000–180000");
assert.ok(Number.isInteger(heartbeatIntervalMs) && heartbeatIntervalMs >= 1000 && heartbeatIntervalMs <= 60000, "heartbeat interval must be 1000–60000");
assert.ok(Number.isInteger(heartbeatTimeoutMs) && heartbeatTimeoutMs >= 1000 && heartbeatTimeoutMs <= 60000, "heartbeat timeout must be 1000–60000");

const wsBase = new URL(base);
wsBase.protocol = wsBase.protocol === "https:" ? "wss:" : "ws:";
const sockets = [];
const records = [];
const failureSamples = [];
const latencyMs = [];
const roomDisconnects = {};
let failed = 0;
let unexpectedDisconnects = 0;
let heartbeatSent = 0;
let heartbeatReceived = 0;
let intentionalClose = false;
let heartbeatTimer;
let rampStartedAt;
let holdStartedAt;
let holdEndedAt;

function sampleFailure(message) {
  failed++;
  if (failureSamples.length < 30) failureSamples.push(message);
  console.error(message);
}
function closeSockets(reason = "Staging load test complete") {
  intentionalClose = true;
  clearInterval(heartbeatTimer);
  for (const socket of sockets) {
    try {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close(1000, reason);
    } catch {}
  }
}
function connect(playerIndex) {
  const gameIndex = playerIndex % games;
  const gameId = `scale-test-${runId}-shard-${shardId}-game-${gameIndex + 1}`;
  const url = new URL(`/room/${gameId}`, wsBase);
  const ws = new WebSocket(url);
  sockets.push(ws);
  const record = { player: playerIndex + 1, game: gameIndex + 1, gameId, socket: ws, openedAt: null, pendingAt: null, nextPingAt: null, initialPong: false, closed: false };
  records.push(record);

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(`Player ${playerIndex + 1}: timed out waiting for initial PONG`)), timeoutMs);

    ws.addEventListener("open", () => {
      record.openedAt = Date.now();
      record.pendingAt = Date.now();
      record.nextPingAt = record.openedAt + heartbeatIntervalMs + ((playerIndex * 37) % heartbeatIntervalMs);
      ws.send(JSON.stringify({ type: "PING" }));
      heartbeatSent++;
    }, { once: true });
    ws.addEventListener("message", (event) => {
      let message;
      try { message = JSON.parse(String(event.data)); }
      catch { sampleFailure(`Player ${playerIndex + 1}: invalid JSON response`); finish(new Error("invalid JSON response")); return; }
      if (message.type !== "PONG" || record.pendingAt === null) return;
      const latency = Date.now() - record.pendingAt;
      latencyMs.push(latency);
      heartbeatReceived++;
      record.pendingAt = null;
      if (!record.initialPong) {
        record.initialPong = true;
        finish();
      }
    });
    ws.addEventListener("error", () => {
      const message = `Player ${playerIndex + 1} (${url.pathname}): WebSocket error; state=${ws.readyState}`;
      if (!settled) finish(new Error(message));
      else if (!intentionalClose) sampleFailure(message);
    });
    ws.addEventListener("close", (event) => {
      record.closed = true;
      record.closedAt = Date.now();
      record.closeCode = event.code;
      record.wasClean = event.wasClean;
      const roomKey = String(record.game);
      const room = roomDisconnects[roomKey] || (roomDisconnects[roomKey] = { gameId: record.gameId, disconnects: 0, firstAt: null, lastAt: null, closeCodes: {} });
      room.disconnects++;
      room.firstAt = room.firstAt || record.closedAt;
      room.lastAt = record.closedAt;
      room.closeCodes[String(event.code)] = (room.closeCodes[String(event.code)] || 0) + 1;
      if (!intentionalClose) {
        unexpectedDisconnects++;
        const message = `Player ${playerIndex + 1} disconnected; code=${event.code}; clean=${event.wasClean}; reason=${String(event.reason || "").slice(0,120)}`;
        if (!settled) finish(new Error(message));
        else sampleFailure(message);
      } else if (!settled) finish(new Error("socket closed before initial PONG"));
    }, { once: true });
  });
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}
function writeResults(summary) {
  const json = JSON.stringify(summary, null, 2);
  writeFileSync("websocket-capacity-results.json", json + "\n");
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      "## Staging WebSocket capacity results",
      "",
      "| Metric | Result |",
      "|---|---:|",
      `| Target connections | ${summary.targetPlayers} |`,
      `| Peak open sockets | ${summary.peakOpenSockets} |`,
      `| Final open sockets before cleanup | ${summary.finalOpenSockets} |`,
      `| Unexpected disconnects | ${summary.unexpectedDisconnects} |`,
      `| Heartbeats sent / received | ${summary.heartbeatsSent} / ${summary.heartbeatsReceived} |`,
      `| Heartbeat latency p50 / p95 / p99 | ${summary.heartbeatLatencyMs.p50} / ${summary.heartbeatLatencyMs.p95} / ${summary.heartbeatLatencyMs.p99} ms |`,
      `| Hold duration | ${summary.holdDurationMs} ms |`,
      `| Result | ${summary.passed ? "PASS" : "FAIL"} |`,
      ""
    ].join("\n") + "\n");
  }
}

console.log(`STAGING ONLY: target=${wsBase.origin}; players=${players}; rooms=${games}; batch=${batchSize}; delay=${batchDelayMs}ms; hold=${holdMs}ms; heartbeat=${heartbeatIntervalMs}ms.`);
console.log("Safety: PING/PONG only; no game, player, card, or wallet state is requested.");
const healthResponse = await fetch(new URL("/", base), { signal: AbortSignal.timeout(15000) });
const healthBody = await healthResponse.text();
const pageTitle = healthBody.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() || null;
const responseText = healthBody.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/\s+/g, " ").trim();
const cloudflareErrorCode = responseText.match(/(?:error\s*code\s*[:#]?\s*|error\s+)(10\d{2})/i)?.[1] || null;
const preflight = {
  ok: healthResponse.ok && healthBody === "ELIAS BINGO SERVER ONLINE",
  status: healthResponse.status,
  server: healthResponse.headers.get("server"),
  cfRay: healthResponse.headers.get("cf-ray"),
  retryAfter: healthResponse.headers.get("retry-after"),
  pageTitle,
  cloudflareErrorCode,
  responseText: responseText.slice(0, 2500)
};
console.log("STAGING PREFLIGHT " + JSON.stringify(preflight));
if (!preflight.ok) {
  writeResults({
    runId, target: wsBase.origin, targetPlayers: players, rooms: games,
    preflight, rampDurationMs: 0, peakOpenSockets: 0, finalOpenSockets: 0,
    unexpectedDisconnects: 0, heartbeatsSent: 0, heartbeatsReceived: 0,
    heartbeatLatencyMs: { p50: null, p95: null, p99: null, samples: 0 },
    holdDurationMs: 0, failures: 1,
    failureSamples: [`Staging preflight blocked with HTTP ${healthResponse.status}; no WebSockets were opened.`],
    passed: false
  });
  throw new Error(`Staging preflight failed (HTTP ${healthResponse.status}); no WebSocket load started.`);
}

rampStartedAt = Date.now();
for (let offset = 0; offset < players; offset += batchSize) {
  const end = Math.min(offset + batchSize, players);
  const results = await Promise.allSettled(Array.from({ length: end - offset }, (_, i) => connect(offset + i)));
  for (const result of results) if (result.status === "rejected") sampleFailure(result.reason?.message || String(result.reason));
  const openNow = sockets.filter((socket) => socket.readyState === WebSocket.OPEN).length;
  console.log(`Ramp ${end}/${players}; open=${openNow}; failures=${failed}`);
  if (failed) break;
  if (end < players && batchDelayMs) await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
}
const rampDurationMs = Date.now() - rampStartedAt;
const peakOpenSockets = sockets.filter((socket) => socket.readyState === WebSocket.OPEN).length;
let finalOpenSockets = peakOpenSockets;

if (!failed && peakOpenSockets === players) {
  holdStartedAt = Date.now();
  heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const record of records) {
      const ws = record.socket;
      if (ws.readyState !== WebSocket.OPEN || record.closed) continue;
      if (record.pendingAt !== null) {
        if (now - record.pendingAt > heartbeatTimeoutMs) {
          sampleFailure(`Player ${record.player}: heartbeat timed out after ${now - record.pendingAt}ms`);
          try { ws.close(4000, "Heartbeat timeout"); } catch {}
        }
        continue;
      }
      if (now >= record.nextPingAt) {
        try {
          record.pendingAt = now;
          record.nextPingAt = now + heartbeatIntervalMs;
          ws.send(JSON.stringify({ type: "PING" }));
          heartbeatSent++;
        } catch (error) {
          sampleFailure(`Player ${record.player}: heartbeat send failed: ${error?.message || error}`);
        }
      }
    }
  }, 250);
  console.log(`All ${players} sockets open. Holding for ${holdMs}ms with continuous staggered PING/PONG heartbeats.`);
  await new Promise((resolve) => setTimeout(resolve, holdMs));
  holdEndedAt = Date.now();
  clearInterval(heartbeatTimer);
  finalOpenSockets = sockets.filter((socket) => socket.readyState === WebSocket.OPEN).length;
} else {
  holdStartedAt = Date.now();
  holdEndedAt = holdStartedAt;
}

const holdDurationMs = holdEndedAt - holdStartedAt;
const summary = {
  runId, target: wsBase.origin, targetPlayers: players, rooms: games,
  rampDurationMs, peakOpenSockets, finalOpenSockets,
  unexpectedDisconnects, roomDisconnects, heartbeatsSent: heartbeatSent, heartbeatsReceived: heartbeatReceived,
  heartbeatLatencyMs: { p50: percentile(latencyMs, 0.50), p95: percentile(latencyMs, 0.95), p99: percentile(latencyMs, 0.99), samples: latencyMs.length },
  holdDurationMs, failures: failed, failureSamples,
  passed: failed === 0 && peakOpenSockets === players && finalOpenSockets === players && unexpectedDisconnects === 0 && holdDurationMs >= holdMs && heartbeatReceived === heartbeatSent
};
writeResults(summary);
console.log("CAPACITY SUMMARY " + JSON.stringify(summary));
closeSockets();
if (!summary.passed) {
  process.exitCode = 1;
  console.error(`LOAD TEST FAILED: ${players.toLocaleString()} sustained connections were not proven.`);
} else {
  console.log("SUSTAINED CONNECTION TEST PASSED. This proves WebSocket connection/heartbeat capacity only, not full gameplay or payment correctness.");
}
