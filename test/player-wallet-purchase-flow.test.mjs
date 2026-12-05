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

function lobby(cardPurchases, startedAt = 1000, controlMode = "automatic") {
  return {
    id: "auto-5",
    cardPrice: 5,
    controlMode,
    gameRound: 1,
    gameStarted: false,
    gameStartedAt: 0,
    calledNumbers: [],
    pattern: "all5",
    patternName: "Any 1 Line",
    patternHistory: [],
    autoStartStartedAt: startedAt,
    autoStartCompletedAt: 0,
    players: {
      p1: {
        approvedCards: cardPurchases.flatMap(p => p.cards),
        cardPurchases,
      },
    },
  };
}

test("one wallet-purchased card starts at 7 seconds, not before", async () => {
  const game = lobby([{ paymentMethod: "wallet", gameRound: 1, cards: [1] }]);
  const room = makeRoom({ gameRooms: { "auto-5": game } });

  await room.processIndependentGameRooms(7999);
  assert.equal(game.gameStarted, false);

  await room.processIndependentGameRooms(8000);
  assert.equal(game.gameStarted, true);
  assert.equal(game.gameStartedAt, 8000);
});

test("more than one wallet card starts at 80 seconds across purchases", async () => {
  const game = lobby([
    { paymentMethod: "wallet", gameRound: 1, cards: [1] },
    { paymentMethod: "wallet", gameRound: 1, cards: [2, 3] },
  ]);
  const room = makeRoom({ gameRooms: { "auto-5": game } });

  await room.processIndependentGameRooms(80999);
  assert.equal(game.gameStarted, false);

  await room.processIndependentGameRooms(81000);
  assert.equal(game.gameStarted, true);
  assert.equal(game.gameStartedAt, 81000);
});

test("cash purchases and purchases from another round do not trigger the timer", async () => {
  const game = lobby([
    { paymentMethod: "cash", gameRound: 1, cards: [1, 2] },
    { paymentMethod: "wallet", gameRound: 0, cards: [3] },
  ]);
  const room = makeRoom({ gameRooms: { "auto-5": game } });

  await room.processIndependentGameRooms(200000);
  assert.equal(game.gameStarted, false);
});

test("manual lobby is never auto-started by the server timer", async () => {
  const game = lobby([{ paymentMethod: "wallet", gameRound: 1, cards: [1] }], 1000, "manual");
  const room = makeRoom({ gameRooms: { manual: game } });

  await room.processIndependentGameRooms(100000);
  assert.equal(game.gameStarted, false);
});

test("automatic winner claims cover every winning card but credit each player once", async () => {
  const room = makeRoom({
    roomState: {
      calledNumbers: Array.from({ length: 75 }, (_, i) => i + 1),
      pattern: "all5",
      patternName: "Any 1 Line",
      roundSalesTotal: 10,
      players: {
        p1: { name: "Player One", walletBalance: 0, approvedCards: [1, 2] },
      },
    },
  });

  const settled = await room.settleAutomaticWinnerCards();
  assert.equal(settled, true);

  const claims = Object.values(room.roomState.claims);
  assert.equal(claims.length, 2);
  assert.ok(claims.every(c => c.status === "confirmed" && c.automatic && c.serverVerified));
  assert.equal(room.roomState.players.p1.walletBalance, 8);
  assert.equal(room.roomState.winnerHistory[0].winnerIds.length, 1);
  assert.equal(room.roomState.winnerDisplay.prizePool, 8);
});

test("prize pool is split between unique winning players", async () => {
  const room = makeRoom({
    roomState: {
      calledNumbers: Array.from({ length: 75 }, (_, i) => i + 1),
      pattern: "all5",
      roundSalesTotal: 20,
      players: {
        p1: { name: "Player One", walletBalance: 0, approvedCards: [1, 2] },
        p2: { name: "Player Two", walletBalance: 0, approvedCards: [3] },
      },
    },
  });

  const settled = await room.settleAutomaticWinnerCards();
  assert.equal(settled, true);
  assert.equal(Object.values(room.roomState.claims).length, 3);
  assert.equal(room.roomState.players.p1.walletBalance, 8);
  assert.equal(room.roomState.players.p2.walletBalance, 8);
  assert.equal(room.roomState.winnerHistory[0].winnerIds.length, 2);
});


test("independent automatic lobby claims every winning card and credits each player once", async () => {
  const game = {
    gameRound: 1,
    controlMode: "automatic",
    gameStarted: true,
    nextCallAt: 0,
    calledNumbers: Array.from({ length: 74 }, (_, i) => i + 1),
    pattern: "all5",
    roundSalesTotal: 10,
    claims: {},
    players: {
      p1: { approvedCards: [1, 2] },
    },
  };
  const room = makeRoom({
    gameRooms: { "auto-5": game },
    roomState: {
      players: {
        p1: { name: "Player One", walletBalance: 0 },
      },
    },
  });

  const changed = await room.processIndependentGameRooms(90000);
  assert.equal(changed, true);
  assert.equal(game.calledNumbers.length, 75);
  assert.equal(Object.values(game.claims).length, 2);
  assert.ok(Object.values(game.claims).every(c => c.status === "confirmed" && c.automatic));
  assert.equal(room.roomState.players.p1.walletBalance, 8);
  assert.equal(game.winnerDisplay.winnerIds.length, 1);
  assert.equal(game.winnerDisplay.prizePool, 8);
});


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
