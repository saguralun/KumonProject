import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlFixture } from './support/controlFixture.js';

const ui = { skip: process.env.TEST_BROWSER_UI !== '1', timeout: 35000 };
const summary = { billingMonth: 11, billingYear: 2026, usedDays: 1, cpwsRecords: 1 };
const entry = (owner = 1, cpws = true) => ({ worksheetUsedId: owner * 10 + (cpws ? 0 : 1), enrollmentId: owner,
    worksheetMasterId: 101, actualWorksheetNo: cpws ? 101 : 106, worksheetDate: '2026-10-20',
    levelMasterId: 100, levelCode: 'C', worksheetType: 'WS', packetWorksheetNo: 101,
    worksheetLabel: cpws ? 'C101' : 'C106', cpws, isStockProcessed: true, createdAt: '2026-10-20T08:00:00.000Z' });
const snapshot = row => ({ worksheetMasterId: row.worksheetMasterId, actualWorksheetNo: row.actualWorksheetNo,
    worksheetDate: row.worksheetDate, cpws: row.cpws, isStockProcessed: row.isStockProcessed, createdAt: row.createdAt });
function context(owner, rows) {
    return { enrollment: { enrollmentId: owner, subjectCode: 'ME', studentName: `Correction ${owner}`, currentLevelMasterId: 100, currentLevelCode: 'C' },
        studentEnrollments: [], defaults: { receiveDate: '2026-11-20', patternCode: 'daily10', mainWorksheetNo: 101 },
        patterns: [{ code: 'daily10', shortLabel: '10/day', manualCount: 1, suffixes: [1], dayOffsets: [0] }],
        worksheetOptions: { main: [{ worksheetNo: 101 }], zun: [] }, history: rows, worksheetMonthSummary: summary };
}
const load = async (page, owner = 1) => {
    await page.evaluate(async owner => (await import('/js/worksheet/worksheet.js')).loadEnrollmentContext(owner), owner);
    await page.waitForFunction(() => document.activeElement?.matches('[data-ws-input][data-kind=main]'));
};
async function fixture(embedded, { custom, blocked = false } = {}) {
    const rows = new Map([[1, [entry(1), entry(1, false)]], [2, [entry(2)]]]);
    const f = await controlFixture('worksheet', async (req, res) => {
        if (await custom?.(req, res, rows)) return true;
        const match = req.path.match(/enrollments\/(\d+)\/(context|history)$/);
        if (match) {
            const owner = Number(match[1]);
            res.json(match[2] === 'context' ? context(owner, rows.get(owner)) : { success: true, history: rows.get(owner), worksheetMonthSummary: summary }); return true;
        }
        if (req.path.endsWith('/worksheet-summary')) { res.json({ success: true, worksheetMonthSummary: summary }); return true; }
        const preview = req.path.match(/entries\/(\d+)\/cancel-preview$/);
        if (preview) {
            const row = rows.get(Number(req.query.enrollmentId)).find(r => r.worksheetUsedId === Number(preview[1]));
            res.json({ entry: row, expected: snapshot(row), stockReturned: row.cpws ? 1 : 0,
                canCancel: !blocked, continuations: blocked ? [{ worksheetUsedId: 11, worksheetDate: '2026-10-21' }] : [], blockedReason: 'ยังมีรายการย่อย CPWS=false' }); return true;
        }
        const cancel = req.path.match(/entries\/(\d+)\/cancel$/);
        if (cancel) {
            const owner = req.body.enrollmentId, id = Number(cancel[1]), row = rows.get(owner).find(r => r.worksheetUsedId === id);
            assert.deepEqual(req.body.expected, snapshot(row));
            rows.set(owner, rows.get(owner).filter(r => r.worksheetUsedId !== id));
            res.json({ success: true, stockReturned: row.cpws ? 1 : 0, worksheetUsedId: id }); return true;
        }
        return false;
    }, { embedded });
    return { ...f, rows };
}

for (const embedded of [false, true]) {
    const surface = embedded ? 'desktop' : 'browser';
    test(`Processed WS cancellation distinguishes physical/auto, validates reason and focuses confirm (${surface})`, ui, async () => {
        const f = await fixture(embedded);
        try {
            const { page } = f; await load(page);
            assert.equal(await page.locator('[data-delete-history-id]').count(), 0);
            assert.equal(await page.locator('[data-edit-history-number-id]').count(), 0);
            await page.locator('[data-cancel-history-id="10"]').click();
            await page.locator('#wsCancelDialog[open]').waitFor();
            assert.equal(await page.evaluate(() => document.activeElement.id), 'wsCancelAccept');
            assert.match(await page.locator('#wsCancelEffect').innerText(), /1 ชุดทันที/);
            await page.locator('#wsCancelReason').fill(''); await page.locator('#wsCancelAccept').click();
            assert.equal(f.writes().length, 0); assert.equal(await page.locator('#wsCancelDialog').evaluate(el => el.open), true);
            await page.keyboard.press('Escape');
            await page.waitForFunction(async () => !(await import('/js/worksheet/worksheetState.js')).state.pendingHistoryEdits.has(1));
            for (const id of [11, 10]) {
                await page.locator(`[data-cancel-history-id="${id}"]`).click(); await page.locator('#wsCancelDialog[open]').waitFor();
                if (id === 11) assert.match(await page.locator('#wsCancelEffect').innerText(), /ไม่ได้ตัดสต็อกแยก/);
                await page.locator('#wsCancelReason').fill('กรอกผิด fixture'); await page.locator('#wsCancelAccept').click();
                await page.waitForFunction(id => !document.querySelector(`[data-cancel-history-id="${id}"]`), id);
                await page.waitForFunction(async () => !(await import('/js/worksheet/worksheetState.js')).state.pendingHistoryEdits.has(1));
            }
            assert.equal(f.writes().length, 2); assert.deepEqual(f.rows.get(1), []); assert.deepEqual(f.errors, []);
        } finally { await f.close(); }
    });
    test(`Split packet guard lists false continuations and prevents confirmation (${surface})`, ui, async () => {
        const f = await fixture(embedded, { blocked: true });
        try {
            const { page } = f; await load(page);
            await page.locator('[data-cancel-history-id="10"]').click(); await page.locator('#wsCancelDialog[open]').waitFor();
            assert.equal(await page.locator('#wsCancelAccept').isDisabled(), true);
            assert.match(await page.locator('#wsCancelEffect').innerText(), /CPWS=false.*WS #11/s);
            await page.locator('#wsCancelClose').click();
            await page.waitForFunction(async () => !(await import('/js/worksheet/worksheetState.js')).state.pendingHistoryEdits.has(1));
            assert.equal(await page.locator('[data-cancel-history-id="10"]').isEnabled(), true);
            assert.equal(f.writes().length, 0); assert.deepEqual(f.errors, []);
        } finally { await f.close(); }
    });
    test(`Processed date edit retains snapshot across an error, supports Escape/Tab and saves independently of stock (${surface})`, ui, async () => {
        let fail = true;
        const f = await fixture(embedded, { custom: async (req, res, rows) => {
            if (req.path !== '/worksheet/entries/10/date') return false;
            assert.deepEqual(req.body, { enrollmentId: 1, worksheetDate: '2026-11-21', expected: snapshot(entry(1)) });
            if (fail) res.status(409).json({ success: false, error: 'Synthetic stale processed date' });
            else { const row = { ...rows.get(1)[0], worksheetDate: req.body.worksheetDate }; rows.get(1)[0] = row; res.json({ success: true, entry: row }); }
            return true;
        } });
        try {
            const { page } = f; await load(page);
            const input = page.locator('[data-edit-history-date-id="10"]');
            await input.fill('2026-11-21'); await input.press('Escape'); assert.equal(await input.inputValue(), '2026-10-20');
            await input.fill('2026-11-21'); await input.press('Tab'); assert.equal(await input.inputValue(), '2026-11-21');
            await page.locator('[data-save-history-date-id="10"]').click();
            await page.waitForFunction(() => document.getElementById('statusLine').textContent === 'Synthetic stale processed date');
            assert.equal(await input.inputValue(), '2026-11-21'); assert.equal(await input.isEnabled(), true);
            fail = false; await input.press('Enter');
            await page.waitForFunction(() => document.getElementById('statusLine').textContent === 'แก้วันที่แล้ว');
            assert.equal(await input.inputValue(), '2026-11-21'); assert.equal(f.rows.get(1)[0].isStockProcessed, true);
            assert.equal(f.rows.get(1)[0].cpws, true); assert.equal(f.writes().length, 2); assert.deepEqual(f.errors, []);
        } finally { await f.close(); }
    });
    test(`Cancellation failure can retry; in-flight controls prevent duplicate writes (${surface})`, ui, async () => {
        let fail = true, release, started;
        const signal = new Promise(resolve => { started = resolve; });
        const f = await fixture(embedded, { custom: async (req, res, rows) => {
            if (req.path !== '/worksheet/entries/10/cancel') return false;
            if (fail) res.status(503).json({ success: false, error: 'Synthetic cancellation failure' });
            else { started(); await new Promise(resolve => { release = resolve; }); rows.set(1, rows.get(1).filter(r => r.worksheetUsedId !== 10)); res.json({ success: true, alreadyCancelled: true, stockReturned: 0 }); }
            return true;
        } });
        try {
            const { page } = f; await load(page);
            const openConfirm = async () => { await page.locator('[data-cancel-history-id="10"]').click(); await page.locator('#wsCancelAccept').click(); };
            await openConfirm(); await page.waitForFunction(() => document.getElementById('statusLine').textContent === 'Synthetic cancellation failure');
            assert.equal(await page.locator('[data-cancel-history-id="10"]').isEnabled(), true);
            fail = false; await openConfirm();
            await page.waitForFunction(async () => (await import('/js/worksheet/worksheetState.js')).state.pendingHistoryEdits.has(1));
            assert.equal(await page.locator('[data-edit-history-date-id="10"]').isDisabled(), true);
            assert.equal(await page.locator('#saveButton').isDisabled(), true);
            await page.locator('[data-cancel-history-id="10"]').evaluate(el => el.dispatchEvent(new MouseEvent('click', { bubbles: true })));
            await signal;
            assert.equal(f.writes().length, 2); assert.equal(typeof release, 'function'); release();
            await page.waitForFunction(() => document.getElementById('statusLine').textContent.includes('ไม่คืนสต็อกซ้ำ'));
            assert.equal(await page.locator('[data-cancel-history-id="10"]').count(), 0); assert.deepEqual(f.errors, []);
        } finally { release?.(); await f.close(); }
    });
}

for (const reject of [false, true]) test(`A late cancellation ${reject ? 'failure' : 'success'} cannot affect a different student's history`, ui, async () => {
    let release, started;
    const signal = new Promise(resolve => { started = resolve; });
    const f = await fixture(false, { custom: async (req, res) => {
        if (req.path !== '/worksheet/entries/10/cancel') return false;
        started(); await new Promise(resolve => { release = resolve; });
        if (reject) res.status(409).json({ success: false, error: 'Old cancellation failure' });
        else res.json({ success: true, stockReturned: 1, worksheetProgress: { owner: 'OLD' } });
        return true;
    } });
    try {
        const { page } = f; await load(page);
        await page.locator('[data-cancel-history-id="10"]').click(); await page.locator('#wsCancelAccept').click(); await signal;
        await load(page, 2); const status = await page.locator('#statusLine').innerText();
        release(); await page.waitForFunction(async () => !(await import('/js/worksheet/worksheetState.js')).state.pendingHistoryEdits.has(1));
        assert.equal(await page.locator('[data-cancel-history-id="20"]').count(), 1);
        assert.equal(await page.locator('#studentSearch').inputValue(), '#2 Correction 2');
        assert.equal(await page.locator('#statusLine').innerText(), status);
        assert.equal(f.requests.some(r => r.path === '/worksheet/enrollments/2/history'), false); assert.deepEqual(f.errors, []);
    } finally { release?.(); await f.close(); }
});

test('Adjustment history escapes user data and cancellation dialogs stay reachable on PC and tablet', ui, async () => {
    const f = await fixture(false, { custom: async (req, res) => {
        if (!req.path.endsWith('/adjustments')) return false;
        res.json({ ready: true, rows: Array.from({length:100}, (_, i) => { const n=i%2; return { worksheet_used_id: 10 + i, operation: n ? 'cancel' : 'date',
            before_record: { level_code: 'C', actual_worksheet_no: 101, worksheet_date: '2026-10-20' },
            after_record: n ? null : { worksheet_date: '2026-11-21' }, stock_returned: n,
            actor: { name: '<img src=x onerror=alert(1)>' }, reason: '<script>bad()</script>', created_at: '2026-12-17T01:00:00Z' }; }) }); return true;
    } });
    try {
        const { page } = f; await load(page);
        for (const [width, height] of [[1440, 900], [1366, 768], [1092, 614], [1024, 768]]) {
            await page.setViewportSize({ width, height });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth<=innerWidth), `No page overflow at ${width}`);
            await page.locator('#wsAdjustmentsOpen').click();
            await page.locator('#wsAdjustmentsBody table').waitFor();
            assert.equal(await page.locator('#wsAdjustmentsBody img,#wsAdjustmentsBody script').count(), 0);
            assert.match(await page.locator('#wsAdjustmentsBody').innerText(), /0 ชุด.*1 ชุด/s);
            await page.locator('#wsAdjustmentsBody').evaluate(el => { el.scrollTop=el.scrollHeight; });
            for (const selector of ['#wsAdjustmentsDialog', '#wsAdjustmentsClose']) {
                const box = await page.locator(selector).boundingBox(); assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1, `${selector} ${width}x${height}`);
            }
            await page.locator('#wsAdjustmentsClose').click();
            await page.locator('[data-cancel-history-id="10"]').click(); await page.locator('#wsCancelDialog[open]').waitFor();
            const box = await page.locator('#wsCancelAccept').boundingBox(); assert.ok(box.y >= 0 && box.y + box.height <= height);
            await page.keyboard.press('Escape');
            await page.waitForFunction(async () => !(await import('/js/worksheet/worksheetState.js')).state.pendingHistoryEdits.has(1));
        }
        assert.equal(f.writes().length, 0); assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
});
