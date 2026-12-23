// MONEY-04: actual browser and app UI; fake API intentionally loses successful response.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {chromium} from "playwright";
const origin="http://127.0.0.1:3193";
const server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","3193"],{env:{...process.env,AUTH_URL:origin,AUTH_SECRET:"synthetic-financial-ui-not-production-secret",AUTH_GOOGLE_ID:"synthetic",AUTH_GOOGLE_SECRET:"synthetic",MONGODB_URI:"mongodb://127.0.0.1:1"},stdio:["ignore","inherit","inherit"]});
const user={id:randomUUID(),name:"Synthetic",email:"synthetic@example.invalid"};
const date=new Date().toISOString();
const family={_id:randomUUID(),name:"Synthetic family",ownerId:user.id,currency:"ILS",budgetStartDay:1,members:[{userId:user.id,name:user.name,email:user.email,role:"owner"}],createdAt:date};
const expenses=[],receipts=new Set(),attempts=[];
let mode="commit-and-lose", browser;
try{
 let started=false;for(let i=0;i<60;i++){if(server.exitCode!==null)throw Error("Server exited");try{if((await fetch(origin+"/")).ok){started=true;break;}}catch{}await delay(500);} assert(started);
 const executablePath=process.env.VMESTE_CHROMIUM_EXECUTABLE;
 const args=process.env.VMESTE_CHROMIUM_NO_SANDBOX==="1"?["--no-sandbox","--disable-dev-shm-usage","--no-zygote","--single-process"]:[];
 browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args});
 const context=await browser.newContext({serviceWorkers:"block",viewport:{width:390,height:844}});
 const page=await context.newPage();
 await context.route("**/api/budget/**",async route=>{
  const req=route.request(),path=new URL(req.url()).pathname.replace("/api/budget/","");const headers=req.headers();
  const json=(data,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(data)});
  if(path==="families")return json({user,families:[family]});
  if(path.endsWith("/snapshot"))return json({family,budgets:[],expenses,plans:[],activity:[],invitations:[],nextCursor:null,dataRevision:expenses.length});
  if(path.startsWith("operations/")){assert.equal(headers["x-budget-user"],user.id);const id=path.split("/")[1];return json({acknowledgedOperation:receipts.has(id)?id:null});}
  if(path.endsWith("/expenses")&&req.method()==="POST"){
   assert.equal(headers["x-budget-user"],user.id);const id=headers["x-budget-operation"];assert.match(id,/^[0-9a-f-]{36}$/);attempts.push(id);
   const input=req.postDataJSON();
   if(mode==="lose-before-commit"){mode="commit";return route.abort("failed");}
   if(!receipts.has(id)){expenses.push({_id:id,familyId:family._id,authorId:user.id,...input,revision:1,createdAt:date,updatedAt:date,deletedAt:null});receipts.add(id);}
   if(mode==="commit-and-lose"){mode="commit";return route.abort("failed");}
   return json({acknowledgedOperation:id});
  }
  return json({error:"notFound"},404);
 });
 async function openForm(title){
  await page.locator(".heading-actions button.primary").click();
  await page.locator('dialog input[name="title"]').fill(title);
  await page.locator('dialog input[name="amount"]').fill("12.34");
  await page.locator('dialog button[type="submit"]').click();
  await page.locator("dialog .form-error").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".offline-conflicts").waitFor();
 }
 await page.goto(origin+"/",{waitUntil:"networkidle"});
 await page.locator(".heading-actions button.primary").waitFor();
 await openForm("Synthetic lost response");
 assert.equal(expenses.length,1);
 await page.reload({waitUntil:"networkidle"});
 await page.locator(".offline-conflicts").waitFor();
 await page.locator(".offline-conflicts button.secondary").click();
 await page.locator(".offline-conflicts").waitFor({state:"hidden"});
 assert.equal(attempts.length,1,"receipt lookup resolves committed operation without re-submission");
 assert.equal(expenses.length,1);
 mode="lose-before-commit";
 await openForm("Synthetic precommit failure");
 assert.equal(expenses.length,1);
 await page.locator(".offline-conflicts button.secondary").click();
 await page.locator(".offline-conflicts").waitFor({state:"hidden"});
 assert.equal(expenses.length,2);
 assert.equal(attempts[1],attempts[2],"same stable ID on actual browser retry");
 console.log("PASS: UI lost response, persistent marker after reload, receipt lookup without duplicate, same ID on retry and account-bound headers.");
}finally{
 await browser?.close();
 if(server.exitCode===null){server.kill();await Promise.race([once(server,"exit"),delay(3000)]);}
}
