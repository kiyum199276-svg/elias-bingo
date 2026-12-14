import test from "node:test";
import assert from "node:assert/strict";
import { OwnerRegistry } from "../src/index.js";

function makeRegistry() {
  const values = new Map();
  const ctx = {
    storage: {
      get: async key => values.get(key),
      put: async (key, value) => values.set(key, structuredClone(value)),
    },
    blockConcurrencyWhile: fn => fn(),
  };
  return new OwnerRegistry(ctx, {});
}

async function sync(registry, assignments) {
  return registry.fetch(new Request("https://registry/admin-assignment-sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ assignments }),
  }));
}

async function lookup(registry, gameId) {
  const response = await registry.fetch(new Request(
    "https://registry/admin-assignment-get?gameId=" + encodeURIComponent(gameId)
  ));
  return response.json();
}

test("production assignment snapshot accepts active and disabled Game IDs", async () => {
  const registry = makeRegistry();
  const response = await sync(registry, [
    { gameId: "REAL-ADMIN-1", active: true },
    { gameId: "REAL-ADMIN-2", active: false },
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(await lookup(registry, "REAL-ADMIN-1"), {
    gameId: "REAL-ADMIN-1", active: true, source: "production-owner",
  });
  assert.deepEqual(await lookup(registry, "REAL-ADMIN-2"), {
    gameId: "REAL-ADMIN-2", active: false, source: "production-owner",
  });
});

test("a synced snapshot rejects staging-only or removed Game IDs", async () => {
  const registry = makeRegistry();
  await sync(registry, [{ gameId: "REAL-ADMIN-1", active: true }]);
  assert.equal((await lookup(registry, "STAGING-TEST-ID")).active, false);
  await sync(registry, []);
  assert.equal((await lookup(registry, "REAL-ADMIN-1")).active, false);
});

test("invalid Game IDs or missing active flags reject the entire snapshot", async () => {
  const registry = makeRegistry();
  const response = await sync(registry, [
    { gameId: "GOOD-ADMIN", active: true },
    { gameId: "bad id", active: true },
  ]);
  assert.equal(response.status, 400);
  assert.equal((await lookup(registry, "GOOD-ADMIN")).active, false);
});
