import test from "node:test";
import assert from "node:assert/strict";
import { BingoRoom } from "../src/index.js";

function makeRoom(game) {
  const room = Object.create(BingoRoom.prototype);
  room.roomState = {
    gameRound: 1,
    players: {},
    depositConfig: { enabled: true },
    winnerHistory: [],
    ...game.roomState,
  };
  room.gameRooms = game.gameRooms || {};
  room.broadcastGameRoom = async () => {};
  room.saveState = async () => {};
  room.saveGameRooms = async () => {};
  room.scheduleRoomAlarm = async () => {};
  room.broadcast = () => {};
  return room;
}

test("real PLAYER_PURCHASE_CARDS handler debits wallet and stores every purchased card", async () => {
  const game = {
    cardPrice: 5,
    controlMode: "automatic",
    gameRound: 1,
    gameStarted: false,
    calledNumbers: [],
    winnerRoundPending: false,
    players: {},
    cards: {},
    roundSalesTotal: 0,
  };
  const room = makeRoom({
    gameRooms: { "auto-5": game },
    roomState: {
      gameId: "test-game",
      depositConfig: { enabled: true },
      players: { p1: { name: "Test Player", walletBalance: 50 } },
    },
  });
  room.ready = Promise.resolve();
  room.recordOwnerRevenue = async () => {};
  room.scheduleCombinedRoomAlarm = async () => {};
  room.broadcastGameRoom = async () => {};

  let attachment = {
    requestedGameId: "test-game",
    role: "player",
    playerId: "p1",
    gameOptionId: "auto-5",
  };
  const messages = [];
  const sender = {
    deserializeAttachment: () => attachment,
    serializeAttachment: value => { attachment = value; },
    send: raw => messages.push(JSON.parse(raw)),
    close: () => assert.fail("Unexpected socket close"),
  };

  await room.webSocketMessage(sender, JSON.stringify({ type: "PLAYER_PURCHASE_CARDS", cards: [1, 2] }));

  assert.equal(room.roomState.players.p1.walletBalance, 40);
  assert.deepEqual(game.players.p1.approvedCards, [1, 2]);
  assert.deepEqual(game.players.p1.cardPurchases[0].cards, [1, 2]);
  assert.equal(game.players.p1.cardPurchases[0].paymentMethod, "wallet");
  assert.equal(game.autoStartEnabled, true);
  assert.ok(game.autoStartStartedAt > 0);
  assert.equal(game.roundSalesTotal, 10);
  assert.equal(messages.at(-1).type, "CARD_PURCHASE_SUCCESS");
  assert.deepEqual(messages.at(-1).cards, [1, 2]);
  assert.equal(messages.at(-1).balance, 40);
});

test("wallet purchase handler rejects insufficient balance without changing cards or wallet", async () => {
  const game = {
    cardPrice: 5,
    gameRound: 1,
    gameStarted: false,
    calledNumbers: [],
    players: {},
    cards: {},
    roundSalesTotal: 0,
  };
  const room = makeRoom({
    gameRooms: { "auto-5": game },
    roomState: {
      gameId: "test-game",
      depositConfig: { enabled: true },
      players: { p1: { name: "Test Player", walletBalance: 4 } },
    },
  });
  room.ready = Promise.resolve();
  room.recordOwnerRevenue = async () => {};
  const messages = [];
  const sender = {
    deserializeAttachment: () => ({ requestedGameId: "test-game", role: "player", playerId: "p1", gameOptionId: "auto-5" }),
    send: raw => messages.push(JSON.parse(raw)),
    close: () => assert.fail("Unexpected socket close"),
  };

  await room.webSocketMessage(sender, JSON.stringify({ type: "PLAYER_PURCHASE_CARDS", cards: [1] }));

  assert.equal(room.roomState.players.p1.walletBalance, 4);
  assert.deepEqual(game.players.p1.approvedCards, []);
  assert.equal(messages.at(-1).type, "ERROR");
  assert.match(messages.at(-1).message, /Insufficient balance/);
});
