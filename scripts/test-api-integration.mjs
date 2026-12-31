// AUTH-01 ACCESS-01/02/03 MONEY-04 SEC-01. Synthetic sessions and isolated DB only.
import assert from "node:assert/strict";
import {randomUUID,randomBytes} from "node:crypto";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {MongoClient} from "mongodb";
import {encode} from "next-auth/jwt";
import sharp from "sharp";

const uri=process.env.TEST_MONGODB_URI;
assert(uri && /^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/?\?(?:[A-Za-z0-9=&_-])+$/u.test(uri),"TEST_MONGODB_URI must explicitly point at one disposable local replica set");
const dbName="vmeste_test_"+randomUUID().replaceAll("-","");
const secret=randomBytes(32).toString("base64url");
const origin="http://127.0.0.1:3192";
const cookieName="authjs.session-token";
const client=new MongoClient(uri,{serverSelectionTimeoutMS:10000});
const users=Object.fromEntries(["owner","admin","contributor","viewer","outsider"].map(name=>[name,{id:randomUUID(),name,email:name+"@example.invalid"}]));
const cookies=new Map();
let server,db;
const check=async (person,path,method="GET",body,expected=200,opts={})=>{
  const headers={...(person?{Cookie:cookies.get(person.id)}:{}),...(method!=="GET"?{Origin:origin,"Content-Type":"application/json"}:{}),...(person?{"X-Budget-User":person.id}:{}),...opts.headers};
  for(const key of Object.keys(headers)) if(headers[key]===null) delete headers[key];
  const r=await fetch(origin+"/api/budget/"+path,{method,headers,...(method!=="GET"?{body:typeof body==="string"?body:JSON.stringify(body??{})}:{}),signal:AbortSignal.timeout(20000)});
  const data=await r.json();
  assert.equal(r.status,expected,method+" "+path+" "+JSON.stringify(data));
  assert.match(r.headers.get("cache-control"),/no-store/);
  return data;
};
try{
 await client.connect();db=client.db(dbName);
 assert.equal((await client.db("admin").command({hello:1})).setName,"rs0","Only test replica set named rs0");
 await db.collection("users").insertMany(Object.values(users).map(u=>({_id:u.id,googleSub:"synthetic:"+u.id,name:u.name,email:u.email,familyCount:0,createdAt:new Date().toISOString()})));
 for(const person of Object.values(users))cookies.set(person.id,cookieName+"="+await encode({token:{userId:person.id,name:person.name,email:person.email,sub:person.id},secret,salt:cookieName,maxAge:3600}));
 server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","3192"],{env:{...process.env,AUTH_URL:origin,AUTH_SECRET:secret,AUTH_GOOGLE_ID:"synthetic-test",AUTH_GOOGLE_SECRET:"synthetic-test",MONGODB_URI:uri,MONGODB_DB:dbName},stdio:["ignore","inherit","inherit"]});
 let ready=false;
 for(let i=0;i<60;i++){if(server.exitCode!==null)throw Error("Test server exited");try{if((await fetch(origin+"/")).ok){ready=true;break;}}catch{}await delay(500);}
 assert(ready,"server ready");
 const {owner,admin,contributor,viewer,outsider}=users;
 await check(null,"families","GET",undefined,401);
 await check(owner,"families","POST",{name:"synthetic",currency:"ILS",budgetStartDay:10},403,{headers:{Origin:"https://example.invalid"}});
 const create=async who=>(await check(who,"families","POST",{name:"Synthetic "+who.name,currency:"ILS",budgetStartDay:10})).family._id;
 const familyId=await create(owner), otherId=await create(outsider);const family="families/"+familyId;
 for(const role of ["admin","contributor","viewer"]){
  const {token}=await check(owner,family+"/invitations","POST",{email:users[role].email,role});
  await check(outsider,"join","POST",{token},403);
  assert.equal((await check(users[role],"join","POST",{token})).familyId,familyId);
  await check(users[role],"join","POST",{token},400);
 }
 await check(outsider,family+"/snapshot","GET",undefined,404);
 await check(owner,"families/"+otherId+"/snapshot","GET",undefined,404);
 await check(owner,"profile","PATCH",{name:"wrong"},401,{headers:{"X-Budget-User":outsider.id}});
 await check(owner,"profile","PATCH",{name:"wrong"},400,{headers:{"X-Budget-User":null}});
 await check(owner,"profile","PATCH",JSON.stringify({name:"x".repeat(25000)}),413);
 const version=randomUUID();
 await db.collection("users").updateOne({_id:owner.id},{$set:{avatarVersion:version,avatar:await sharp({create:{width:160,height:160,channels:3,background:"#294939"}}).webp().toBuffer()}});
 for(const [person,status] of [[owner,200],[contributor,200],[outsider,404]]){
  const r=await fetch(origin+"/api/budget/avatar/"+owner.id+"?v="+version,{headers:{Cookie:cookies.get(person.id)}});
  assert.equal(r.status,status,"avatar membership");
  assert.match(r.headers.get("cache-control"),/no-store/);
 }
 assert.equal((await db.collection("users").findOne({_id:owner.id})).displayName,undefined);
 for(const who of [owner,admin,contributor,viewer])await check(who,family+"/snapshot");
 const makeExpense=(who,title="Synthetic expense")=>({title,amountMinor:1200,date:"2026-12-23",category:"food",payerId:who.id,note:"",account:""});
 await check(contributor,family+"/expenses","POST",makeExpense(contributor),409);
 const op=randomUUID(), opHeaders={"X-Budget-Operation":op};
 const created=await check(contributor,family+"/expenses","POST",makeExpense(contributor),200,{headers:opHeaders});
 assert.equal(created.acknowledgedOperation,op);
 const duplicate=await check(contributor,family+"/expenses","POST",makeExpense(contributor),200,{headers:opHeaders});
 assert.equal(duplicate.acknowledgedOperation,op);
 assert.equal((await check(contributor,"operations/"+op)).acknowledgedOperation,op);
 assert.equal((await check(outsider,"operations/"+op)).acknowledgedOperation,null);
 await check(contributor,"operations/"+op,"GET",undefined,400,{headers:{"X-Budget-User":null}});
 assert.equal(await db.collection("expenses").countDocuments({_id:op,familyId}),1);
 await check(contributor,family+"/expenses","POST",makeExpense(contributor,"Different"),409,{headers:opHeaders});
 const ownerOp=randomUUID();await check(owner,family+"/expenses","POST",makeExpense(owner),200,{headers:{"X-Budget-Operation":ownerOp}});
 await check(contributor,family+"/expenses/"+ownerOp,"DELETE",{revision:1},403,{headers:{"X-Budget-Operation":randomUUID()}});
 await check(viewer,family+"/expenses","POST",makeExpense(viewer),403,{headers:{"X-Budget-Operation":randomUUID()}});
 const plan={title:"Synthetic plan",totalMinor:12000,paymentCount:12,firstDate:"2026-12-23",category:"bills",payerId:owner.id};
 await check(contributor,family+"/plans","POST",plan,403,{headers:{"X-Budget-Operation":randomUUID()}});
 await check(admin,family+"/plans","POST",plan,200,{headers:{"X-Budget-Operation":randomUUID()}});
 const conversion={...plan,title:"Converted synthetic purchase",totalMinor:1200,paymentCount:3,payerId:contributor.id,revision:1};
 const convertPath=family+"/expenses/"+op, convertId=randomUUID(), convertHeaders={"X-Budget-Operation":convertId};
 await check(admin,convertPath,"POST",conversion,409);
 await check(contributor,convertPath,"POST",conversion,403,{headers:{"X-Budget-Operation":randomUUID()}});
 await check(viewer,convertPath,"POST",conversion,403,{headers:{"X-Budget-Operation":randomUUID()}});
 await check(outsider,convertPath,"POST",conversion,404,{headers:{"X-Budget-Operation":randomUUID()}});
 await check(admin,convertPath,"POST",{...conversion,paymentCount:1},400,{headers:{"X-Budget-Operation":randomUUID()}});
 await check(admin,convertPath,"POST",{...conversion,revision:2},409,{headers:{"X-Budget-Operation":randomUUID()}});
 assert.equal(await db.collection("expenses").countDocuments({_id:op,deletedAt:null}),1);
 assert.equal((await check(admin,convertPath,"POST",conversion,200,{headers:convertHeaders})).acknowledgedOperation,convertId);
 assert.equal((await check(admin,convertPath,"POST",conversion,200,{headers:convertHeaders})).acknowledgedOperation,convertId);
 await check(admin,convertPath,"POST",{...conversion,totalMinor:1300},409,{headers:convertHeaders});
 await check(admin,convertPath,"POST",conversion,404,{headers:{"X-Budget-Operation":randomUUID()}});
 const converted=await db.collection("plans").findOne({_id:convertId,familyId});
 assert.equal(converted.authorId,contributor.id); assert.equal(converted.totalMinor,1200); assert.equal(converted.paymentCount,3);
 assert.equal(await db.collection("plans").countDocuments({_id:convertId}),1);
 const deleted=await db.collection("expenses").findOne({_id:op,familyId});
 assert(deleted.deletedAt); assert.equal(deleted.revision,2); assert.equal(deleted.amountMinor,1200);
 assert.equal(await db.collection("activities").countDocuments({familyId,action:"expenseConverted",title:conversion.title}),1);
 const afterConvert=await check(owner,family+"/snapshot");
 assert(!afterConvert.expenses.some(e=>e._id===op)); assert(afterConvert.plans.some(p=>p._id===convertId));
 // Concurrent different operation IDs cannot convert the same source twice.
 const concurrent={...conversion,title:"Concurrent conversion",payerId:owner.id};
 const racePath=family+"/expenses/"+ownerOp;
 const raced=await Promise.all([randomUUID(),randomUUID()].map(async id=>{
  const response=await fetch(origin+"/api/budget/"+racePath,{method:"POST",headers:{Cookie:cookies.get(owner.id),Origin:origin,"Content-Type":"application/json","X-Budget-User":owner.id,"X-Budget-Operation":id},body:JSON.stringify(concurrent)});
  return response.status;
 }));
 assert.deepEqual(raced.sort(),[200,404]);
 assert.equal(await db.collection("plans").countDocuments({familyId,title:concurrent.title}),1);
 const budget={month:"2026-12",totalMinor:500000,categoryLimits:{food:100000},revision:0};
 const settings={budgetStartDay:12,revision:0};
 for(const who of [contributor,viewer]){
  await check(who,family+"/budget","PUT",budget,403,{headers:{"X-Budget-Operation":randomUUID()}});
  await check(who,family+"/settings","PUT",settings,403,{headers:{"X-Budget-Operation":randomUUID()}});
 }
 const budgetId=randomUUID();await check(admin,family+"/budget","PUT",budget,200,{headers:{"X-Budget-Operation":budgetId}});
 await check(admin,family+"/budget","PUT",budget,200,{headers:{"X-Budget-Operation":budgetId}});
 const settingsId=randomUUID();await check(owner,family+"/settings","PUT",settings,200,{headers:{"X-Budget-Operation":settingsId}});
 await check(owner,family+"/settings","PUT",settings,200,{headers:{"X-Budget-Operation":settingsId}});
 assert.equal((await db.collection("families").findOne({_id:familyId})).settingsRevision,1);
 await check(admin,family+"/members/"+viewer.id,"PATCH",{role:"admin"},403);
 await check(owner,family+"/members/"+contributor.id,"DELETE",{});
 await check(contributor,family+"/snapshot","GET",undefined,404);
 await check(contributor,family+"/expenses","POST",makeExpense(contributor),404,{headers:{"X-Budget-Operation":randomUUID()}});
 assert.equal(await db.collection("expenses").countDocuments({familyId}),2);
 console.log("PASS: synthetic Auth.js sessions; actual Mongo transactions, cross-family denial, invitation binding/replay, four roles, duplicate receipt, conflict, stale account and revocation.");
} finally {
 if(server&&server.exitCode===null){server.kill();await Promise.race([once(server,"exit"),delay(3000)]);}
 if(db)await db.dropDatabase(); await client.close();
}
