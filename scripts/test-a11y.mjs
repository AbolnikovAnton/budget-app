// A11Y-01, I18N-01. Run against synthetic/demo data only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import axe from "axe-core";

const origin = "http://127.0.0.1:3191";
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "3191"], {
  env: {...process.env, AUTH_URL:origin, AUTH_SECRET:"synthetic-a11y-only-not-a-production-secret-123", AUTH_GOOGLE_ID:"synthetic", AUTH_GOOGLE_SECRET:"synthetic", MONGODB_URI:"mongodb://127.0.0.1:1"},
  stdio:["ignore","inherit","inherit"]
});
let browser;
try {
  let started = false;
  for (let i=0;i<60;i++) {
    if (server.exitCode !== null) throw new Error("Local app server exited");
    try { if ((await fetch(origin+"/demo")).ok) {started=true;break;} } catch {}
    await delay(500);
  }
  assert(started, "Local demo server must start");
  const executablePath = process.env.VMESTE_CHROMIUM_EXECUTABLE;
  const args = process.env.VMESTE_CHROMIUM_NO_SANDBOX === "1" ? ["--no-sandbox","--disable-dev-shm-usage","--disable-gpu","--no-zygote","--single-process"] : [];
  const launch=()=>chromium.launch({headless:true, ...(executablePath ? {executablePath} : {}), args});
  browser = await launch();
  let scans=0;
  async function scan(page, name) {
    await page.evaluate(axe.source);
    const report = await page.evaluate(() => window.axe.run({runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}}));
    const violations = report.violations.map(v => ({rule:v.id, nodes:v.nodes.map(n=>({target:n.target,problem:n.failureSummary}))}));
    assert.deepEqual(violations, [], name);
    const layout = await page.evaluate(()=>({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));
    assert(layout.scroll <= layout.width + 1, name + " has horizontal overflow");
    scans++;
    console.log("PASS", name, "manual review items", report.incomplete.length);
  }
  for (const width of [1365,320]) {
    const page = await browser.newPage({viewport:{width,height:900},hasTouch:width===320,isMobile:width===320,reducedMotion:"reduce"});
    await page.route("**/*", route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    await page.goto(origin+"/",{waitUntil:"networkidle"});
    await scan(page,width+" login RU dark");
    assert.match(await page.locator(".language-button").getAttribute("aria-label"),/^EN/);
    await page.locator(".language-button").click();
    assert.equal(await page.locator("html").getAttribute("lang"),"en");
    await page.getByRole("button",{name:"Light theme",exact:true}).click();
    await scan(page,width+" login EN light");
    await page.getByRole("button",{name:"Dark theme",exact:true}).click();
    await page.locator(".language-button").click();
    await page.goto(origin+"/demo",{waitUntil:"networkidle"});
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(()=>document.activeElement.className),"skip-link");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"main-content");
    for (const theme of ["dark","light"]) {
      for (let tab=0;tab<6;tab++) {
        await page.locator(".main-nav button").nth(tab).click();
        await scan(page,width+" "+theme+" tab "+tab);
      }
      if(theme==="dark"){
        await page.locator(".language-button").click();
        assert.equal(await page.locator("html").getAttribute("lang"),"en");
        await page.getByRole("button",{name:"Light theme",exact:true}).click();
        assert.equal(await page.locator("html").getAttribute("data-theme"),"light");
      }
    }
    await page.locator(".main-nav button").first().click();
    const expenseButton=page.locator(".heading-actions button.primary");
    await expenseButton.click();
    await scan(page,width+" expense dialog");
    const formDialog=page.getByRole("dialog",{name:"Add expense"});
    await formDialog.getByRole("combobox",{name:"Payments",exact:true}).selectOption("installments");
    await formDialog.getByRole("textbox",{name:/^Total amount/}).fill("367");
    await formDialog.getByRole("spinbutton",{name:"Number of payments / months"}).fill("3");
    assert(await formDialog.getByText("Monthly payment",{exact:true}).isVisible());
    await scan(page,width+" installment purchase dialog");
    await formDialog.getByRole("combobox",{name:"Payments",exact:true}).selectOption("single");
    assert.equal(await formDialog.getByRole("spinbutton",{name:"Number of payments / months"}).count(),0);
    assert.equal(await formDialog.getByRole("textbox",{name:/^Amount/}).inputValue(),"367");
    await page.keyboard.press("Tab");
    assert(await page.evaluate(()=>document.activeElement?.closest("dialog[open]")!==null),"dialog focus");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("dialog[open]").count(),0);
    assert(await expenseButton.evaluate(el=>document.activeElement===el),"focus returns to trigger");
    await page.getByRole("button",{name:"Expenses",exact:true}).click();
    const editButton=page.getByRole("button",{name:"Edit expense: Weekly groceries",exact:true});
    await editButton.click();
    const editDialog=page.getByRole("dialog",{name:"Edit expense"});
    assert.equal(await editDialog.getByRole("combobox",{name:"Payments",exact:true}).inputValue(),"single");
    assert.equal(await editDialog.getByRole("textbox",{name:/^Amount/}).inputValue(),"386.50");
    await editDialog.getByRole("combobox",{name:"Payments",exact:true}).selectOption("installments");
    await editDialog.getByRole("spinbutton",{name:"Number of payments / months"}).fill("3");
    assert(await editDialog.getByText(/The existing expense will be replaced/).isVisible());
    await scan(page,width+" edit existing purchase installments");
    await page.keyboard.press("Escape");
    assert(await editButton.evaluate(el=>document.activeElement===el),"edit dialog focus returns");
    await page.getByRole("button",{name:"Overview",exact:true}).click();
    const avatar = page.locator(".profile-avatar-button");
    const syntheticImage=await page.locator(".stat-card").first().screenshot({animations:"disabled"});
    await avatar.click();
    await scan(page,width+" profile dialog");
    const choose=page.getByRole("button",{name:"Choose photo"});
    await choose.focus();
    // Inject synthetic file without relying on the OS file chooser in headless CI.
    await page.locator('input[type="file"]').setInputFiles({name:"synthetic.png",mimeType:"image/png",buffer:syntheticImage});
    await page.locator(".crop-canvas").waitFor({state:"visible"});
    await scan(page,width+" crop dialog");
    const sliders=page.locator(".crop-slider input");
    assert.equal(await sliders.count(),3);
    await sliders.first().focus();
    const before=await sliders.first().inputValue();
    await page.keyboard.press("ArrowRight");
    assert.notEqual(await sliders.first().inputValue(),before);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("dialog[open]").count(),0);
    assert(await avatar.evaluate(el=>document.activeElement===el),"profile focus returns to trigger");
    await page.close();
    if (process.env.VMESTE_CHROMIUM_NO_SANDBOX === "1") { await browser.close(); browser=await launch(); }
  }
  const noJs = await browser.newPage({javaScriptEnabled:false,viewport:{width:390,height:844}});
  await noJs.goto(origin+"/",{waitUntil:"domcontentloaded"});
  const text=await noJs.locator("body").innerText();
  assert(/JavaScript/i.test(text),"No-JS fallback explains the requirement");
  assert(!/Загружаем ваш бюджет|Loading your budget/i.test(text),"No indefinite loading in no-JS fallback");
  await noJs.close();
  console.log(scans,"automated axe scans passed; keyboard and no-JS fallback passed. Manual assistive technology review still required.");
} finally {
  await browser?.close();
  if(server.exitCode===null){server.kill();await Promise.race([once(server,"exit"),delay(3000)]);}
}
