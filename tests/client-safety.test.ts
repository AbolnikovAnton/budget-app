import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { operationFor, type Account } from "../lib/offline.ts";
import { isApiResponse, isAccount, isQueuedOperation, isAcknowledgement } from "../lib/validation.mjs";
import { chooseOnlineAttempt, readOnlineMarker, rememberOnlineMarker, clearOnlineMarker, canReviewUnconfirmed } from "../lib/online-operation.ts";
import { readAccount, changeAccount, readActive } from "../lib/offline-store.ts";
import { runSync } from "../lib/sync-runtime.mjs";

const user={id:"10000000-0000-4000-8000-000000000001",name:"Test",email:"synthetic@example.invalid"};
const family={_id:"20000000-0000-4000-8000-000000000002",name:"Synthetic",ownerId:user.id,currency:"ILS" as const, members:[{userId:user.id,name:user.name,email:user.email,role:"owner" as const}],createdAt:"2026-12-23T00:00:00.000Z"};
const base={family,expenses:[],plans:[],budgets:[],activity:[],invitations:[],nextCursor:null,dataRevision:0};
const input={title:"Synthetic purchase",amountMinor:1234,date:"2026-12-23",category:"food",payerId:user.id,note:"",account:""};
const path="families/"+family._id+"/expenses";
const op=()=>operationFor(user.id,path,"POST",input,input.title)!;
const account=():Account=>({user,families:[family],snapshots:{[family._id]:base},queue:[op()],verifiedAt:Date.now()});
const other="30000000-0000-4000-8000-000000000003";

test("online uncertain attempts atomically reuse a durable opaque marker across tabs and reopen",async()=>{
 const first=chooseOnlineAttempt(undefined,undefined,op())!;
 const alternate=op();
 const claimed=await Promise.all([rememberOnlineMarker(user.id,first.operation.id,1000),rememberOnlineMarker(user.id,alternate.id,1000)]);
 assert.equal(claimed[0]?.id,first.operation.id);
 assert.equal(claimed[1]?.id,first.operation.id);
 const marker=await readOnlineMarker(user.id);
 assert.deepEqual(marker,{id:first.operation.id,lastAttemptAt:1000});
 assert.equal(await readOnlineMarker(other),undefined);
 assert.equal(chooseOnlineAttempt(marker?.id,first,op())?.operation.id,first.operation.id);
 const different=operationFor(user.id,path,"POST",{...input,amountMinor:555},"Test")!;
 assert.equal(chooseOnlineAttempt(marker?.id,first,different),undefined);
 assert.equal(chooseOnlineAttempt(marker?.id,undefined,op()),undefined);
 assert(!canReviewUnconfirmed(marker!,90_999));assert(canReviewUnconfirmed(marker!,91_000));
 assert.equal(await clearOnlineMarker(user.id,other),false);
 assert.equal(await clearOnlineMarker(user.id,marker!.id,2000),false);
 assert.deepEqual(await readOnlineMarker(user.id),marker);
 assert.equal(await clearOnlineMarker(user.id,marker!.id),true);
 assert.equal(await readOnlineMarker(user.id),undefined);
});

test("API boundary rejects unrelated family, wrong identity, malformed records, and nonmatching acknowledgements",()=>{
 assert.equal(isApiResponse("families","GET",{user,families:[family]},user.id),true);
 assert.equal(isApiResponse("families","GET",{user:{...user,id:other},families:[family]},user.id),false);
 assert.equal(isApiResponse("families/"+family._id+"/snapshot","GET",base,user.id),true);
 assert.equal(isApiResponse("families/"+other+"/snapshot","GET",base,user.id),false);
 assert.equal(isApiResponse("families/"+family._id+"/snapshot","GET",{...base,expenses:[{amountMinor:5}]},user.id),false);
 assert.equal(isApiResponse("families/"+family._id+"/snapshot","GET",{...base,family:{...family,members:[{...family.members[0],role:"bogus"}]}},user.id),false);
 assert.equal(isApiResponse("families/"+family._id+"/expenses?dataRevision=0","GET",{expenses:[],nextCursor:null},user.id),false);
 assert.equal(isAcknowledgement({ok:true},other),false);
 assert.equal(isAcknowledgement({acknowledgedOperation:other,error:"conflict"},other),false);
 assert.equal(isAcknowledgement({acknowledgedOperation:other},other),true);
 assert.equal(isAcknowledgement({acknowledgedOperation:user.id},other),false);
 assert.equal(isApiResponse("operations/"+other,"GET",{acknowledgedOperation:null},user.id),true);
 assert.equal(isApiResponse("operations/"+other,"GET",{acknowledgedOperation:user.id},user.id),false);
});

test("persisted operation validation rejects cross-account, unexpected routes and injected financial fields",()=>{
 const entry=op();
 assert.equal(isQueuedOperation(entry,user.id),true);
 assert.equal(isQueuedOperation({...entry,userId:other},user.id),false);
 assert.equal(isQueuedOperation({...entry,path:"profile",method:"PATCH"},user.id),false);
 assert.equal(isQueuedOperation({...entry,body:{...entry.body,authorId:other}},user.id),false);
 assert.equal(isAccount(account(),user.id),true);
 const wrong=account(); wrong.snapshots[family._id]={...base,family:{...family,_id:other}};
 assert.equal(isAccount(wrong,user.id),false);
});

test("corrupt durable state is preserved and not sent or silently replaced",async()=>{
 const state=account();
 await changeAccount(user.id,()=>state,true);
 const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open("vmeste-offline-v1",1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
 const corrupt={...state,queue:[{...state.queue[0],body:{amountMinor:"not a number"}}]};
 await new Promise<void>((resolve,reject)=>{const tx=db.transaction("state","readwrite");tx.objectStore("state").put(corrupt,"account:"+user.id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)});
 const oldFetch=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;throw Error("must not send")};
 try {
  await assert.rejects(readActive(),/offlineStorage/);
  await assert.rejects(changeAccount(user.id,()=>account()),/offlineStorage/);
  assert.equal(await runSync(user.id),"retry");assert.equal(calls,0);
  const raw=await new Promise<any>((resolve,reject)=>{const r=db.transaction("state").objectStore("state").get("account:"+user.id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  assert.deepEqual(raw,corrupt);
 } finally {
  globalThis.fetch=oldFetch;
  await new Promise<void>((resolve,reject)=>{const tx=db.transaction("state","readwrite");tx.objectStore("state").delete("account:"+user.id);tx.objectStore("state").delete("active");tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error)});
  db.close();
 }
});

test("queued conversion validates exact plan fields, identifier, count and revision",()=>{
 const conversion=operationFor(user.id,path+"/"+other,"POST",{title:"Conversion",totalMinor:36700,paymentCount:3,firstDate:"2026-12-31",category:"food",payerId:user.id,revision:1},"Conversion")!;
 assert(isQueuedOperation(conversion,user.id));
 for(const body of [{...conversion.body,revision:0},{...conversion.body,paymentCount:1},{...conversion.body,authorId:other},{...conversion.body,firstDate:"2099-12-31"}]){
  assert.equal(isQueuedOperation({...conversion,body},user.id),false);
 }
 assert.equal(isQueuedOperation({...conversion,path:path+"/invalid"},user.id),false);
});
