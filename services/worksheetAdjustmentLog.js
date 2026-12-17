import fs from 'node:fs/promises';
import pool from '../config/db.js';
import { httpError } from './httpError.js';

const table = 'kumon.worksheet_adjustment_log';
export async function hasWorksheetAdjustmentLog(client = pool) {
    // Read the catalog with a new statement snapshot after the advisory lock.
    // A regclass lookup can retain a negative name lookup while another
    // connection creates the table, so do not use it for this first-use race.
    return (await client.query(`SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='kumon' AND c.relname='worksheet_adjustment_log' AND c.relkind='r') AS present`)).rows[0]?.present === true;
}
async function validateLog(client) {
    const columns = (await client.query(`SELECT column_name,data_type FROM information_schema.columns
        WHERE table_schema='kumon' AND table_name='worksheet_adjustment_log'`)).rows;
    const expected = { adjustment_id:'bigint',worksheet_used_id:'integer',enrollment_id:'integer',operation:'text',
        before_record:'jsonb',after_record:'jsonb',stock_returned:'integer',reason:'text',actor:'jsonb',created_at:'timestamp with time zone' };
    if (Object.entries(expected).some(([name,type])=>!columns.some(column=>column.column_name===name&&column.data_type===type))) {
        throw httpError(409,'ตารางประวัติแก้ WS มีโครงสร้างไม่ตรง ยังไม่แก้รายการหรือสต็อก กรุณาให้ผู้ดูแลตรวจสอบ');
    }
}

export async function prepareWorksheetAdjustmentLog({ database = pool, backup } = {}) {
    // Check each time so restoring an older archive cannot leave a stale cache.
    if (await hasWorksheetAdjustmentLog(database)) { await validateLog(database); return { created:false }; }
    const client = await database.connect();
    try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('kumondb:worksheet-adjustment-log:v1'))");
        if (await hasWorksheetAdjustmentLog(client)) {
            await validateLog(client); await client.query('COMMIT'); return { created:false };
        }
        const runBackup = backup || (await import('./backupService.js')).runBackupNow;
        const archive = await runBackup();
        if (!archive?.filename || !(archive.sizeBytes > 0)) throw httpError(500,'ยังไม่เตรียมประวัติแก้ WS เพราะยืนยันไฟล์สำรองไม่ได้');
        await client.query(await fs.readFile(new URL('../database/005_worksheet_adjustment_log.sql', import.meta.url),'utf8'));
        await validateLog(client);
        await client.query('COMMIT');
        return { created:true,backupFilename:archive.filename };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
}

export async function appendWorksheetAdjustment(client, { row, after = null, operation, stockReturned = 0, reason, actor }) {
    await client.query(`INSERT INTO ${table}
        (worksheet_used_id,enrollment_id,operation,before_record,after_record,stock_returned,reason,actor)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8::jsonb)`,
    [row.worksheet_used_id,row.enrollment_id,operation,JSON.stringify({...row.original_snapshot,
        level_code:row.level_code || null,packet_worksheet_no:row.packet_worksheet_no ?? null}),
        after ? JSON.stringify(after) : null,stockReturned,reason,JSON.stringify(actor || {})]);
}

export async function listWorksheetAdjustments(enrollmentId) {
    const id = Number(enrollmentId);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw httpError(400,'Enrollment ID ไม่ถูกต้อง');
    if (!await hasWorksheetAdjustmentLog()) return { ready:false,rows:[] };
    const result = await pool.query(`SELECT adjustment_id,worksheet_used_id,operation,before_record,after_record,stock_returned,reason,actor,created_at
        FROM ${table} WHERE enrollment_id=$1 ORDER BY adjustment_id DESC LIMIT 100`,[id]);
    return { ready:true,rows:result.rows };
}
