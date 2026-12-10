import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";

const BASE_URL = process.env.STAGING_URL || "https://elias-bingo-staging.elum199276kk.workers.dev";
const OWNER_PASSWORD = process.env.STAGING_OWNER_PASSWORD;
const RUN_ID = String(process.env.GITHUB_RUN_ID || Date.now());
const PLAYER_COUNT = Number(process.env.PLAYERS || 5000);
const GAME_COUNT = Number(process.env.GAMES || 20);

assert.ok(OWNER_PASSWORD && OWNER_PASSWORD.length >= 8, "Set the STAGING_OWNER_PASSWORD GitHub Actions secret.");
assert.ok(Number.isInteger(PLAYER_COUNT) && PLAYER_COUNT >= 1 && PLAYER_COUNT <= 5000, "PLAYERS must be 1..5000.");
assert.ok(Number.isInteger(GAME_COUNT) && GAME_COUNT >= 1 && GAME_COUNT <= 20, "GAMES must be 1..20.");

const source = await readFile("src/index.js", "utf8");
const ownerPhoneMatch = source.match(/const OWNER_PHONE\s*=\s*["'](0[79]\d{8})["']/);
assert.ok(ownerPhoneMatch, "Could not locate the configured Owner login phone in src/index.js.");
const ownerPhone = ownerPhoneMatch[1];

const json = async (response) => {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${body.error || JSON.stringify(body)}`);
  return body;
};
const post = (path, token, body) => fetch(new URL(path, BASE_URL), {
  method: "POST",
  headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

const login = await json(await post("/owner/login", null, { phone: ownerPhone, password: OWNER_PASSWORD }));
assert.ok(login.token, "Owner login did not return a session token.");
const ownerToken = login.token;
const createdAdmins = [];
const sockets = [];

function phoneFromNumber(number) {
  return "09" + String(number % 100000000).padStart(8, "0");
}
function randomSecret(bytes = 24) {
  return randomBytes(bytes).toString("hex");
}
function connectPlayer(gameId, player) {
  return new Promise((resolve, reject) => {
    const wsUrl = BASE_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:") + "/room/" + encodeURIComponent(gameId);
    const ws = new WebSocket(wsUrl);
    sockets.push(ws);
    const queue = [];
    const waiters = [];
    let settled = false;
    const deliver = (message) => {
      const index = waiters.findIndex(w => w.predicate(message));
      if (index >= 0) {
        const waiter = waiters.splice(index, 1)[0];
        clearTimeout(waiter.timer);
        waiter.resolve(message);
      } else if (message.type === "ROOM_STATE") {
        // Keep only the newest room snapshot while no waiter is attached.
        // The server broadcasts room snapshots after joins; retaining
        // all snapshots grows quadratically with players in a busy room.
        const previous = queue.findIndex(item => item.type === "ROOM_STATE");
        if (previous >= 0) queue[previous] = message;
        else queue.push(message);
      } else if (queue.length < 20) {
        queue.push(message);
      }
    };
    ws.addEventListener("message", event => {
      let message;
      try { message = JSON.parse(String(event.data)); }
      catch { return reject(new Error("Staging returned invalid WebSocket JSON.")); }
      if (message.type === "ERROR") {
        const error = new Error("Player WebSocket error: " + (message.message || "unknown"));
        if (!settled) { settled = true; reject(error); }
      }
      deliver(message);
    });
    ws.addEventListener("error", () => {
      if (!settled) { settled = true; reject(new Error("WebSocket connection failed for " + gameId)); }
    });
    ws.addEventListener("close", event => {
      if (!settled) { settled = true; reject(new Error(`WebSocket closed before authentication (${event.code}).`)); }
    });
    const waitFor = (predicate, label, timeoutMs = 15000) => {
      const queued = queue.findIndex(predicate);
      if (queued >= 0) return Promise.resolve(queue.splice(queued, 1)[0]);
      return new Promise((resolveWait, rejectWait) => {
        const waiter = { predicate, resolve: resolveWait, timer: setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i >= 0) waiters.splice(i, 1);
          rejectWait(new Error("Timed out waiting for " + label));
        }, timeoutMs) };
        waiters.push(waiter);
      });
    };
    ws.addEventListener("open", async () => {
      try {
        ws.send(JSON.stringify({
          type: "PLAYER_REGISTER",
          name: player.name,
          phone: player.phone,
          password: player.password,
          playerId: player.playerId,
          playerToken: player.playerToken
        }));
        const auth = await waitFor(m => m.type === "PLAYER_AUTH_OK", "PLAYER_AUTH_OK", 60000);
        assert.equal(auth.playerId, player.playerId);
        settled = true;
        resolve({ ws, waitFor, playerId: player.playerId });
      } catch (error) {
        settled = true;
        reject(error);
      }
    }, { once: true });
  });
}

const roomSizes = Array.from({ length: GAME_COUNT }, (_, i) =>
  Math.floor(PLAYER_COUNT / GAME_COUNT) + (i < PLAYER_COUNT % GAME_COUNT ? 1 : 0)
).filter(n => n > 0);

let createdPlayerCount = 0;
try {
  console.log(`Provisioning ${roomSizes.length} isolated staging games for ${PLAYER_COUNT} synthetic players.`);
  for (let roomIndex = 0; roomIndex < roomSizes.length; roomIndex++) {
    const roomNo = roomIndex + 1;
    const gameId = `STG${RUN_ID.slice(-10)}R${roomNo}`;
    const adminPhone = phoneFromNumber(Number(RUN_ID.slice(-8)) + roomNo);
    const adminPassword = randomSecret(18);
    const admin = await json(await post("/owner/admins", ownerToken, {
      phone: adminPhone,
      password: adminPassword,
      gameId,
      depositProvider: "Telebirr",
      depositLabel: "STAGING TEST ONLY",
      depositNumber: `STAGING-TEST-${RUN_ID}-${roomNo}`
    }));
    assert.ok(admin.ok, "Staging test Admin creation failed.");
    createdAdmins.push({ phone: adminPhone, gameId });

    const clients = [];
    for (let n = 0; n < roomSizes[roomIndex]; n++) {
      const localIndex = n + 1;
      const playerPhone = phoneFromNumber((Number(RUN_ID.slice(-6)) * 100 + (roomIndex * 1000) + localIndex) % 100000000);
      const player = {
        name: `Synthetic Player ${roomNo}-${localIndex}`,
        phone: playerPhone,
        password: randomSecret(16),
        playerId: `stg-${RUN_ID}-${roomNo}-${localIndex}`,
        playerToken: randomSecret(32)
      };
      clients.push(await connectPlayer(gameId, player));
      createdPlayerCount++;
    }

    // Exercise a real authenticated player action against the live staging Worker.
    // Fresh synthetic accounts have no verified wallet funds, so a two-card
    // wallet purchase must be rejected without changing the player's balance.
    const purchaseProbe = clients[0];
    const purchaseProbeId = `stg-${RUN_ID}-${roomNo}-1`;
    purchaseProbe.ws.send(JSON.stringify({ type: "PLAYER_SELECT_GAME_OPTION", gameOptionId: "auto-5" }));
    const selected = await purchaseProbe.waitFor(
      m => m.type === "GAME_SELECTED" && m.gameOptionId === "auto-5",
      "authenticated GAME_SELECTED response"
    );
    const probePlayer = selected.gameState?.players?.[purchaseProbeId];
    assert.ok(probePlayer, "Selected game state must include the authenticated player.");
    assert.equal(Number(probePlayer.walletBalance) || 0, 0, "Fresh staging player must start with zero wallet funds.");
    assert.deepEqual(probePlayer.approvedCards || [], [], "Fresh staging player must have no approved cards.");
    purchaseProbe.ws.send(JSON.stringify({ type: "PLAYER_PURCHASE_CARDS", cards: [1, 2] }));
    const rejectedPurchase = await purchaseProbe.waitFor(
      m => m.type === "ERROR",
      "safe rejection of an unfunded wallet purchase"
    );
    assert.match(
      rejectedPurchase.message || "",
      /Insufficient balance|approved wallet deposit/i,
      "Unfunded wallet purchase must be rejected by the server."
    );
    console.log(`Game ${roomNo}: authenticated game selection passed; unfunded two-card wallet purchase safely rejected.`);

    await Promise.all(clients.map(async client => {
      const state = await client.waitFor(
        m => m.type === "ROOM_STATE" && Number(m.data?.roomPlayerCount) === roomSizes[roomIndex],
        "ROOM_STATE with aggregate authenticated-player count",
        20000
      );
      assert.equal(Number(state.data.roomPlayerCount), roomSizes[roomIndex]);
      assert.equal(Object.keys(state.data.players || {}).length, 1,
        "Player state should include only the authenticated player's private record.");
      assert.ok(state.data.players[client.playerId], "Player state must include only this authenticated player record.");
    }));

    // Release this game's WebSockets before opening the next room. This keeps
    // the staging load bounded to one game's player count at a time.
    for (const client of clients) {
      try { client.ws.close(1000, "room verification complete"); } catch {}
    }
    console.log(`Game ${roomNo}/${roomSizes.length}: ${roomSizes[roomIndex]} authenticated players joined; room state broadcast verified; connections released.`);
  }

  console.log(`PASS: ${createdPlayerCount}/${PLAYER_COUNT} synthetic players authenticated over live staging WebSockets across ${roomSizes.length} games.`);
  console.log("PASS: every player received a compact private state and the aggregate authenticated-player count.");
  console.log("Scope: authentication and room broadcasts only; no card purchases, wallet credits, deposits, withdrawals, or production data were used.");
} finally {
  for (const ws of sockets) {
    try { ws.close(1000, "staging test complete"); } catch {}
  }
  for (const admin of createdAdmins.reverse()) {
    try {
      const response = await post("/owner/admins/update", ownerToken, {
        phone: admin.phone, gameId: admin.gameId, action: "remove"
      });
      if (!response.ok) console.error("WARNING: could not remove staging test Admin for", admin.gameId, "HTTP", response.status);
    } catch (error) {
      console.error("WARNING: staging test Admin cleanup failed for", admin.gameId, String(error));
    }
  }
  console.log(`Cleanup attempted for ${createdAdmins.length} temporary staging Admin accounts. Synthetic player records remain only in their unique staging Durable Objects.`);
}
