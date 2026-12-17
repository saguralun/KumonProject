import assert from 'node:assert/strict';
import pool from '../../config/db.js';
import { prepareWorksheetAdjustmentLog, listWorksheetAdjustments } from '../../services/worksheetAdjustmentLog.js';
import { previewWorksheetCancellation, cancelProcessedWorksheetEntry, updateWorksheetEntryDate,
    updateWorksheetEntryNumber, deleteWorksheetEntry, saveWorksheetEntries, getWorksheetMonthSummary, getHistory } from '../../services/worksheetService.js';
import { processPendingDates } from '../../services/stockCutService.js';

// Called only after the parent fixture verifies and rebinds the disposable PG.
// Never invoke the real backup script: all archives below are synthetic results.
export async function checkWorksheetAdjustments(t, { database, student, ws }) {
    const identity = (await database.query('SELECT current_user AS owner,inet_server_port() AS port')).rows[0];
    assert.equal(identity.owner, 'kumondb_isolated_test');
    assert.notEqual(identity.port, 5432);
    const actor = { userId: 9999, name: 'Correction fixture', role: 'instructor' };
    const prepareLog = () => prepareWorksheetAdjustmentLog({ database, backup: async () => ({ filename: 'synthetic.backup', sizeBytes: 1 }) });
    const steps = { prepareLog };
    const stock = async () => (await database.query('SELECT * FROM kumon.stock ORDER BY stock_type_id,master_id')).rows;
    const qty = async master => Number((await database.query("SELECT quantity FROM kumon.stock WHERE stock_type_id=(SELECT stock_type_id FROM kumon.stock_type_master WHERE stock_type_code='WS') AND master_id=$1", [master])).rows[0]?.quantity || 0);
    const raw = async id => (await database.query('SELECT * FROM kumon.worksheet_used WHERE worksheet_used_id=$1', [id])).rows[0];
    const countLog = async id => Number((await database.query('SELECT COUNT(*)::int AS n FROM kumon.worksheet_adjustment_log WHERE worksheet_used_id=$1', [id])).rows[0].n);
    const add = async (owner, { date = '2029-04-05', cpws = true, processed = true, master = ws.worksheet_master_id, number = 1 } = {}) => {
        const result = await database.query(`INSERT INTO kumon.worksheet_used(enrollment_id,worksheet_master_id,actual_worksheet_no,
            worksheet_date,worksheet_month,worksheet_year,cpws,is_stock_processed)
            VALUES($1,$2,$3,$4,EXTRACT(MONTH FROM $4::date)::int,EXTRACT(YEAR FROM $4::date)::int,$5,$6) RETURNING worksheet_used_id`,
        [owner, master, number, date, cpws, processed]);
        return result.rows[0].worksheet_used_id;
    };
    const payload = async (owner, id) => ({ enrollmentId: owner, worksheetUsedId: id,
        expected: (await previewWorksheetCancellation({ enrollmentId: owner, worksheetUsedId: id })).expected,
        reason: 'Synthetic correction', actor });
    const cancel = async (owner, id) => cancelProcessedWorksheetEntry(await payload(owner, id), steps);

    await t.test('Processed WS history is read-only until first correction; failed backup creates nothing', async () => {
        const before = await stock();
        assert.deepEqual(await listWorksheetAdjustments(1), { ready: false, rows: [] });
        await assert.rejects(prepareWorksheetAdjustmentLog({ database, backup: async () => { throw Error('synthetic backup failed'); } }), /synthetic backup failed/);
        await assert.rejects(prepareWorksheetAdjustmentLog({ database, backup: async () => ({ filename: 'empty.backup', sizeBytes: 0 }) }), /ยืนยันไฟล์สำรองไม่ได้/);
        assert.equal((await database.query("SELECT to_regclass('kumon.worksheet_adjustment_log') AS name")).rows[0].name, null);
        assert.deepEqual(await stock(), before);
    });
    await t.test('Two first-use corrections back up and prepare one additive audit table; incompatible tables are preserved', async () => {
        let backups = 0;
        const prepare = () => prepareWorksheetAdjustmentLog({ database, backup: async () => { backups++; return { filename: 'synthetic.backup', sizeBytes: 1 }; } });
        const results = await Promise.all([prepare(), prepare()]);
        assert.equal(backups, 1);
        assert.equal(results.filter(r => r.created).length, 1);
        await database.query('ALTER TABLE kumon.worksheet_adjustment_log RENAME COLUMN reason TO legacy_reason');
        try { await assert.rejects(prepare(), { statusCode: 409 }); assert.equal(backups, 1); }
        finally { await database.query('ALTER TABLE kumon.worksheet_adjustment_log RENAME COLUMN legacy_reason TO reason'); }
    });
    await t.test('Physical and auto date corrections cross the billing boundary without changing any stock or WS identity', async () => {
        const owner = await student('Processed WS date');
        for (const cpws of [true, false]) {
            const id = await add(owner, { cpws, date: '2029-04-20' });
            const before = await raw(id), beforeStock = await stock(), request = await payload(owner, id);
            const result = await updateWorksheetEntryDate({ ...request, worksheetDate: '2029-04-21' }, steps);
            const after = await raw(id);
            assert.equal(result.entry.worksheetDate, '2029-04-21');
            assert.deepEqual({ ...after, worksheet_date: before.worksheet_date, worksheet_month: before.worksheet_month, worksheet_year: before.worksheet_year }, before);
            assert.equal(after.worksheet_month, 4); // Stored calendar month; summaries apply the billing cutoff.
            assert.deepEqual(await stock(), beforeStock);
            const log = (await listWorksheetAdjustments(owner)).rows.find(r => r.worksheet_used_id === id);
            assert.equal(log.operation, 'date'); assert.equal(log.stock_returned, 0);
            assert.equal(log.before_record.worksheet_date, '2029-04-20'); assert.equal(log.after_record.worksheet_date, '2029-04-21');
            assert.deepEqual(log.actor, actor);
            await assert.rejects(updateWorksheetEntryDate({ ...request, worksheetDate: '2029-05-01' }, steps), { statusCode: 409 });
            assert.equal(await countLog(id), 1);
            await assert.rejects(deleteWorksheetEntry({ enrollmentId: owner, worksheetUsedId: id }), { statusCode: 409 });
            await assert.rejects(updateWorksheetEntryNumber({ enrollmentId: owner, worksheetUsedId: id,
                worksheetNo: 11, expectedWorksheetMasterId: ws.worksheet_master_id, expectedActualWorksheetNo: 1 }), { statusCode: 409 });
        }
        assert.equal((await getWorksheetMonthSummary({ enrollmentId: owner, billingMonth: 4, billingYear: 2029 })).totalRecords, 0);
        const summary = await getWorksheetMonthSummary({ enrollmentId: owner, billingMonth: 5, billingYear: 2029 });
        assert.equal(summary.totalRecords, 2); assert.equal(summary.cpwsRecords, 1);
    });
    await t.test('A real cut followed by two concurrent cancellations returns the original packet exactly once', async () => {
        const owner = await student('Concurrent WS return'), date = '2029-05-05';
        const saved = await saveWorksheetEntries({ enrollmentId: owner, receiveDate: date, patternCode: 'daily10', mainWorksheetNos: [1] });
        const id = saved.records[0].worksheetUsedId, master = saved.records[0].worksheetMasterId;
        const initial = await qty(master);
        await processPendingDates('ws', [date]); assert.equal(await qty(master), initial - 1);
        const request = await payload(owner, id), before = await raw(id);
        const results = await Promise.all([cancelProcessedWorksheetEntry(request, steps), cancelProcessedWorksheetEntry(request, steps)]);
        assert.deepEqual(results.map(r => r.stockReturned).sort(), [0, 1]);
        assert.equal(results.filter(r => r.alreadyCancelled).length, 1);
        assert.equal(await qty(master), initial); assert.equal(await raw(id), undefined); assert.equal(await countLog(id), 1);
        const retry = await cancelProcessedWorksheetEntry(request, steps);
        assert.equal(retry.alreadyCancelled, true); assert.equal(retry.stockReturned, 0); assert.equal(await qty(master), initial);
        const log = (await listWorksheetAdjustments(owner)).rows[0];
        assert.equal(log.before_record.worksheet_master_id, before.worksheet_master_id);
        assert.equal(log.before_record.cpws, true); assert.equal(log.stock_returned, 1);
        assert.equal((await getHistory(owner, 30)).length, 0);
        assert.equal((await getWorksheetMonthSummary({ enrollmentId: owner, billingMonth: 5, billingYear: 2029 })).cpwsRecords, 0);
        await assert.rejects(processPendingDates('ws', [date]), { statusCode: 404 }); assert.equal(await qty(master), initial);
    });
    await t.test('Auto and Kumon Connect cancellations never insert or increment a stock row', async () => {
        const owner = await student('KC auto correction');
        await database.query('UPDATE kumon.enrollment SET is_kumon_connect=TRUE WHERE enrollment_id=$1', [owner]);
        const master = (await database.query('SELECT MAX(worksheet_master_id) AS id FROM kumon.worksheet_master')).rows[0].id;
        await database.query("DELETE FROM kumon.stock WHERE stock_type_id=(SELECT stock_type_id FROM kumon.stock_type_master WHERE stock_type_code='WS') AND master_id=$1", [master]);
        for (let n = 0; n < 2; n++) {
            const id = await add(owner, { cpws: false, master });
            const before = await stock(); assert.equal((await cancel(owner, id)).stockReturned, 0); assert.deepEqual(await stock(), before);
        }
    });
    await t.test('Split packets block physical return until their false continuations are reviewed; later copies and Zun stay separate', async () => {
        const owner = await student('Split packet return');
        const physical = await add(owner), a = await add(owner, { cpws: false, number: 4, date: '2028-12-01' }),
            b = await add(owner, { cpws: false, number: 7, date: '2030-05-01' });
        const nextPhysical = await add(owner), nextAuto = await add(owner, { cpws: false, number: 6 });
        const zunMaster = (await database.query('SELECT wm.worksheet_master_id AS id FROM kumon.worksheet_master wm JOIN kumon.level_master lm USING(level_master_id) WHERE lm.level_type=2 ORDER BY wm.worksheet_master_id LIMIT 1')).rows[0].id;
        const zun = await add(owner, { master: zunMaster });
        const preview = await previewWorksheetCancellation({ enrollmentId: owner, worksheetUsedId: physical });
        assert.equal(preview.canCancel, false);
        assert.deepEqual(preview.continuations.map(r => r.worksheetUsedId), [a, b]);
        const request = { enrollmentId: owner, worksheetUsedId: physical, expected: preview.expected, reason: 'split fixture', actor };
        const beforeStock = await stock();
        await assert.rejects(cancelProcessedWorksheetEntry(request, steps), { statusCode: 409 });
        assert.deepEqual(await stock(), beforeStock); assert.equal(await countLog(physical), 0);
        assert.equal((await cancel(owner, a)).stockReturned, 0); assert.equal((await cancel(owner, b)).stockReturned, 0);
        const beforeMain = await qty(ws.worksheet_master_id), beforeZun = await qty(zunMaster);
        assert.equal((await cancelProcessedWorksheetEntry(request, steps)).stockReturned, 1);
        assert.equal(await qty(ws.worksheet_master_id), beforeMain + 1); assert.equal(await qty(zunMaster), beforeZun);
        assert.ok(await raw(nextPhysical)); assert.ok(await raw(nextAuto)); assert.ok(await raw(zun));
        assert.equal((await cancel(owner, zun)).stockReturned, 1); assert.equal(await qty(zunMaster), beforeZun + 1);
    });
    await t.test('Pending split continuations also block physical return, and the old pending delete returns no stock', async () => {
        const owner = await student('Pending split row'), physical = await add(owner), continuation = await add(owner, { cpws: false, processed: false });
        const before = await stock();
        assert.equal((await previewWorksheetCancellation({ enrollmentId: owner, worksheetUsedId: physical })).canCancel, false);
        await deleteWorksheetEntry({ enrollmentId: owner, worksheetUsedId: continuation });
        assert.deepEqual(await stock(), before);
        assert.equal((await cancel(owner, physical)).stockReturned, 1);
    });
    await t.test('Wrong enrollment, stale snapshots, invalid reasons and pending records cannot return stock', async () => {
        const owner = await student('Invalid WS cancellation'), other = await student('Other correction owner'), id = await add(owner);
        const request = await payload(owner, id), before = await stock();
        await assert.rejects(cancelProcessedWorksheetEntry({ ...request, enrollmentId: other }, steps), { statusCode: 404 });
        for (const key of ['worksheetMasterId', 'actualWorksheetNo', 'worksheetDate', 'cpws', 'createdAt']) {
            await assert.rejects(cancelProcessedWorksheetEntry({ ...request, expected: { ...request.expected, [key]: 'stale' } }, steps), { statusCode: 409 });
        }
        for (const reason of ['', ' '.repeat(10), 'x'.repeat(501)]) await assert.rejects(cancelProcessedWorksheetEntry({ ...request, reason }, steps), { statusCode: 400 });
        const pending = await add(owner, { processed: false });
        await assert.rejects(previewWorksheetCancellation({ enrollmentId: owner, worksheetUsedId: pending }), { statusCode: 409 });
        await assert.rejects(updateWorksheetEntryDate({ enrollmentId: owner, worksheetUsedId: id, worksheetDate: '2029-04-07' }, steps), { statusCode: 409 });
        assert.deepEqual(await stock(), before); assert.ok(await raw(id)); assert.equal(await countLog(id), 0);
    });
    for (const operation of ['cancel', 'date']) for (const failure of ['audit', 'summary']) {
        await t.test(`${operation} rolls back stock, audit and source WS together after a ${failure} failure`, async sub => {
            const owner = await student(`WS rollback ${operation} ${failure}`), id = await add(owner), request = await payload(owner, id);
            const before = await raw(id), beforeStock = await stock();
            sub.mock.method(pool, 'connect', async () => {
                const client = await database.connect();
                return { release: () => client.release(), query: (sql, values) => {
                    if (failure === 'audit' ? /INSERT INTO kumon\.worksheet_adjustment_log/.test(sql) : /e\.enrollment_id/.test(sql) && /JOIN/.test(sql) && /WHERE e\.enrollment_id/.test(sql)) throw Error('synthetic correction failure');
                    return client.query(sql, values);
                } };
            });
            try {
                await assert.rejects(operation === 'cancel' ? cancelProcessedWorksheetEntry(request, steps)
                    : updateWorksheetEntryDate({ ...request, worksheetDate: '2029-05-02' }, steps), /synthetic correction failure/);
                assert.deepEqual(await raw(id), before); assert.deepEqual(await stock(), beforeStock); assert.equal(await countLog(id), 0);
            } finally { sub.mock.restoreAll(); }
        });
    }
    await t.test('Date changes serialize with cancellation: one fresh snapshot wins without a second stock action', async () => {
        const owner = await student('WS date cancellation race'), id = await add(owner), request = await payload(owner, id), initial = await qty(ws.worksheet_master_id);
        const results = await Promise.allSettled([updateWorksheetEntryDate({ ...request, worksheetDate: '2029-05-02' }, steps), cancelProcessedWorksheetEntry(request, steps)]);
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        const survivor = await raw(id);
        assert.equal(await qty(ws.worksheet_master_id), survivor ? initial : initial + 1);
        assert.equal(await countLog(id), 1);
    });
    await t.test('A previously cancelled WS restored from an older backup can be corrected once again', async () => {
        const owner = await student('Restored original WS'), id = await add(owner), before = await raw(id), initial = await qty(ws.worksheet_master_id);
        await cancel(owner, id);
        // Simulate a restore of the original record and stock while preserving newer audit history.
        await database.query(`INSERT INTO kumon.worksheet_used(worksheet_used_id,enrollment_id,worksheet_master_id,actual_worksheet_no,
            worksheet_date,worksheet_month,worksheet_year,cpws,is_stock_processed,created_at) OVERRIDING SYSTEM VALUE
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id,owner,before.worksheet_master_id,before.actual_worksheet_no,before.worksheet_date,before.worksheet_month,before.worksheet_year,before.cpws,before.is_stock_processed,before.created_at]);
        await database.query("UPDATE kumon.stock SET quantity=$2 WHERE stock_type_id=(SELECT stock_type_id FROM kumon.stock_type_master WHERE stock_type_code='WS') AND master_id=$1", [ws.worksheet_master_id,initial]);
        assert.equal((await cancel(owner, id)).stockReturned, 1); assert.equal(await qty(ws.worksheet_master_id), initial + 1); assert.equal(await countLog(id), 2);
    });
    for (const first of ['cut', 'date']) await t.test(`A pending date edit and a stock cut serialize when ${first} locks first`, async sub => {
        const owner = await student(`Pending cut date ${first}`), date = first === 'cut' ? '2029-06-05' : '2029-07-05',
            newDate = first === 'cut' ? '2029-06-22' : '2029-07-22';
        const id = await add(owner, { date, processed: false }), row = (await getHistory(owner, 30))[0], initial = await qty(ws.worksheet_master_id);
        const expected = { worksheetMasterId: row.worksheetMasterId, actualWorksheetNo: row.actualWorksheetNo, worksheetDate: row.worksheetDate,
            cpws: row.cpws, isStockProcessed: row.isStockProcessed, createdAt: new Date(row.createdAt).toISOString() };
        let release, locked, intercepted = false;
        const hold = new Promise(resolve => { release = resolve; }), signal = new Promise(resolve => { locked = resolve; });
        sub.mock.method(pool, 'connect', async () => {
            const client = await database.connect();
            return { release: () => client.release(), query: async (sql, values) => {
                const result = await client.query(sql, values);
                const isCut = /is_stock_processed = FALSE/.test(sql), isDate = /original_snapshot/.test(sql);
                if (!intercepted && /FOR UPDATE/.test(sql) && (first === 'cut' ? isCut : isDate)) {
                    intercepted = true; locked(); await hold;
                }
                return result;
            } };
        });
        const edit = () => updateWorksheetEntryDate({ enrollmentId: owner, worksheetUsedId: id, worksheetDate: newDate, expected }, steps);
        const cut = () => processPendingDates('ws', [date]);
        let leading, following;
        try {
            leading = (first === 'cut' ? cut : edit)(); await signal;
            following = (first === 'cut' ? edit : cut)();
            release();
            const results = await Promise.allSettled([leading, following]);
            assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].status, 'rejected');
            assert.equal(results[1].reason.statusCode, first === 'cut' ? 409 : 404);
            assert.equal((await raw(id)).is_stock_processed, first === 'cut');
            assert.equal(await qty(ws.worksheet_master_id), initial - (first === 'cut' ? 1 : 0));
            assert.equal(await countLog(id), 0);
            if (first === 'date') { await processPendingDates('ws', [newDate]); assert.equal(await qty(ws.worksheet_master_id), initial - 1); }
        } finally { release(); await Promise.allSettled([leading, following].filter(Boolean)); sub.mock.restoreAll(); }
    });
}
