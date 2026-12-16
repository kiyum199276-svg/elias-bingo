import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const player = readFileSync(new URL("../ELIAS_BINGO_300_CARDS_MOBILE.html", import.meta.url), "utf8");
const admin = readFileSync(new URL("../admin-deposit-requests.html", import.meta.url), "utf8");

test("deposit minimum is 30 ETB in the player form and client validation", () => {
  assert.match(player, /id="depositAmount"[^>]*min="30"[^>]*max="5000"/);
  assert.match(player, /amount\s*<\s*30/);
  assert.match(player, /Deposit amount \(30–5,000 ETB\)/);
  assert.match(player, /between 30 and 5,000 ETB/);
});

test("deposit minimum is 30 ETB in server intake, admin credit, and approval validation", () => {
  assert.match(worker, /amount<30/);
  assert.match(worker, /approvedAmount<30/);
  assert.match(worker, /between 30 and 5,000 ETB/);
  assert.match(admin, /amount\.min="30"/);
  assert.match(admin, /approvedAmount<30/);
  assert.match(admin, /between 30 ETB and/);
  assert.doesNotMatch(admin, /amount\.min="50"|approvedAmount<50|between 50 ETB and/);
  assert.doesNotMatch(worker, /amount\s*<\s*50|approvedAmount\s*<\s*50|between 50 and 5,000 ETB/);
});

test("no old 50 ETB minimum remains in player deposit UI", () => {
  assert.doesNotMatch(player, /min="50"|amount\s*<\s*50|50–5,000 ETB|between 50 and 5,000 ETB/);
});
