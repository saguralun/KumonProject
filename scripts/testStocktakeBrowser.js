import express from "express";
import path from "node:path";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { chromium } from "playwright-core";
import pool from "../config/db.js";
import { registerStocktake } from "../routes/stocktake.js";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { randomBytes } from "node:crypto";
import authRoutes from "../routes/authRoutes.js";
import { refreshAccountSession } from "../middleware/auth.js";

const interactive = process.argv.includes("--login");
const client = await pool.connect();
let browser, server, page, store;
try {
  // Only read master data. All application SQL runs against session-local copies.
  for (const name of ["worksheet_master","level_master","subject_master","stock_type_master"])
    await client.query("CREATE TEMP TABLE "+name+" AS SELECT * FROM kumon."+name);
  await client.query(`CREATE TEMP TABLE stock(stock_type_id int,master_id int,quantity int,
    updated_at timestamp,primary key(stock_type_id,master_id));
    CREATE TEMP TABLE worksheet_used(worksheet_date date,cpws boolean,is_stock_processed boolean,worksheet_master_id int)`);
  const db = {
    query:(sql,params)=>client.query(sql.replaceAll("kumon.","pg_temp."),
      params?.map(v=>typeof v==="string" ? v.replace(/^kumon\./,"pg_temp.") : v)),
    release(){}
  };
  const app = express();
  app.use(express.json({limit:"5mb"}));
  if (interactive) {
    const Store = connectPgSimple(session);
    store = new Store({pool,pruneSessionInterval:false});
    app.use(session({store,name:"kumondb.sid",secret:randomBytes(32).toString("hex"),
      resave:false,saveUninitialized:false,cookie:{sameSite:"lax",maxAge:900000}}));
    app.use(refreshAccountSession);
    app.use("/api/auth",authRoutes);
    app.get("/api/stock-summary",(req,res)=>res.json({subjects:[],generatedAt:new Date()}));
    app.get("/worksheet.html",(req,res)=>res.redirect("/stock.html"));
    app.get("/api/server-info",(req,res)=>res.json({port:server.address().port,lanAddresses:[]}));
  } else {
    app.use((req,res,next)=>{req.session={user:{role:"admin",username:"ui-test"}};next()});
  }
  registerStocktake(app,{connect:async()=>db},path.resolve("public"));
  app.use(express.static("public"));
  server = app.listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  browser = await chromium.launch({channel:"msedge",headless:!interactive});
  page = await browser.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror",console.error);
  await page.goto("http://127.0.0.1:"+server.address().port+"/stocktake.html",{waitUntil:"domcontentloaded"});
  if (interactive) {
    await page.waitForURL("**/login.html",{waitUntil:"domcontentloaded"});
    await page.evaluate(()=>document.title="TEST | KumonDB Stock");
    console.log("Waiting for manual login");
    await page.waitForURL("**/stock.html",{timeout:600000,waitUntil:"domcontentloaded"});
    await page.locator('a[href="/stocktake.html"]').first().click({timeout:15000});
    await page.waitForSelector("#year");
    console.log("Real admin login and navigation OK");
  }
  const paths = ["MT","TT","ELE","PST"].map(c=>path.join(process.argv[2],"StocktakeWorksheets_"+c+"_261217.xlsx"));
  const check = async files=>{
    await page.setInputFiles("#files",files);
    await page.click("form button");
    await page.waitForSelector("#preview");
  };
  async function save(accept=true) {
    await page.evaluate(()=>{window.confirm=()=>false});
    await page.click("#save");
    await page.waitForSelector("#stockConfirm[open]");
    assert.equal(await page.innerText("#confirmSummary"),await page.innerText("#summary"));
    await page.click(accept?"#acceptSave":"#cancelSave");
    assert.equal(await page.isVisible("#stockConfirm"),false);
    if(accept) await page.waitForSelector("#message:text('บันทึกสำเร็จ')");
  }
  await page.fill("#year","2099");
  await check(paths);
  assert(await page.isDisabled("#save"));
  await page.fill("#year","2025");
  await page.selectOption("#period","12");
  await check(paths);
  await page.uncheck("#diff");
  assert.equal(await page.locator("#rows tr").count(),1200);
  await page.selectOption("#subject","PST");
  assert.equal(await page.locator("#rows tr").count(),20);
  await save(false);
  assert.equal((await client.query("SELECT * FROM pg_temp.stock")).rowCount,0);
  const first = (await client.query(`SELECT worksheet_master_id id FROM pg_temp.worksheet_master
    JOIN pg_temp.level_master USING(level_master_id) JOIN pg_temp.subject_master USING(subject_id)
    WHERE subject_code='ME' AND level_code='5A' AND worksheet_no=1`)).rows[0].id;
  await client.query(`INSERT INTO pg_temp.worksheet_used VALUES
    ('2025-12-22',true,true,$1),('2025-12-22',false,true,$1),('2025-12-22',true,false,$1),
    ('2025-12-21',true,true,$1),('2025-12-23',true,true,-1)`,[first]);
  await check(paths);
  assert.match(await page.innerText("#summary"),/หักที่ตัดล่วงหน้า 1 ชุด.*นอกยอดนับ 1 ชุด/);
  const count = async()=> (await client.query("SELECT quantity FROM pg_temp.stock WHERE master_id=$1",[first])).rows[0]?.quantity || 0;
  const expected = Number(await page.locator("#rows tr").filter({hasText:"MT / ME"}).filter({hasText:"5A"}).first().locator("td").nth(4).innerText());
  await save();
  assert.equal(await count(),expected-1);
  assert.equal((await client.query("SELECT * FROM pg_temp.stock WHERE master_id=-1")).rowCount,0);
  await check(paths);
  assert(await page.isDisabled("#save"));
  console.log("first import",await page.innerText("#message"));
  const id=(await client.query("SELECT items->0->>'id' AS id FROM pg_temp.stocktake_revision WHERE code='MT'")).rows[0].id;
  const qty=async()=> (await client.query("SELECT quantity FROM pg_temp.stock WHERE master_id=$1",[id])).rows[0].quantity;
  const offset = String(first) === id ? 1 : 0;
  assert.equal(await qty(),31-offset);
  await client.query("UPDATE pg_temp.stock SET quantity=quantity+8 WHERE master_id=$1",[id]);
  await client.query("UPDATE pg_temp.stock SET quantity=quantity-3 WHERE master_id=$1",[id]);
  await client.query("INSERT INTO pg_temp.worksheet_used VALUES('2025-12-22',true,true,$1)",[id]);
  const book=new ExcelJS.Workbook();
  await book.xlsx.readFile(paths[0]);
  async function correct(n){
    book.worksheets[0].getCell("B2").value=n;
    await check({name:path.basename(paths[0]),mimeType:"application/octet-stream",buffer:await book.xlsx.writeBuffer()});
  }
  await correct(29);
  await page.check("#diff");
  console.log(await page.innerText("#rows"));
  assert.equal(await page.locator("#rows tr").count(),1);
  await save();
  assert.equal(await qty(),34-offset);
  await correct(29);
  assert(await page.isDisabled("#save"));
  await correct(30);
  await save();
  assert.equal(await qty(),35-offset);
  assert.equal((await client.query("SELECT * FROM pg_temp.stocktake_revision WHERE code='MT'")).rowCount,3);
  console.log("corrections, duplicate and history OK");
} finally {
  if (interactive && page && !page.isClosed()) {
    const origin = "http://127.0.0.1:"+server.address().port;
    await page.request.post(origin+"/api/auth/logout").catch(()=>{});
    const me = await page.request.get(origin+"/api/auth/me").then(r=>r.json()).catch(()=>null);
    if (me?.user === null) console.log("Logged out");
  }
  await browser?.close();
  server?.close();
  await store?.close();
  client.release(true);
  await pool.end();
}
