// Regression coverage for WebSocket state privacy across initial selection, GET_STATE, and broadcasts.
import test from "node:test";
import assert from "node:assert/strict";
import { BingoRoom } from "../src/index.js";

function makeRoom() {
  const room = Object.create(BingoRoom.prototype);
  room.roomState = {
    gameId: "test-game",
    players: {
      p1: { name: "Player One", phone: "251900000001", walletBalance: 90, depositApproved: true, lastLoginAt: 11 },
      p2: { name: "Player Two", phone: "251900000002", walletBalance: 700, depositApproved: true, lastLoginAt: 22 },
    },
    deposits: {
      d1: { playerId: "p1", amount: 50, reference: "OWN-REF" },
      d2: { playerId: "p2", amount: 500, reference: "OTHER-REF" },
    },
    withdrawals: {
      w1: { playerId: "p1", amount: 10 },
      w2: { playerId: "p2", amount: 100 },
    },
    ownerRevenueEvents: { secret: true },
    passwordResetRequests: { secret: true },
    usedDepositReferences: { secret: true },
  };
  room.gameRooms = {
    "auto-5": {
      gameOptionId: "auto-5",
      cardPrice: 5,
      controlMode: "automatic",
      gameRound: 1,
      gameStarted: false,
      pattern: "all5",
      players: {
        p1: { approvedCards: [1], cardPurchases: [{ cards: [1], paymentMethod: "wallet", gameRound: 1 }] },
        p2: { approvedCards: [2], cardPurchases: [{ cards: [2], paymentMethod: "wallet", gameRound: 1 }] },
      },
    },
  };
  room.ready = Promise.resolve();
  room.ctx = {
    storage: { get: async key => key === "playerAccount:251900000001" ? { playerId: "p1" } : null },
    getWebSockets: () => [],
  };
  room.saveGameRooms = async () => {};
  room.refreshReceivingAccounts = async () => {};
  room.getGameOptionList = () => [];
  return room;
}

function socket(identity = {}) {
  const messages = [];
  return {
    messages,
    deserializeAttachment: () => identity,
    serializeAttachment: () => {},
    send: raw => messages.push(JSON.parse(raw)),
    close: () => {},
  };
}

function assertPlayerRedacted(state) {
  assert.equal(state.players.p1.walletBalance, 90);
  assert.equal(state.players.p1.phone, "251900000001");
  assert.deepEqual(Object.keys(state.players), ["p1"]);
  assert.equal(state.players.p2, undefined);
  assert.equal(state.roomPlayerCount, 2);
  assert.equal(state.approvedCardCount, 2);
  assert.equal(state.walletCardsPurchasedThisRound, 2);
  assert.deepEqual(Object.keys(state.deposits), ["d1"]);
  assert.deepEqual(Object.keys(state.withdrawals), ["w1"]);
  assert.equal(state.ownerRevenueEvents, undefined);
  assert.equal(state.passwordResetRequests, undefined);
  assert.equal(state.usedDepositReferences, undefined);
}

test("unauthenticated GET_STATE receives an error and no room state", async () => {
  const room = makeRoom();
  const client = socket({ requestedGameId: "test-game" });
  await room.webSocketMessage(client, JSON.stringify({ type: "GET_STATE" }));
  assert.equal(client.messages.some(m => m.type === "ROOM_STATE"), false);
  assert.equal(client.messages.at(-1).type, "ERROR");
});

test("player GET_STATE returns own financial data and redacts other players", async () => {
  const room = makeRoom();
  const client = socket({ requestedGameId: "test-game", role: "player", playerId: "p1", phone: "251900000001", gameOptionId: "auto-5" });
  await room.webSocketMessage(client, JSON.stringify({ type: "GET_STATE" }));
  const message = client.messages.find(m => m.type === "ROOM_STATE");
  assert.ok(message);
  assertPlayerRedacted(message.data);
});

test("initial player game selection returns redacted GAME_SELECTED and ROOM_STATE", async () => {
  const room = makeRoom();
  const client = socket({ requestedGameId: "test-game", role: "player", playerId: "p1", phone: "251900000001" });
  await room.webSocketMessage(client, JSON.stringify({ type: "SELECT_GAME_OPTION", gameOptionId: "auto-5" }));
  const selected = client.messages.find(m => m.type === "GAME_SELECTED");
  const state = client.messages.find(m => m.type === "ROOM_STATE");
  assert.ok(selected);
  assert.ok(state);
  assertPlayerRedacted(selected.gameState);
  assertPlayerRedacted(state.data);
});

test("broadcast sends full state only to admins and redacted state to players", () => {
  const room = makeRoom();
  const player = socket({ role: "player", playerId: "p1", gameOptionId: "auto-5" });
  const admin = socket({ role: "admin" });
  const anonymous = socket({});
  room.ctx.getWebSockets = () => [player, admin, anonymous];
  room.broadcast({ type: "ROOM_STATE", data: room.roomState });
  const playerState = player.messages.find(m => m.type === "ROOM_STATE");
  const adminState = admin.messages.find(m => m.type === "ROOM_STATE");
  assert.ok(playerState, JSON.stringify({ player: player.messages, admin: admin.messages, anonymous: anonymous.messages }));
  assertPlayerRedacted(playerState.data);
  assert.equal(adminState?.data?.players?.p2?.walletBalance, 700);
  assert.equal(anonymous.messages.some(m => m.type === "ROOM_STATE"), false);
});

test("lobby broadcast sends full state only to admins and redacted state to players", async () => {
  const room = makeRoom();
  const player = socket({ role: "player", playerId: "p1", gameOptionId: "auto-5" });
  const admin = socket({ role: "admin", gameOptionId: "auto-5" });
  const anonymous = socket({ gameOptionId: "auto-5" });
  room.ctx.getWebSockets = () => [player, admin, anonymous];
  await room.broadcastGameRoom("auto-5");
  const playerState = player.messages.find(m => m.type === "ROOM_STATE");
  const adminState = admin.messages.find(m => m.type === "ROOM_STATE");
  assert.ok(playerState, JSON.stringify({ player: player.messages, admin: admin.messages, anonymous: anonymous.messages, roomKeys: Object.keys(room.gameRooms) }));
  assertPlayerRedacted(playerState.data);
  assert.equal(adminState?.data?.players?.p2?.walletBalance, 700);
  assert.equal(anonymous.messages.some(m => m.type === "ROOM_STATE"), false);
});
test("broadcast computes shared player summary once and keeps each player's financial records isolated", () => {
  const room = makeRoom();
  const playerOne = socket({ role: "player", playerId: "p1", gameOptionId: "auto-5" });
  const playerTwo = socket({ role: "player", playerId: "p2", gameOptionId: "auto-5" });
  room.ctx.getWebSockets = () => [playerOne, playerTwo];
  let summaryBuilds = 0;
  const createSummary = room.createPlayerVisibleStateContext.bind(room);
  room.createPlayerVisibleStateContext = (...args) => {
    summaryBuilds += 1;
    return createSummary(...args);
  };

  room.broadcast({ type: "ROOM_STATE", data: room.roomState });

  assert.equal(summaryBuilds, 1);
  const stateOne = playerOne.messages.find(message => message.type === "ROOM_STATE")?.data;
  const stateTwo = playerTwo.messages.find(message => message.type === "ROOM_STATE")?.data;
  assert.ok(stateOne);
  assert.ok(stateTwo);
  assert.deepEqual(Object.keys(stateOne.players), ["p1"]);
  assert.deepEqual(Object.keys(stateTwo.players), ["p2"]);
  assert.deepEqual(Object.keys(stateOne.deposits), ["d1"]);
  assert.deepEqual(Object.keys(stateTwo.deposits), ["d2"]);
  assert.deepEqual(Object.keys(stateOne.withdrawals), ["w1"]);
  assert.deepEqual(Object.keys(stateTwo.withdrawals), ["w2"]);
  assert.equal(stateOne.roomPlayerCount, 2);
  assert.equal(stateTwo.roomPlayerCount, 2);
  assert.equal(stateOne.approvedCardCount, 2);
  assert.equal(stateTwo.approvedCardCount, 2);
  assert.equal(stateOne.walletCardsPurchasedThisRound, 2);
  assert.equal(stateTwo.walletCardsPurchasedThisRound, 2);
});

