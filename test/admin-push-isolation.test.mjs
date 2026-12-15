import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const worker = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const gradle = readFileSync(new URL("../android/app/build.gradle", import.meta.url), "utf8");
const config = JSON.parse(readFileSync(new URL("../android/app/src/admin/google-services.json", import.meta.url), "utf8"));

test("push registration requires a signed Admin session and active account", () => {
  assert.match(worker, /verifyAdminSession\(auth,env\.OWNER_SESSION_SECRET/);
  assert.match(worker, /!state\.active\|\|Number\(state\.authVersion\)!==Number\(session\.ver\)/);
  assert.match(worker, /!account\.active\|\|account\.gameId!==gameId\|\|Number\(account\.authVersion\|\|0\)!==Number\(body\.authVersion\)/);
});

test("an FCM token is assigned to one Admin account and scoped by Game ID", () => {
  assert.match(worker, /if\(item&&item\.token===token\)\{delete devices\[id\];\}/);
  assert.match(worker, /String\(a\.gameId\|\|""\)===gameId&&a\.active===true/);
  assert.match(worker, /item\.gameId===gameId&&Number\(item\.authVersion\|\|0\)===Number\(account\?\.authVersion\|\|0\)/);
});

test("Admin devices are revoked when the Admin account is disabled, deleted, or reset", () => {
  assert.match(worker, /body\.action==="remove"\).*delete this\.adminPushTokens/);
  assert.match(worker, /body\.action==="disable"\).*delete this\.adminPushTokens/);
  assert.match(worker, /body\.action==="reset-password".*delete this\.adminPushTokens/);
});

test("FCM config and Android messaging are Admin-flavor only", () => {
  assert.equal(config.client[0].client_info.android_client_info.package_name, "com.eliasbingo.mobile.admin");
  assert.match(gradle, /adminImplementation platform\("com\.google\.firebase:firebase-bom:34\.19\.0"\)/);
  assert.match(gradle, /adminImplementation "com\.google\.firebase:firebase-messaging"/);
  assert.ok(existsSync(new URL("../android/app/src/admin/java/com/eliasbingo/mobile/AdminFirebaseMessagingService.java", import.meta.url)));
  assert.ok(!existsSync(new URL("../android/app/src/player/google-services.json", import.meta.url)));
});

test("push event hooks exist for registration, deposits, withdrawals, and Bingo outcomes", () => {
  assert.equal(worker.includes("await sendAdminPush("), false, "push delivery must not delay game actions");
  for (const title of ["New player registered", "New deposit request", "New withdrawal request", "Bingo claim needs review", "Bingo winner confirmed"]) {
    assert.ok(worker.includes(title), "Missing push event: " + title);
  }
});
