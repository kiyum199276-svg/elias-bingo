import test from "node:test";
import assert from "node:assert/strict";
import { BingoRoom } from "../src/index.js";

function jsonResponse(accounts, status = 200) {
  return new Response(JSON.stringify({ accounts }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeRoom(responses) {
  const room = Object.create(BingoRoom.prototype);
  room.roomState = { gameId: "CACHE-TEST", availableReceivingAccounts: [] };
  let calls = 0;
  room.env = {
    OWNER_REGISTRY: {
      idFromName(name) {
        assert.equal(name, "global");
        return "global-registry";
      },
      get(id) {
        assert.equal(id, "global-registry");
        return {
          async fetch(url) {
            assert.match(url, /receiving-list\\?gameId=CACHE-TEST$/);
            calls += 1;
            const response = responses.shift();
            if (!response) throw new Error("Unexpected registry request");
            return response;
          },
        };
      },
    },
  };
  room.registryCalls = () => calls;
  return room;
}

const activeAccount = {
  id: "account-1",
  provider: "CBE",
  label: "Main",
  accountNumber: "100",
  active: true,
};

test("ordinary state refreshes reuse receiving accounts within the 10-second cache", async () => {
  const room = makeRoom([jsonResponse([activeAccount])]);

  const first = await room.refreshReceivingAccounts();
  const second = await room.refreshReceivingAccounts();

  assert.equal(room.registryCalls(), 1);
  assert.deepEqual(first, [{
    id: "account-1",
    provider: "CBE Birr",
    label: "Main",
    accountNumber: "100",
  }]);
  assert.deepEqual(second, first);
});

test("ordinary state refresh fetches again after the cache expires", async () => {
  const updatedAccount = { ...activeAccount, id: "account-2", label: "Updated" };
  const room = makeRoom([jsonResponse([activeAccount]), jsonResponse([updatedAccount])]);

  await room.refreshReceivingAccounts();
  room.receivingAccountsCache.refreshedAt -= 10001;
  const refreshed = await room.refreshReceivingAccounts();

  assert.equal(room.registryCalls(), 2);
  assert.equal(refreshed[0].id, "account-2");
  assert.equal(room.roomState.availableReceivingAccounts[0].label, "Updated");
});

test("deposit validation forces a fresh receiving-account lookup", async () => {
  const room = makeRoom([jsonResponse([activeAccount]), jsonResponse([])]);

  await room.refreshReceivingAccounts();
  const freshAccounts = await room.refreshReceivingAccounts(true);

  assert.equal(room.registryCalls(), 2);
  assert.deepEqual(freshAccounts, []);
  assert.deepEqual(room.roomState.availableReceivingAccounts, []);
  assert.equal(room.receivingAccountsCache.refreshedAt > 0, true);
});

test("concurrent ordinary state refreshes share one registry request", async () => {
  let release;
  const room = makeRoom([new Promise(resolve => { release = resolve; })]);

  const first = room.refreshReceivingAccounts();
  const second = room.refreshReceivingAccounts();
  assert.equal(room.registryCalls(), 1);

  release(jsonResponse([activeAccount]));
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.deepEqual(secondResult, firstResult);
  assert.equal(room.registryCalls(), 1);
});

test("a failed forced lookup clears accounts instead of accepting stale data", async () => {
  const room = makeRoom([jsonResponse([activeAccount]), jsonResponse([], 503)]);

  await room.refreshReceivingAccounts();
  const freshAccounts = await room.refreshReceivingAccounts(true);

  assert.deepEqual(freshAccounts, []);
  assert.deepEqual(room.roomState.availableReceivingAccounts, []);
  assert.equal(room.receivingAccountsCache, null);
  assert.equal(room.registryCalls(), 2);
});
