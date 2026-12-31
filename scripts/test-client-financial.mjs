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
const expenses=[],plans=[],receipts=new Set(),attempts=[];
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
  if(path.endsWith("/snapshot"))return json({family,budgets:[],expenses,plans,activity:[],invitations:[],nextCursor:null,dataRevision:receipts.size});
  if(path.startsWith("operations/")){assert.equal(headers["x-budget-user"],user.id);const id=path.split("/")[1];return json({acknowledgedOperation:receipts.has(id)?id:null});}
  if(path.endsWith("/expenses")&&req.method()==="POST"){
   assert.equal(headers["x-budget-user"],user.id);const id=headers["x-budget-operation"];assert.match(id,/^[0-9a-f-]{36}$/);attempts.push(id);
   const input=req.postDataJSON();
   if(mode==="lose-before-commit"){mode="commit";return route.abort("failed");}
   if(!receipts.has(id)){expenses.push({_id:id,familyId:family._id,authorId:user.id,...input,revision:1,createdAt:date,updatedAt:date,deletedAt:null});receipts.add(id);}
   if(mode==="commit-and-lose"){mode="commit";return route.abort("failed");}
   return json({acknowledgedOperation:id});
  }
  if(/\/expenses\/[a-f0-9-]{36}$/.test(path)&&req.method()==="POST"){
   const id=headers["x-budget-operation"]; assert.equal(headers["x-budget-user"],user.id);
   const target=path.split("/").at(-1), {revision,...input}=req.postDataJSON();
   if(!receipts.has(id)){
    const index=expenses.findIndex(e=>e._id===target&&e.revision===revision);
    assert(index>=0); const [old]=expenses.splice(index,1);
    plans.push({_id:id,familyId:family._id,authorId:old.authorId,...input,revision:1,createdAt:date,updatedAt:date,cancelledFrom:null});
    receipts.add(id);
   }
   if(mode==="commit-and-lose"){mode="commit";return route.abort("failed");}
   return json({acknowledgedOperation:id});
  }
  if(path.endsWith("/plans")&&req.method()==="POST"){
   assert.equal(headers["x-budget-user"],user.id);const id=headers["x-budget-operation"];assert.match(id,/^[0-9a-f-]{36}$/);
   const input=req.postDataJSON();
   if(!receipts.has(id)){plans.push({_id:id,familyId:family._id,authorId:user.id,...input,revision:1,createdAt:date,updatedAt:date,cancelledFrom:null});receipts.add(id);}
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
 await page.getByRole("button",{name:"Добавить расход",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"Добавить расход"});
 await dialog.getByRole("textbox",{name:"На что потратили"}).fill("Synthetic installment purchase");
 await dialog.getByRole("textbox",{name:/^Сумма/}).fill("367");
 await dialog.getByRole("combobox",{name:"Платежи",exact:true}).selectOption("installments");
 await dialog.getByRole("spinbutton",{name:"Количество платежей / месяцев"}).fill("3");
 await dialog.locator('input[name="date"]').fill("2026-12-31");
 assert(await dialog.getByText("Ежемесячный платёж",{exact:true}).isVisible());
 await dialog.getByRole("button",{name:"Сохранить",exact:true}).click();
 await dialog.waitFor({state:"hidden"});
 assert.equal(plans.length,1);
 assert.equal(expenses.length,2,"installment does not create ordinary expense");
 assert.equal(plans[0].totalMinor,36700); assert.equal(plans[0].paymentCount,3); assert.equal(plans[0].firstDate,"2026-12-31");
 assert.equal(plans[0].title,"Synthetic installment purchase");
 assert.equal(plans[0].payerId,user.id);
 await page.getByRole("button",{name:"Расходы",exact:true}).click();
 const original=expenses.find(e=>e.title==="Synthetic lost response");
 await page.getByRole("button",{name:"Изменить расход: Synthetic lost response",exact:true}).click();
 const edit=page.getByRole("dialog",{name:"Изменить расход"});
 assert.equal(await edit.getByRole("combobox",{name:"Платежи",exact:true}).inputValue(),"single");
 assert.equal(await edit.getByRole("textbox",{name:/^Сумма/}).inputValue(),"12.34");
 await edit.getByRole("combobox",{name:"Платежи",exact:true}).selectOption("installments");
 await edit.getByRole("spinbutton",{name:"Количество платежей / месяцев"}).fill("3");
 await edit.getByRole("textbox",{name:/^Общая сумма/}).fill("367");
 await edit.locator('input[name="date"]').fill("2026-12-31");
 assert(await edit.getByText(/Старый расход будет заменён/).isVisible());
 mode="commit-and-lose";
 await edit.getByRole("button",{name:"Сохранить",exact:true}).click();
 await edit.locator(".form-error").waitFor();
 await page.keyboard.press("Escape");
 await page.locator(".offline-conflicts").waitFor();
 await page.reload({waitUntil:"networkidle"});
 await page.locator(".offline-conflicts button.secondary").click();
 await page.locator(".offline-conflicts").waitFor({state:"hidden"});
 assert.equal(expenses.length,1); assert.equal(plans.length,2);
 assert.equal(expenses.some(e=>e._id===original._id),false);
 const converted=plans.find(p=>p.title===original.title);
 assert.equal(converted.totalMinor,36700); assert.equal(converted.paymentCount,3); assert.equal(converted.authorId,original.authorId);
 family.members[0].role="admin";
 family.ownerId=randomUUID();
 family.members.push({userId:family.ownerId,name:"Another owner",email:"owner@example.invalid",role:"owner"});
 await page.reload({waitUntil:"networkidle"});
 await page.getByRole("button",{name:"Расходы",exact:true}).click();
 await page.getByRole("button",{name:"Изменить расход: Synthetic precommit failure",exact:true}).click();
 const demoted=page.getByRole("dialog",{name:"Изменить расход"});
 await demoted.getByRole("combobox",{name:"Платежи",exact:true}).selectOption("installments");
 family.members[0].role="contributor";
 await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
 await demoted.getByRole("alert").getByText("Для этого действия недостаточно прав.").waitFor();
 assert(await demoted.getByRole("button",{name:"Сохранить",exact:true}).isDisabled());
 assert.equal(expenses.length,1);assert.equal(plans.length,2);
 await page.keyboard.press("Escape");
 await page.reload({waitUntil:"networkidle"});
 await page.getByRole("button",{name:"Добавить расход",exact:true}).click();
 assert.equal(await page.getByRole("dialog").getByRole("combobox",{name:"Платежи",exact:true}).count(),0);
 await page.keyboard.press("Escape");
 await page.getByRole("button",{name:"Расходы",exact:true}).click();
 await page.getByRole("button",{name:"Изменить расход: Synthetic precommit failure",exact:true}).click();
 assert.equal(await page.getByRole("dialog").getByRole("combobox",{name:"Платежи",exact:true}).count(),0);
 console.log("PASS: creation and conversion create one plan each; lost conversion response recovers without duplication; contributor cannot select installments in add or edit.");
}finally{
 await browser?.close();
 if(server.exitCode===null){server.kill();await Promise.race([once(server,"exit"),delay(3000)]);}
}
