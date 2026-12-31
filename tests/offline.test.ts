import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { canRestore, canQueueOperation, commitSnapshot, MAX_OFFLINE_AGE, operationFor, projectSnapshot, reconcileAccount, type Account } from "../lib/offline.ts";
import { activeId, changeAccount, lockActive, readAccount, readActive } from "../lib/offline-store.ts";
import { classifySyncResponse, runSync } from "../lib/sync-runtime.mjs";
import { calculateSnapshot } from "../lib/calculators.ts";
import type { RawSnapshot, Person, Family } from "../lib/domain.ts";

const user: Person = { id: "10000000-0000-4000-8000-000000000001", name: "Test", email: "test@example.invalid" };
const family: Family = { _id: "20000000-0000-4000-8000-000000000002", name: "Test family", currency: "ILS", ownerId: user.id, members: [{ userId: user.id, name: user.name, email: user.email, role: "owner" }], createdAt: "2026-12-01T00:00:00.000Z", budgetStartDay: 1, settingsRevision: 0 };
const base: RawSnapshot = { family, expenses: [], plans: [], budgets: [], activity: [], invitations: [], nextCursor: null, dataRevision: 0 };
const path = "families/" + family._id;
const expense = { title: "Synthetic purchase", amountMinor: 1234, date: "2026-12-23", category: "food", payerId: user.id, note: "", account: "" };
const account = (): Account => ({ user, families: [family], snapshots: { [family._id]: base }, queue: [], verifiedAt: Date.now() });
const op = (p: string, method: string, body: unknown) => operationFor(user.id, path + p, method, body, "Test")!;

test("expense, budget, plans and cycle mutations project locally with exact totals and stable entity IDs", () => {
  const create = op("/expenses","POST",expense);
  const edit = op("/expenses/" + create.id,"PATCH",{ ...expense, amountMinor: 2000, revision: 1 });
  const plan = op("/plans","POST",{ title: "Test installments", totalMinor: 3000, paymentCount: 3, firstDate: "2026-12-23", category: "shopping", payerId: user.id });
  const budget = op("/budget","PUT",{month:"2026-12",totalMinor:10000,categoryLimits:{food:5000},revision:0});
  const cycle = op("/settings","PUT",{budgetStartDay:10,revision:0});
  const projected = projectSnapshot(base,[create,edit,plan,budget,cycle],user.id);
  assert.equal(projected.expenses[0]._id,create.id);
  assert.equal(projected.expenses[0].amountMinor,2000);
  assert.equal(projected.expenses[0].revision,2);
  assert.equal(projected.plans[0]._id,plan.id);
  assert.equal(projected.budgets[0].totalMinor,10000);
  assert.equal(projected.family.budgetStartDay,10);
  assert.equal(calculateSnapshot(projected,"2026-12",10).totalMinor,3000);
  const removed = projectSnapshot(base,[create,edit,op("/expenses/" + create.id,"DELETE",{revision:2})],user.id);
  assert.equal(removed.expenses.length,0);
  const cancel = op("/plans/" + plan.id,"DELETE",{revision:1,cancelledFrom:"2027-01-23"});
  assert.equal(projectSnapshot(base,[plan,cancel],user.id).plans[0].cancelledFrom,"2027-01-23");
  assert.equal(base.expenses.length,0);
});

test("server-confirmed create never double-counts, stale update never overwrites, blocked chain is not projected", () => {
  const create = op("/expenses","POST",expense);
  const server = projectSnapshot(base,[create],user.id);
  assert.equal(projectSnapshot(server,[create],user.id).expenses.length,1);
  const stale = op("/expenses/" + create.id,"PATCH",{...expense, amountMinor:9999,revision:1});
  const newer = {...server,expenses:server.expenses.map(e=>({...e,revision:2,amountMinor:4444}))};
  assert.equal(projectSnapshot(newer,[stale],user.id).expenses[0].amountMinor,4444);
  assert.equal(projectSnapshot(base,[{...create,status:"blocked"},op("/expenses","POST",expense)],user.id).expenses.length,0);
  assert.equal(projectSnapshot(base,[create],"other-account").expenses.length,0);
});
test("offline creation validates fields; access and profile mutations cannot enter background queue", () => {
  assert.equal(operationFor(user.id,"profile","PATCH",{name:"A"},"profile"),null);
  assert.equal(operationFor(user.id,path+"/invitations","POST",{},"invite"),null);
  assert.throws(()=>op("/expenses","POST",{...expense,amountMinor:-1}));
});
test("snapshots expire, revoked memberships purge cache, only acknowledged sent operations retire", () => {
  const state=account(); const now=state.verifiedAt;
  assert.equal(canRestore(state,now+MAX_OFFLINE_AGE-1),true);
  assert.equal(canRestore(state,now+MAX_OFFLINE_AGE),false);
  const create=op("/expenses","POST",expense), second=op("/expenses","POST",expense);
  state.queue=[{...create,status:"sent"},{...second,status:"sent"}];
  const done=commitSnapshot(state,{...base,dataRevision:2},[create.id]);
  assert.deepEqual(done.queue.map(q=>q.id),[second.id]);
  assert.equal(commitSnapshot(done,{...base,dataRevision:1},[second.id]).queue.length,1);
  const revoked=reconcileAccount({...state,queue:[create]},user,[]);
  assert.deepEqual(revoked.snapshots,{});
  assert.equal(revoked.queue[0].status,"blocked");
});

test("durable queue survives reopen and ambiguous response, reuses exact operation ID, then blocks conflicts", async () => {
  await changeAccount(user.id,()=>account(),true);
  const payment=op("/expenses","POST",expense);
  await changeAccount(user.id,current=>({...current!,queue:[payment]}));
  assert.equal((await readActive())!.queue[0].id,payment.id);
  const originalFetch=globalThis.fetch;
  const receipts=new Set<string>();
  const requests:string[]=[];
  let dropResponse=true, badAck=false, serverConflict=false, currentUser=user.id;
  globalThis.fetch=async (url,options)=>{
    if (url==="/api/budget/families") return Response.json({user:{...user,id:currentUser},families:currentUser===user.id?[family]:[]});
    const headers=new Headers(options?.headers); const id=headers.get("x-budget-operation")!;
    assert.equal(headers.get("x-budget-user"),user.id); requests.push(id);
    if(serverConflict) return Response.json({error:"conflict"},{status:409});
    receipts.add(id);
    if(dropResponse) {dropResponse=false; throw Error("network dropped after commit");}
    return Response.json(badAck?{ok:true}:{ok:true,acknowledgedOperation:id});
  };
  try {
    assert.equal(await runSync(user.id),"retry");
    assert.equal((await readAccount(user.id))!.queue[0].status,"pending");
    badAck=true;
    assert.equal(await runSync(user.id),"retry");
    assert.equal((await readAccount(user.id))!.queue[0].status,"pending");
    badAck=false;
    assert.equal(await runSync(user.id),"ok");
    assert.deepEqual(requests,[payment.id,payment.id,payment.id]);
    assert.equal(receipts.size,1);
    assert.equal((await readAccount(user.id))!.queue[0].status,"sent");
    const conflict=op("/expenses","POST",expense); const later=op("/expenses","POST",expense);
    await changeAccount(user.id,current=>({...current!,queue:[conflict,later]}));
    serverConflict=true;
    assert.equal(await runSync(user.id),"ok");
    assert.deepEqual((await readAccount(user.id))!.queue.map(q=>q.status),["blocked","pending"]);
    assert.equal(requests.at(-1),conflict.id);
    // A different account session cannot send the prior user's queue.
    await changeAccount(user.id,current=>({...current!,queue:[later]}),true);
    currentUser="30000000-0000-4000-8000-000000000003";
    const count=requests.length;
    assert.equal(await runSync(user.id),"auth");
    assert.equal(requests.length,count);
    assert.equal(await activeId(),undefined);
    assert.equal((await readAccount(user.id))!.queue[0].id,later.id);
  } finally {globalThis.fetch=originalFetch; await changeAccount(user.id,()=>undefined); await lockActive();}
});
test("retry/auth/conflict classification preserves transient failures rather than discarding",()=>{
  assert.equal(classifySyncResponse(503),"retry");assert.equal(classifySyncResponse(429),"retry");
  assert.equal(classifySyncResponse(401),"auth");assert.equal(classifySyncResponse(409),"blocked");
  assert.equal(classifySyncResponse(200),"sent");
});

test("ordinary participants can queue only their own expenses; financial administration is read-only", () => {
  const purchase=op("/expenses","POST",expense);
  const plan=op("/plans","POST",{title:"Test plan",totalMinor:6000,paymentCount:3,firstDate:"2026-12-23",category:"shopping",payerId:user.id});
  const budget=op("/budget","PUT",{month:"2026-12",totalMinor:10000,categoryLimits:{},revision:0});
  const cycle=op("/settings","PUT",{budgetStartDay:10,revision:0});
  const own=projectSnapshot(base,[purchase],user.id).expenses[0];
  const other={...own,_id:"30000000-0000-4000-8000-000000000003",authorId:"another-user"};
  const editOwn=op("/expenses/"+own._id,"PATCH",{...expense,revision:1,amountMinor:2000});
  const deleteOther=op("/expenses/"+other._id,"DELETE",{revision:1});
  const editPlan=op("/plans/"+plan.id,"PATCH",{...plan.body,revision:1});
  const cancelPlan=op("/plans/"+plan.id,"DELETE",{revision:1,cancelledFrom:"2027-01-01"});
  for (const role of ["owner","admin","contributor","viewer"] as const) {
    const currentFamily={...family,members:family.members.map(m=>({...m,role}))};
    const snapshot={...base,family:currentFamily,expenses:[own,other],plans:projectSnapshot(base,[plan],user.id).plans};
    const record={...account(),families:[currentFamily],snapshots:{[family._id]:snapshot}};
    const manage=role==="owner"||role==="admin";
    assert.equal(canQueueOperation(record,purchase),role!=="viewer");
    assert.equal(canQueueOperation(record,editOwn),role!=="viewer");
    assert.equal(canQueueOperation(record,deleteOther),manage);
    for(const action of [plan,editPlan,cancelPlan,budget,cycle]) assert.equal(canQueueOperation(record,action),manage);
    assert.equal(projectSnapshot(snapshot,[editPlan],user.id).plans[0].revision,manage?2:1);
    assert.equal(projectSnapshot(snapshot,[deleteOther],user.id).expenses.length,manage?1:2);
  }
  // A refreshed role denies queuing even if the cached snapshot came from an administrator.
  const old={...account(),queue:[plan]};
  const contributor={...family,members:family.members.map(m=>({...m,role:"contributor" as const}))};
  const updated=reconcileAccount(old,user,[contributor]);
  assert.equal(updated.snapshots[family._id].family.members[0].role,"contributor");
  assert.equal(projectSnapshot(updated.snapshots[family._id],updated.queue,user.id).plans.length,0);
});

test("MONEY-05 existing expense conversion projects one schedule, preserves author and avoids duplicate accounting", () => {
  const created=op("/expenses","POST",{...expense,amountMinor:36700,date:"2026-12-31"});
  const stored=projectSnapshot(base,[created],user.id);
  const old={...stored.expenses[0],authorId:"30000000-0000-4000-8000-000000000003"};
  const original={...stored,expenses:[old]};
  const input={title:old.title,totalMinor:36700,paymentCount:3,firstDate:old.date,category:old.category,payerId:old.payerId,note:old.note,account:old.account,revision:1};
  const conversion=op("/expenses/"+old._id,"POST",input);
  const projected=projectSnapshot(original,[conversion],user.id);
  assert.equal(projected.expenses.length,0);
  assert.equal(projected.plans.length,1); assert.equal(projected.plans[0]._id,conversion.id);
  assert.equal(projected.plans[0].authorId,old.authorId);
  assert.equal(calculateSnapshot(projected,"2026-12",1).committedMinor,12234);
  assert.equal(calculateSnapshot(projected,"2027-01",1).committedMinor,12233);
  assert.equal(calculateSnapshot(projected,"2027-02",1).committedMinor,12233);
  const subsequent=op("/plans/"+conversion.id,"PATCH",{...input,revision:1,title:"Edited schedule"});
  assert.equal(projectSnapshot(projected,[conversion,subsequent],user.id).plans[0].title,"Edited schedule");
  assert.equal(projectSnapshot(projected,[conversion],user.id).plans.length,1);
  const stale={...original,expenses:[{...old,revision:2}]};
  assert.deepEqual(projectSnapshot(stale,[conversion],user.id).expenses,stale.expenses);
  assert.equal(projectSnapshot(stale,[conversion],user.id).plans.length,0);
  assert.equal(projectSnapshot(original,[{...conversion,status:"blocked"}],user.id).expenses.length,1);
  assert.throws(()=>op("/expenses/"+old._id,"POST",{...input,paymentCount:1}));
  for (const role of ["owner","admin","contributor","viewer"] as const) {
    const currentFamily={...family,members:family.members.map(m=>({...m,role}))};
    const snapshot={...original,family:currentFamily};
    const record={...account(),families:[currentFamily],snapshots:{[family._id]:snapshot}};
    const manage=role==="owner"||role==="admin";
    assert.equal(canQueueOperation(record,conversion),manage);
    assert.equal(projectSnapshot(snapshot,[conversion],user.id).plans.length,manage?1:0);
  }
});
