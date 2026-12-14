import test from "node:test";
import assert from "node:assert/strict";
import worker, { OwnerRegistry } from "../src/index.js";
function registry(seed={}){const values=new Map(Object.entries(seed));const ctx={storage:{get:async k=>values.get(k),put:async(k,v)=>values.set(k,structuredClone(v))},blockConcurrencyWhile:fn=>fn()};return new OwnerRegistry(ctx,{});}
test("production registry lookup exposes only active state for assigned, disabled, and removed IDs",async()=>{
 const r=registry({admins:{a:{phone:"private",gameId:"REAL-ACTIVE",active:true,passwordHash:"private",salt:"private"},b:{phone:"private",gameId:"REAL-DISABLED",active:false}}});
 for(const [gameId,found,active] of [["REAL-ACTIVE",true,true],["REAL-DISABLED",true,false],["REMOVED-ID",false,false]]){
  const response=await r.fetch(new Request("https://registry/admin-assignment-check?gameId="+gameId));
  assert.equal(response.status,200);assert.deepEqual(await response.json(),{gameId,found,active});
 }
});
test("production endpoint requires the exact shared secret and returns no Admin data",async()=>{
 const env={STAGING_ADMIN_LOOKUP_SECRET:"a".repeat(64),OWNER_REGISTRY:{idFromName:()=>"global",get:()=>({fetch:async()=>new Response(JSON.stringify({gameId:"REAL-ACTIVE",found:true,active:true}))})}};
 let r=await worker.fetch(new Request("https://prod/internal/admin-assignment-check?gameId=REAL-ACTIVE"),env);assert.equal(r.status,401);
 r=await worker.fetch(new Request("https://prod/internal/admin-assignment-check?gameId=REAL-ACTIVE",{headers:{Authorization:"Bearer "+"b".repeat(64)}}),env);assert.equal(r.status,401);
 r=await worker.fetch(new Request("https://prod/internal/admin-assignment-check?gameId=REAL-ACTIVE",{headers:{Authorization:"Bearer "+"a".repeat(64)}}),env);assert.equal(r.status,200);
 const data=await r.json();assert.deepEqual(Object.keys(data).sort(),["active","checkedAt","found","gameId"].sort());assert.equal(data.active,true);
});
test("production endpoint rejects malformed Game IDs and non-GET requests",async()=>{
 const env={STAGING_ADMIN_LOOKUP_SECRET:"a".repeat(64)};
 const headers={Authorization:"Bearer "+"a".repeat(64)};
 assert.equal((await worker.fetch(new Request("https://prod/internal/admin-assignment-check?gameId=bad%20id",{headers}),env)).status,400);
 assert.equal((await worker.fetch(new Request("https://prod/internal/admin-assignment-check?gameId=REAL-ID",{method:"POST",headers}),env)).status,405);
});
