import { createHash } from "node:crypto";
import { httpError } from "./httpError.js";
import { loadExcel } from "./excelExportService.js";

const subjects = { MT: "ME", ELE: "EFL", TT: "TRP", PST: "ME" };

export async function readCounts(files) {
  if (!Array.isArray(files) || !files.length || files.length > 4)
    throw httpError(400, "เลือกไฟล์ 1 ถึง 4 ไฟล์");
  const ExcelJS = await loadExcel();
  const groups = new Set();
  const counts = [];
  let blanks = 0;
  for (const file of files) {
    const code = /^StocktakeWorksheets_(MT|ELE|TT|PST)(?:_.*)?\.xlsx$/i.exec(file?.name)?.[1].toUpperCase();
    if (!code || groups.has(code)) throw httpError(400, "ชื่อไฟล์ไม่ตรงรูปแบบหรือวิชาซ้ำ");
    groups.add(code);
    const book = new ExcelJS.Workbook();
    try {
      await book.xlsx.load(Buffer.from(file.data, "base64"));
    } catch {
      throw httpError(400, code + " อ่าน Excel ไม่ได้");
    }
    const sheet = book.worksheets[0];
    const width = code === "PST" ? 11 : 21;
    if (book.worksheets.length !== 1 || sheet.columnCount !== width ||
        sheet.getCell("A1").text.trim().toLowerCase() !== "level" || sheet.rowCount > 100)
      throw httpError(400, code + " รูปแบบตารางไม่ถูกต้อง");
    const levels = new Set();
    const start = counts.length;
    for (let c = 2; c <= width; c++) {
      const packet = 1 + (c - 2) * 10;
      if (sheet.getCell(1,c).text.trim() !== String(packet))
        throw httpError(400, code + " หัวคอลัมน์ต้องเป็น " + packet);
    }
    sheet.eachRow((row,i) => {
      if (i === 1) return;
      const label = row.getCell(1).text.trim().toUpperCase();
      const level = code === "PST" ? new Map([["Z1","ZI"],["Z2","ZII"]]).get(label) : label;
      if (!level || levels.has(level)) throw httpError(400, code + " ระดับผิดหรือซ้ำ แถว " + i);
      levels.add(level);
      for (let c = 2; c <= width; c++) {
        const cell = row.getCell(c);
        const qty = cell.value;
        if (qty == null || qty === "") { blanks++; continue; }
        if (!Number.isInteger(qty) || qty < 0 || qty > 2147483647)
          throw httpError(400, code + " ช่อง " + cell.address + " ต้องเป็นจำนวนเต็มตั้งแต่ 0");
        counts.push({ code, subject: subjects[code], level, packet: 1+(c-2)*10, qty });
      }
    });
    if (counts.length === start) throw httpError(400, code + " ไม่มียอดนับ");
  }
  return { counts, blanks };
}

export async function reconcile(db, {counts, blanks}, date, token, actor) {
  if (typeof date !== "string" || !/^20\d\d-(06|12)-21$/.test(date))
    throw httpError(400, "รอบตรวจนับไม่ถูกต้อง");
  if (token) await db.query("LOCK TABLE kumon.worksheet_used, kumon.stock IN SHARE ROW EXCLUSIVE MODE NOWAIT");
  const {rows:[state]} = await db.query(`
    SELECT $1::date > (now() AT TIME ZONE 'Asia/Bangkok')::date AS future,
      count(*) FILTER (WHERE worksheet_date::date <= $1 AND NOT is_stock_processed) AS pending
    FROM kumon.worksheet_used WHERE cpws`, [date]);
  const {rows:cuts} = await db.query(`
    SELECT worksheet_master_id AS id, count(*)::int AS qty
    FROM kumon.worksheet_used
    WHERE cpws AND is_stock_processed AND worksheet_date::date > $1::date
    GROUP BY worksheet_master_id`, [date]);
  const later = new Map(cuts.map(c=>[String(c.id),c.qty]));
  const previous = new Map();
  const newer = new Set();
  const revisions = [];
  for (const table of ["stocktake_log","stocktake_revision"]) {
    const name = "kumon." + table;
    const {rows:[exists]} = await db.query("SELECT to_regclass($1) AS name",[name]);
    if (!exists.name) continue;
    const order = table === "stocktake_log" ? "code" : "revision_id";
    const {rows:history} = await db.query(`SELECT cutoff > $1 AS newer, code,
      CASE WHEN cutoff = $1 THEN items END AS items, recorded_at::text AS stamp
      FROM ${name} WHERE cutoff >= $1 AND code = ANY($2) ORDER BY ${order}`,
      [date,[...new Set(counts.map(i=>i.code))]]);
    for (const row of history) {
      if (row.newer) newer.add(row.code);
      else {
        revisions.push(row.stamp);
        for (const item of row.items) previous.set(String(item.id),item.qty);
      }
    }
  }
  let blocked = state.future ? "ยังไม่ถึงวันตัดสต็อก" :
    newer.size ? "มีรอบใหม่กว่าแล้วสำหรับ " + [...newer].join(", ") :
    +state.pending ? "ยังมีแบบฝึกหัดค้างตัดถึงวันที่เลือก " + state.pending + " รายการ" : "";
  const {rows} = await db.query(`
    SELECT sm.subject_code, lm.level_code, wm.worksheet_no, wm.worksheet_master_id AS id,
           t.stock_type_id AS type, coalesce(s.quantity,0) AS qty
    FROM kumon.worksheet_master wm
    JOIN kumon.level_master lm USING(level_master_id)
    JOIN kumon.subject_master sm ON sm.subject_id=lm.subject_id
    JOIN kumon.stock_type_master t ON t.stock_type_code='WS'
    LEFT JOIN kumon.stock s ON s.master_id=wm.worksheet_master_id AND s.stock_type_id=t.stock_type_id
    WHERE NOT (sm.subject_code='TRP' AND lm.level_code IN ('7A','6A'))`);
  const index = new Map(rows.map(r=>[[r.subject_code,r.level_code,r.worksheet_no].join("/"),r]));
  const seen = new Set();
  const items = counts.map(item=>{
    const key = [item.subject,item.level,item.packet].join("/");
    const match = index.get(key);
    if (!match) throw httpError(400, "ไม่พบแบบฝึกหัด " + key);
    if (seen.has(String(match.id))) throw httpError(400, "พบชุดซ้ำ " + key);
    seen.add(String(match.id));
    const prior = previous.get(String(match.id)) ?? null;
    const before = Number(match.qty);
    // Only the first count replaces the balance. Revisions preserve subsequent movements.
    const deducted = prior === null ? later.get(String(match.id)) ?? 0 : 0;
    const delta = item.qty - deducted - (prior ?? before);
    return {...item, id:match.id, type:match.type, before, prior, deducted, delta, after:before+delta};
  });
  const outside = cuts.reduce((n,c)=>n+(seen.has(String(c.id)) ? 0 : c.qty),0);
  const negative = items.find(i=>i.deducted && i.after < 0);
  if (!blocked && negative) blocked = `${negative.subject} ${negative.level} ชุด ${negative.packet} นับได้น้อยกว่ายอดตัดล่วงหน้า กรุณาตรวจไฟล์`;
  if (!blocked && items.every(i=>i.prior === i.qty)) blocked = "ยอดตรงกับครั้งก่อนทุกชุด";
  const hash = createHash("sha256").update(JSON.stringify([date,items,revisions])).digest("hex");
  if (!token) return {items, blanks, outside, blocked, token:hash};
  if (blocked || hash !== token) throw httpError(409, blocked || "ยอดเปลี่ยนแล้ว กรุณาตรวจใหม่");
  await db.query(`CREATE TABLE IF NOT EXISTS kumon.stocktake_revision (
    cutoff date NOT NULL, code text NOT NULL, actor text, recorded_at timestamptz DEFAULT now(),
    items jsonb NOT NULL, revision_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY)`);
  for (const [code, group] of Object.entries(Object.groupBy(items,i=>i.code))) {
    await db.query(`INSERT INTO kumon.stocktake_revision(cutoff,code,actor,items)
      VALUES ($1,$2,$3,$4)`,[date,code,actor,JSON.stringify(group)]);
  }
  await db.query(`INSERT INTO kumon.stock(stock_type_id,master_id,quantity)
    SELECT type,id,result FROM jsonb_to_recordset($1::jsonb) AS x(type int,id int,result int)
    ON CONFLICT(stock_type_id,master_id) DO UPDATE SET quantity=excluded.quantity,updated_at=now()`,
    [JSON.stringify(items.filter(i=>i.delta).map(i=>({type:i.type,id:i.id,result:i.after})))]);
  return {saved:items.length};
}
