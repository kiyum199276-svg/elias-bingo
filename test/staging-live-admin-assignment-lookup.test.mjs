import test from "node:test";
import assert from "node:assert/strict";
import { OwnerRegistry } from "../src/index.js";
function registry(seed={},env={STAGING_ADMIN_LOOKUP_SECRET:"s".repeat(64)}){const values=new Map(Object.entries(seed));const ctx={storage:{get:async k=>values.get(k),put:async(k,v)=>values.set(k,structuredClone(v))},blockConcurrencyWhile:fn=>fn()};return new OwnerRegistry(ctx,env);}
async function lookup(r,id){return r.fetch(new Request("https://registry/admin-assignment-get?gameId="+encodeURIComponent(id)));}
test("staging accepts an active production Owner Game ID using authenticated live lookup",async()=>{
 const old=globalThis.fetch;globalThis.fetch=async(url,opts)=>{assert.match(String(url),/elias-bingo\.elum199276kk\.workers\.dev\/internal\/admin-assignment-check/);assert.equal(opts.headers.Authorization,"Bearer "+"s".repeat(64));return new Response(JSON.stringify({gameId:"REAL-ACTIVE",found:true,active:true,checkedAt:123}));};
 try{assert.deepEqual(await (await lookup(registry(),"REAL-ACTIVE")).json(),{gameId:"REAL-ACTIVE",active:true,source:"production-owner"});}finally{globalThis.fetch=old;}
});
test("staging rejects disabled and removed production Game IDs",async()=>{
 const old=globalThis.fetch;globalThis.fetch=async url=>{const gameId=new URL(url).searchParams.get("gameId");return new Response(JSON.stringify({gameId,found:gameId==="REAL-DISABLED",active:false,checkedAt:123}));};
 try{const r=registry();assert.equal((await (await lookup(r,"REAL-DISABLED")).json()).active,false);assert.equal((await (await lookup(r,"REMOVED-ID")).json()).active,false);}finally{globalThis.fetch=old;}
});
test("staging-local Admins continue to work without the production secret",async()=>{
 const old=globalThis.fetch;globalThis.fetch=async()=>{throw Error("unexpected network call");};
 try{assert.deepEqual(await (await lookup(registry({admins:{a:{gameId:"STAGING-ADMIN",active:true}}},{}),"STAGING-ADMIN")).json(),{gameId:"STAGING-ADMIN",active:true,source:"local-owner"});}finally{globalThis.fetch=old;}
});
test("staging fails closed when the live production lookup is unconfigured or unavailable",async()=>{
 const old=globalThis.fetch;globalThis.fetch=async()=>{throw Error("network down");};
 try{assert.equal((await lookup(registry(), "REAL-ID")).status,503);assert.equal((await lookup(registry({},{}),"REAL-ID")).status,503);}finally{globalThis.fetch=old;}
});
test("staging fails closed on malformed production responses",async()=>{
 const old=globalThis.fetch;globalThis.fetch=async()=>new Response(JSON.stringify({gameId:"WRONG",found:true,active:true}));
 try{assert.equal((await lookup(registry(),"REAL-ID")).status,502);}finally{globalThis.fetch=old;}
});
