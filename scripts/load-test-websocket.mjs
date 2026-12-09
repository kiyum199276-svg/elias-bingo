#!/usr/bin/env node
/**
 * Staging-only WebSocket connection load test for ELIAS BINGO.
 *
 * Opens real WebSocket connections to isolated staging game-room IDs.
 * It never purchases cards, debits wallets, starts games, or calls production.
 * Sends PING only; it deliberately does not request room/player/wallet state.
 */
import assert from "node:assert/strict";

const args = new Map(process.argv.slice(2).map((arg) => {
  const [key, ...rest] = arg.replace(/^--/, "").split("=");
  return [key, rest.length ? rest.join("=") : "true"];
}));

if (args.get("confirm-staging") !== "true") {
  throw new Error("Safety stop: pass --confirm-staging to run against staging.");
}

const base = new URL(process.env.STAGING_URL || "https://elias-bingo-staging.elum199276kk.workers.dev");
if (!base.hostname.includes("staging")) {
  throw new Error("Safety stop: STAGING_URL must use a hostname containing 'staging'. Production is not allowed.");
}

const players = Number(args.get("players") || 2000);
const games = Number(args.get("games") || 20);
const batchSize = Number(args.get("batch") || 10);
const batchDelayMs = Number(args.get("batch-delay-ms") || 1000);
const timeoutMs = Number(args.get("timeout-ms") || 20000);
const holdMs = Number(args.get("hold-ms") || process.env.HOLD_MS || 10000);
const shardId = String(process.env.SHARD_ID || "single").replace(/[^a-zA-Z0-9-]/g, "").slice(0, 32);
const runId = String(process.env.GITHUB_RUN_ID || Date.now().toString(36));

assert.ok(Number.isInteger(players) && players > 0 && players <= 10000, "--players must be 1–10000");
assert.ok(Number.isInteger(games) && games > 0 && games <= 100, "--games must be 1–100");
assert.ok(Number.isInteger(batchSize) && batchSize > 0 && batchSize <= 200, "--batch must be 1–200");
assert.ok(Number.isInteger(batchDelayMs) && batchDelayMs >= 0 && batchDelayMs <= 10000, "--batch-delay-ms must be 0–10000");
assert.ok(players >= games, "players must be at least the number of games");
assert.ok(Number.isInteger(holdMs) && holdMs >= 1000 && holdMs <= 180000, "--hold-ms/HOLD_MS must be 1000–180000");

const wsBase = new URL(base);
wsBase.protocol = wsBase.protocol === "https:" ? "wss:" : "ws:";
const sockets = [];
let failed = 0;
const failuresByRoom = new Map();
const failureSamples = [];

function closeSockets(reason = "Staging load test stopped") {
  for (const socket of sockets) {
    try {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(1000, reason);
      }
    } catch {}
  }
}

function connect(playerIndex) {
  const gameIndex = playerIndex % games;
  const gameId = `scale-test-${runId}-shard-${shardId}-game-${gameIndex + 1}`;
  const url = new URL(`/room/${gameId}`, wsBase);
  const ws = new WebSocket(url);
  sockets.push(ws);

  return new Promise((resolve, reject) => {
    let gotPong = false;
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        const room = `game-${gameIndex + 1}`;
        failuresByRoom.set(room, (failuresByRoom.get(room) || 0) + 1);
        if (failureSamples.length < 30) failureSamples.push(error.message);
        reject(error);
      } else resolve();
    };

    const timer = setTimeout(() => finish(new Error(`Player ${playerIndex + 1}: timed out waiting for PONG`)), timeoutMs);

    ws.addEventListener("open", () => {
      ws.send(JSON.stringify({ type: "PING" }));
    }, { once: true });

    ws.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        finish(new Error(`Player ${playerIndex + 1}: invalid JSON response`));
        return;
      }
      if (message.type === "PONG") gotPong = true;
      if (gotPong) finish();
    });

    ws.addEventListener("error", (event) => {
      const detail = event?.message || event?.error?.message || "browser WebSocket API provided no handshake detail";
      finish(new Error(`Player ${playerIndex + 1} (${url.pathname}): WebSocket error; state=${ws.readyState}; detail=${detail}`));
    }, { once: true });
    ws.addEventListener("close", (event) => {
      if (!settled) finish(new Error(`Player ${playerIndex + 1} (${url.pathname}): closed before PONG; code=${event.code}; clean=${event.wasClean}; reason=${String(event.reason || "").slice(0,120)}`));
    }, { once: true });
  });
}

console.log(`Staging WebSocket capacity test: ${players} total connections across ${games} isolated rooms; batch=${batchSize}; delay=${batchDelayMs}ms; shard=${shardId}; hold=${holdMs}ms.`);
console.log("Safety: PING/PONG only; no room, player, or wallet state is requested.");
console.log(`Target: ${wsBase.origin}`);

// Check Cloudflare's HTTP response before opening any WebSockets. If the
// workers.dev hostname is rate-limited, stop here instead of adding traffic.
const healthResponse = await fetch(new URL("/", base), { signal: AbortSignal.timeout(15000) });
const healthBody = await healthResponse.text();
console.log(JSON.stringify({
  preflight: true,
  status: healthResponse.status,
  server: healthResponse.headers.get("server"),
  cfRay: healthResponse.headers.get("cf-ray"),
  retryAfter: healthResponse.headers.get("retry-after"),
  contentType: healthResponse.headers.get("content-type"),
  bodyPreview: healthBody.slice(0, 400)
}));
if (!healthResponse.ok || healthBody !== "ELIAS BINGO SERVER ONLINE") {
  throw new Error(`Staging preflight failed (HTTP ${healthResponse.status}); WebSocket load was not started.`);
}

const startedAt = Date.now();
for (let offset = 0; offset < players; offset += batchSize) {
  const end = Math.min(offset + batchSize, players);
  const results = await Promise.allSettled(
    Array.from({ length: end - offset }, (_, i) => connect(offset + i))
  );
  for (const result of results) {
    if (result.status === "rejected") {
      failed++;
      console.error(result.reason?.message || result.reason);
    }
  }
  console.log(`Completed ramp batch through ${end}/${players}; failures: ${failed}`);

  // Fail closed on the first bad batch. Do not continue hammering a blocked
  // edge or create more Durable Object traffic after a handshake failure.
  if (failed) {
    closeSockets("Staging load test aborted after failed batch");
    break;
  }
  if (end < players && batchDelayMs) {
    await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
  }
}

const connected = sockets.filter((socket) => socket.readyState === WebSocket.OPEN).length;
console.log(`Handshake ramp completed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s.`);
console.log(`Open sockets: ${connected}/${players}; failed checks: ${failed}.`);
if (failed) {
  console.log(`Failures by room: ${JSON.stringify(Object.fromEntries([...failuresByRoom.entries()].sort((a,b)=>b[1]-a[1])))}`);
  console.log(`First failure samples: ${JSON.stringify(failureSamples)}`);
} else {
  await new Promise((resolve) => setTimeout(resolve, holdMs));
  closeSockets("Staging load test complete");
}

if (failed > 0 || connected !== players) {
  process.exitCode = 1;
  console.error("LOAD TEST FAILED: investigate the first failing batch before increasing traffic.");
} else {
  console.log("CONNECTION TEST PASSED. This verifies connection capacity only, not full gameplay or payment correctness.");
}
