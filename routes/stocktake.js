import path from "node:path";
import { requireAdmin, requireAdminPage } from "../middleware/auth.js";
import { readCounts, reconcile } from "../services/stocktake.js";
import { createSendError } from "./routeErrorHandler.js";

export function registerStocktake(app, pool, PUBLIC_DIR) {
  app.get("/stocktake.html", requireAdminPage, (req,res) => {
    res.sendFile(path.join(PUBLIC_DIR, "stocktake.html"));
  });
  app.post("/api/stocktake", requireAdmin, async (req,res) => {
    let db;
    try {
      const {files,date,token} = req.body || {};
      const parsed = await readCounts(files);
      db = await pool.connect();
      await db.query("BEGIN");
      const result = await reconcile(db, parsed, date, token, req.session.user.username);
      await db.query("COMMIT");
      res.json({success:true,...result});
    } catch (error) {
      if (db) await db.query("ROLLBACK");
      if (error.code === "55P03") return res.status(409).json({error:"กำลังปรับสต็อก กรุณาลองใหม่"});
      createSendError("Stocktake failed")(res,error);
    } finally {
      db?.release();
    }
  });
}
