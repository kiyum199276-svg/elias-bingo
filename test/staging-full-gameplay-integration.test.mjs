import test from "node:test";
import assert from "node:assert/strict";
import { BingoRoom } from "../src/index.js";

function createRoom(gameId, playerCount = 5) {
  const players = {};
  for (let i = 1; i <= playerCount; i++) {
    players[`p${i}`] = { name: `Synthetic ${gameId} Player ${i}`, phone: `09${String(i).padStart(8,"0")}`, walletBalance: 100 };
  }
  const game = {
    id: "auto-5", gameOptionId: "auto-5", cardPrice: 5, controlMode: "automatic",
    gameRound: 1, gameStarted: false, gameStartedAt: 0, calledNumbers: [],
    pattern: "all5", patternName: "Any 1 Line", patternHistory: [],
    autoStartStartedAt: 0, autoStartCompletedAt: 0, nextCallAt: 0,
    roundSalesTotal: 0, cards: {}, claims: {}, players: {},
  };
  const room = Object.create(BingoRoom.prototype);
  room.ready = Promise.resolve();
  room.roomState = { gameId, gameRound: 1, depositConfig: { enabled: true }, players, winnerHistory: [] };
  room.gameRooms = { "auto-5": game };
  room.env = {};
  room.broadcastEvents = [];
  room.saveState = async () => {};
  room.saveGameRooms = async () => {};
  room.scheduleCombinedRoomAlarm = async () => {};
  room.recordOwnerRevenue = async () => {};
  room.broadcast = () => {};
  room.broadcastGameRoom = async optionId => {
    const current = room.gameRooms[optionId];
    room.broadcastEvents.push({
      optionId,
      gameStarted: current.gameStarted,
      calledCount: (current.calledNumbers || []).length,
      winnerRoundPending: !!current.winnerRoundPending,
    });
  };
  return { room, game };
}

function makeClient(gameId, playerId) {
  let identity = { requestedGameId: gameId, role: "player", playerId };
  const messages = [];
  return {
    messages,
    deserializeAttachment: () => identity,
    serializeAttachment: value => { identity = value; },
    send: raw => messages.push(JSON.parse(raw)),
    close: () => assert.fail("Unexpected WebSocket close"),
  };
}

async function selectAndPurchase(room, gameId, playerId, cards) {
  const client = makeClient(gameId, playerId);
  await room.webSocketMessage(client, JSON.stringify({ type: "PLAYER_SELECT_GAME_OPTION", gameOptionId: "auto-5" }));
  assert.ok(client.messages.some(m => m.type === "GAME_SELECTED"), "player should select the automatic lobby");
  await room.webSocketMessage(client, JSON.stringify({ type: "PLAYER_PURCHASE_CARDS", cards }));
  const result = client.messages.at(-1);
  assert.equal(result.type, "CARD_PURCHASE_SUCCESS", result.message || "wallet card purchase should succeed");
  return result;
}

test("one wallet card never starts; the 80-second timer begins when the second card is bought", async () => {
  const { room, game } = createRoom("STGONECARD", 1);
  const playerId = "p1";
  await selectAndPurchase(room, "STGONECARD", playerId, [1]);
  assert.equal(game.autoStartStartedAt, 0, "one card must not start the countdown");
  const later = Date.now() + 120000;
  await room.processIndependentGameRooms(later);
  assert.equal(game.gameStarted, false, "one card must not auto-start even after 80 seconds");

  await selectAndPurchase(room, "STGONECARD", playerId, [2]);
  const countdownStartedAt = game.autoStartStartedAt;
  assert.ok(countdownStartedAt > 0, "second wallet card should start the countdown");
  await room.processIndependentGameRooms(countdownStartedAt + 79999);
  assert.equal(game.gameStarted, false, "game must not start before 80 seconds");
  await room.processIndependentGameRooms(countdownStartedAt + 80000);
  assert.equal(game.gameStarted, true, "game must start at 80 seconds after the second card");
  assert.equal(game.gameStartedAt, countdownStartedAt + 80000);
});

test("100 real purchase-handler players across 20 rooms complete automatic calls, claims, and wallet settlement", async () => {
  const rooms = Array.from({ length: 20 }, (_, i) => createRoom(`STGLOAD${i + 1}`, 5));
  let authenticatedPurchaseCount = 0;

  for (let roomIndex = 0; roomIndex < rooms.length; roomIndex++) {
    const { room, game } = rooms[roomIndex];
    const gameId = `STGLOAD${roomIndex + 1}`;
    for (let playerIndex = 1; playerIndex <= 5; playerIndex++) {
      const playerId = `p${playerIndex}`;
      const firstCard = (playerIndex - 1) * 2 + 1;
      const result = await selectAndPurchase(room, gameId, playerId, [firstCard, firstCard + 1]);
      assert.equal(result.total, 10);
      assert.equal(result.balance, 90);
      assert.deepEqual(game.players[playerId].approvedCards, [firstCard, firstCard + 1]);
      assert.equal(game.players[playerId].cardPurchases[0].paymentMethod, "wallet");
      assert.equal(game.players[playerId].cardPurchases[0].cards.length, 2);
      authenticatedPurchaseCount++;
    }

    assert.equal(Object.keys(game.players).length, 5);
    assert.equal(game.roundSalesTotal, 50);
    assert.equal(game.autoStartStartedAt > 0, true);
  }

  assert.equal(authenticatedPurchaseCount, 100);
  const startTimes = rooms.map(({ game }) => game.autoStartStartedAt);
  for (let i = 0; i < rooms.length; i++) {
    await rooms[i].room.processIndependentGameRooms(startTimes[i] + 79999);
    assert.equal(rooms[i].game.gameStarted, false, `room ${i + 1} started early`);
    await rooms[i].room.processIndependentGameRooms(startTimes[i] + 80000);
    assert.equal(rooms[i].game.gameStarted, true, `room ${i + 1} did not start at 80 seconds`);
  }

  for (let roomIndex = 0; roomIndex < rooms.length; roomIndex++) {
    const { room, game } = rooms[roomIndex];
    let calls = 0;
    while (!game.winnerRoundPending && calls < 75) {
      await room.processIndependentGameRooms(game.nextCallAt);
      calls++;
    }
    assert.ok(game.winnerRoundPending, `room ${roomIndex + 1} should automatically find a winner`);
    assert.ok(calls > 0 && calls <= 75);
    assert.equal(game.calledNumbers.length, calls);
    assert.ok(game.winnerDisplay?.winnerIds?.length > 0);
    const claims = Object.values(game.claims || {});
    assert.ok(claims.length > 0, "winning cards should be claimed automatically");
    assert.ok(claims.every(claim =>
      claim.status === "confirmed" && claim.automatic === true && claim.serverVerified === true
    ));
    assert.equal(game.winnerDisplay.prizePool, 40);
    assert.ok(Math.abs(game.winnerDisplay.sharePerWinner * game.winnerDisplay.winnerIds.length - 40) < 1e-8);

    const credited = game.winnerDisplay.winnerIds.reduce((sum, id) =>
      sum + (room.roomState.players[id].walletBalance - 90), 0);
    assert.ok(Math.abs(credited - 40) < 1e-8, "winner wallet credits must equal the prize pool");
    assert.equal(game.winnerHistory.at(-1).automatic, true);
    assert.ok(room.broadcastEvents.some(event => event.gameStarted), "start state should be broadcast");
    assert.ok(room.broadcastEvents.some(event => event.calledCount > 0), "called numbers should be broadcast");
    assert.ok(room.broadcastEvents.some(event => event.winnerRoundPending), "winner settlement should be broadcast");
  }

  console.log("PASS: 100 synthetic players completed 200 wallet card purchases across 20 isolated rooms.");
  console.log("PASS: every room waited 80 seconds, called numbers, automatically verified winners, and credited ETB test balances.");
  console.log("Scope: real WebSocket message handlers and Durable Object game-loop logic in isolated in-memory tests; no live payments, production accounts, or production data.");
});
