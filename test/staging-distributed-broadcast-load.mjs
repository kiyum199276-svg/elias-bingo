#!/usr/bin/env node
/**
 * Distributed live-game broadcast load test for ELIAS BINGO.
 * STAGING ONLY. Uses synthetic accounts and isolated temporary game IDs.
 * Cash card requests are used only to trigger real game-room broadcasts;
 * no wallet debit, deposit, withdrawal, or prize settlement is performed.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

const BASE_URL = process.env.STAGING_URL || "https://elias-bingo-staging.elum199276kk.workers.dev";
const OWNER_PASSWORD = process.env.STAGING_OWNER_PASSWORD;
const RUN_ID = String(process.env.GITHUB_RUN_ID || Date.now());
const SHARD = Number(process.env.SHARD_ID || 1);
const PLAYER_COUNT = Number(process.env.PLAYERS || 2500);
const GAME_COUNT = Number(process.env.GAMES || 25);
const PLAYERS_PER_GAME = PLAYER_COUNT / GAME_COUNT;
const HOLD_MS = Number(process.env.HOLD_MS || 900000);

const base = new URL(BASE_URL);
assert.equal(base.hostname.includes("staging"), true, "Safety stop: only staging hostname is allowed.");
assert.ok(OWNER_PASSWORD && OWNER_PASSWORD.length >= 8, "STAGING_OWNER_PASSWORD secret is required.");
assert.ok(Number.isInteger(SHARD) && SHARD >= 1 && SHARD <= 4, "SHARD_ID must be 1..4.");
assert.ok(Number.isInteger(PLAYER_COUNT) && PLAYER_COUNT === 2500, "Each shard must test exactly 2,500 players.");
assert.ok(Number.isInteger(GAME_COUNT) && GAME_COUNT === 25, "Each shard must use exactly 25 isolated games.");
assert.equal(PLAYERS_PER_GAME, 100, "Each game must contain exactly 100 synthetic players.");
assert.ok(Number.isInteger(HOLD_MS) && HOLD_MS >= 120000 && HOLD_MS <= 900000, "HOLD_MS must be 120000..900000.");

const json = async response => {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.error || JSON.stringify(body)}`);
  return body;
};
const post = (path, token, body) => fetch(new URL(path, BASE_URL), {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body)
});
const randomSecret = (bytes = 24) => randomBytes(bytes).toString("hex");
const phoneFromNumber = n => "09" + String(Math.abs(n) % 100000000).padStart(8, "0");
const runSuffix = RUN_ID.replace(/[^0-9]/g, "").slice(-7).padStart(7, "0");

function makeClient(ws) {
  const queue = [];
  const waiters = [];
  ws.addEventListener("message", event => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const index = waiters.findIndex(w => w.predicate(message));
    if (index >= 0) {
      const waiter = waiters.splice(index, 1)[0];
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else if (message.type === "ROOM_STATE") {
      const previous = queue.findIndex(item => item.type === "ROOM_STATE");
      if (previous >= 0) queue[previous] = message;
      else queue.push(message);
    } else if (queue.length < 30) queue.push(message);
  });
  return {
    ws,
    waitFor(predicate, label, timeoutMs = 30000) {
      const index = queue.findIndex(predicate);
      if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error("Timed out waiting for " + label));
        }, timeoutMs) };
        waiters.push(waiter);
      });
    },
    sendAndWait(payload, predicate, label, timeoutMs = 30000) {
      const pending = this.waitFor(predicate, label, timeoutMs);
      ws.send(JSON.stringify(payload));
      return pending;
    }
  };
}

async function connectAdmin(gameId, token) {
  const wsUrl = BASE_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:") + "/room/" + encodeURIComponent(gameId);
  const ws = new WebSocket(wsUrl);
  const client = makeClient(ws);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Admin WebSocket open timeout")), 20000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Admin WebSocket connection failed")); }, { once: true });
  });
  await client.sendAndWait({ type: "ADMIN_AUTH", token }, m => m.type === "ADMIN_AUTH_OK", "ADMIN_AUTH_OK");
  await client.sendAndWait({ type: "ADMIN_SELECT_GAME_OPTION", gameOptionId: "manual" },
    m => m.type === "GAME_SELECTED" && m.gameOptionId === "manual", "Admin manual lobby selection");
  await client.sendAndWait({ type: "ADMIN_SET_CARD_PRICE", price: 5 },
    m => m.type === "CARD_PRICE_SAVED", "staging-only card price setup");
  return client;
}

async function connectPlayer(gameId, player) {
  const wsUrl = BASE_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:") + "/room/" + encodeURIComponent(gameId);
  let client;
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const ws = new WebSocket(wsUrl);
    client = makeClient(ws);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Player WebSocket open timeout")), 20000);
        ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
        ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Player WebSocket connection failed before open")); }, { once: true });
        ws.addEventListener("close", event => {
          if (ws.readyState !== WebSocket.OPEN) {
            clearTimeout(timer);
            reject(new Error(`Player WebSocket closed before open (code=${event.code}, reason=${event.reason || "none"})`));
          }
        }, { once: true });
      });
      await client.sendAndWait({
        type: "PLAYER_REGISTER", name: player.name, phone: player.phone,
        password: player.password, playerId: player.playerId, playerToken: player.playerToken
      }, m => m.type === "PLAYER_AUTH_OK", "PLAYER_AUTH_OK", 60000);
      await client.sendAndWait({ type: "PLAYER_SELECT_GAME_OPTION", gameOptionId: "manual" },
        m => m.type === "GAME_SELECTED" && m.gameOptionId === "manual", "Player manual lobby selection");
      return client;
    } catch (error) {
      lastError = error;
      try { ws.close(); } catch {}
      if (attempt < 4) {
        const delay = 1000 * (2 ** (attempt - 1));
        console.warn(`Player connection retry ${attempt}/3 for room ${gameId}: ${error.message}; waiting ${delay}ms.`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  throw new Error(`Player connection failed after 4 attempts for room ${gameId}: ${lastError?.message || "unknown error"}`);
}

const source = await readFile("src/index.js", "utf8");
const ownerPhoneMatch = source.match(/const OWNER_PHONE\s*=\s*["'](0[79]\d{8})["']/);
assert.ok(ownerPhoneMatch, "Could not locate the configured Owner login phone in src/index.js.");
const OWNER_PHONE = ownerPhoneMatch[1];

const ownerLoginResponse = await post("/owner/login", null, { phone: OWNER_PHONE, password: OWNER_PASSWORD });
if (!ownerLoginResponse.ok) {
  const diagnosticBody = (await ownerLoginResponse.text().catch(() => "")).slice(0, 1000);
  const diagnosticHeaders = Object.fromEntries(["server", "cf-ray", "retry-after", "content-type", "cf-cache-status"].map(name => [name, ownerLoginResponse.headers.get(name)]).filter(([, value]) => value));
  console.error("Owner login HTTP diagnostic", JSON.stringify({ status: ownerLoginResponse.status, headers: diagnosticHeaders, body: diagnosticBody }));
  throw new Error(`Owner login HTTP ${ownerLoginResponse.status}; response headers/body recorded above.`);
}
const ownerLogin = await json(ownerLoginResponse);
assert.ok(ownerLogin.token, "Owner login did not return a session token.");
const ownerToken = ownerLogin.token;

const allSockets = [];
const playerSockets = [];
const temporaryAdmins = [];
const stats = { shard: SHARD, games: 0, players: 0, broadcastEvents: 0, verifiedRecipients: 0, broadcastLatencyMs: [] };
const startedAt = Date.now();

try {
  console.log(`Shard ${SHARD}: staging broadcast test; ${PLAYER_COUNT} synthetic players, ${GAME_COUNT} rooms, 100 players per room.`);
  console.log("Scope: authenticated room broadcasts and manual cash-request broadcasts only; no wallet movement or production data.");

  for (let room = 1; room <= GAME_COUNT; room++) {
    const gameId = `BC${runSuffix}S${SHARD}R${room}`;
    const adminPhone = phoneFromNumber(70000000 + SHARD * 1000000 + Number(runSuffix) * 10 + room);
    const adminPassword = randomSecret(18);
    await json(await post("/owner/admins", ownerToken, {
      phone: adminPhone, password: adminPassword, gameId,
      depositProvider: "Telebirr", depositLabel: "STAGING BROADCAST TEST",
      depositNumber: `STAGING-ONLY-${RUN_ID}-${SHARD}-${room}`
    }));
    temporaryAdmins.push({ phone: adminPhone, gameId });

    const adminLogin = await json(await post("/admin/login", null, { phone: adminPhone, password: adminPassword }));
    const admin = await connectAdmin(gameId, adminLogin.token);
    allSockets.push(admin);

    const clients = [];
    const basePlayerNumber = SHARD * 1000000 + room * 1000;
    for (let n = 1; n <= PLAYERS_PER_GAME; n++) {
      const playerId = `bc-${RUN_ID}-s${SHARD}-r${room}-p${n}`;
      const client = await connectPlayer(gameId, {
        name: `Broadcast Test ${SHARD}-${room}-${n}`,
        phone: phoneFromNumber(10000000 + basePlayerNumber + n),
        password: randomSecret(16), playerId, playerToken: randomSecret(32)
      });
      clients.push({ client, playerId });
      allSockets.push(client);
      playerSockets.push(client);
      stats.players++;
    }

    const lastProbeId = clients[9].playerId;
    for (let probe = 0; probe < 10; probe++) {
      const item = clients[probe];
      const cardNumber = probe + 1;
      const before = Date.now();
      await item.client.sendAndWait({ type: "PLAYER_PURCHASE_CARDS", cards: [cardNumber] },
        m => m.type === "CARD_REQUEST_RESULT" && (m.requested || []).includes(cardNumber),
        `cash card request broadcast ${probe + 1}/10`);
      stats.broadcastLatencyMs.push(Date.now() - before);
      stats.broadcastEvents++;
    }

    const finalState = m => m.type === "ROOM_STATE" &&
      Array.isArray(m.data?.players?.[lastProbeId]?.pendingCards) &&
      m.data.players[lastProbeId].pendingCards.includes(10);
    const delivered = await Promise.all(clients.map(({ client }) =>
      client.waitFor(finalState, "final broadcast delivered to every player", 45000)
    ));
    stats.verifiedRecipients += delivered.length;
    stats.games++;
    console.log(`Shard ${SHARD} room ${room}/${GAME_COUNT}: 100 players online; 10 live broadcasts delivered to all 100 players.`);
  }

  const openPlayers = playerSockets.filter(client => client.ws.readyState === WebSocket.OPEN).length;
  assert.equal(openPlayers, PLAYER_COUNT, "All player sockets must remain open after broadcast verification.");
  const openAdmins = allSockets.length - playerSockets.length;
  console.log(`Shard ${SHARD} complete: ${stats.players} players; ${openAdmins} Admin observers created; ${stats.broadcastEvents} broadcast events; ${stats.verifiedRecipients} player deliveries verified; open player sockets=${openPlayers}.`);
  await new Promise(resolve => setTimeout(resolve, HOLD_MS));
  const stillOpenPlayers = playerSockets.filter(client => client.ws.readyState === WebSocket.OPEN).length;
  assert.equal(stillOpenPlayers, PLAYER_COUNT, "Player WebSocket connections dropped during hold period.");
  const sorted = [...stats.broadcastLatencyMs].sort((a,b)=>a-b);
  const percentile = p => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] || 0;
  console.log(`BROADCAST TEST PASSED: shard=${SHARD}; players=${stats.players}; rooms=${stats.games}; events=${stats.broadcastEvents}; verified_player_deliveries=${stats.verifiedRecipients}; latency_p50=${percentile(.50)}ms; latency_p95=${percentile(.95)}ms; hold_ms=${HOLD_MS}; elapsed_ms=${Date.now()-startedAt}.`);
} finally {
  for (const client of allSockets) { try { client.ws.close(1000, "staging broadcast test complete"); } catch {} }
  for (const admin of temporaryAdmins.reverse()) {
    try {
      const response = await post("/owner/admins/update", ownerToken, { phone: admin.phone, gameId: admin.gameId, action: "remove" });
      if (!response.ok) console.error("WARNING: temporary staging Admin cleanup failed for", admin.gameId, "HTTP", response.status);
    } catch (error) { console.error("WARNING: temporary staging Admin cleanup failed:", String(error)); }
  }
  console.log(`Cleanup attempted for ${temporaryAdmins.length} temporary staging Admin accounts. Synthetic player records remain only in unique staging Durable Objects.`);
}
