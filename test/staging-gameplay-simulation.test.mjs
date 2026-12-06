import test from "node:test";
import assert from "node:assert/strict";
import { BingoRoom } from "../src/index.js";

function makeSyntheticRoom(roomIndex) {
  const players = {};
  const gamePlayers = {};
  for (let i = 0; i < 5; i++) {
    const playerId = `synthetic-${roomIndex}-player-${i + 1}`;
    players[playerId] = { name: playerId, walletBalance: 0 };
    gamePlayers[playerId] = {
      approvedCards: [1, 2],
      cardPurchases: [{ paymentMethod: "wallet", gameRound: 1, cards: [1, 2] }],
    };
  }

  const game = {
    id: `auto-${roomIndex + 1}`,
    cardPrice: 5,
    controlMode: "automatic",
    gameRound: 1,
    gameStarted: false,
    gameStartedAt: 0,
    calledNumbers: [],
    pattern: "all5",
    patternName: "Any 1 Line",
    patternHistory: [],
    autoStartStartedAt: 1000,
    autoStartCompletedAt: 0,
    nextCallAt: 0,
    roundSalesTotal: 100,
    claims: {},
    players: gamePlayers,
  };

  const room = Object.create(BingoRoom.prototype);
  room.roomState = {
    gameRound: 1,
    players,
    depositConfig: { enabled: true },
    winnerHistory: [],
  };
  room.gameRooms = { [game.id]: game };
  room.broadcastGameRoom = async () => {};
  room.saveState = async () => {};
  room.saveGameRooms = async () => {};
  room.scheduleRoomAlarm = async () => {};
  room.broadcast = () => {};
  return { room, game, players };
}

test("100 synthetic players across 20 isolated rooms complete the automatic game flow", async () => {
  const rooms = Array.from({ length: 20 }, (_, i) => makeSyntheticRoom(i));
  assert.equal(rooms.reduce((n, item) => n + Object.keys(item.players).length, 0), 100);

  // The 80-second timer must not start early.
  for (const { room, game } of rooms) {
    await room.processIndependentGameRooms(80999);
    assert.equal(game.gameStarted, false);
  }

  // At 80 seconds, every room starts from its own wallet-purchase count.
  for (const { room, game } of rooms) {
    await room.processIndependentGameRooms(81000);
    assert.equal(game.gameStarted, true);
    assert.equal(game.gameStartedAt, 81000);
    assert.equal(game.autoStartCompletedAt, 81000);
  }

  // Simulate the final called number and verify automatic claims/settlement.
  for (const { room, game } of rooms) {
    game.calledNumbers = Array.from({ length: 74 }, (_, i) => i + 1);
    game.nextCallAt = 0;
    const changed = await room.processIndependentGameRooms(82000);
    assert.equal(changed, true);
    assert.equal(game.calledNumbers.length, 75);
    const claims = Object.values(game.claims);
    assert.ok(claims.length > 0, "winning cards should be claimed automatically");
    assert.ok(claims.every(claim =>
      claim.status === "confirmed" && claim.automatic && claim.serverVerified
    ));
    assert.ok(game.winnerDisplay);
    assert.ok(game.winnerDisplay.winnerIds.length > 0);
    for (const playerId of game.winnerDisplay.winnerIds) {
      assert.ok(room.roomState.players[playerId].walletBalance > 0,
        "each unique winning player should receive their share once");
    }
  }
});
