import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlFixture } from './support/controlFixture.js';

async function fixture(embedded) {
    const details = ['ME', 'EFL', 'TRP'].map((subjectCode, index) => ({
        enrollmentId: 100 + index, subjectCode, subjectName: subjectCode, currentLevelCode: '6A',
        currentZunLevelCode: index === 0 ? 'ZI' : null, isSelected: true, isPaid: false,
        tuitionFee: 1700, additionalFee: 250, registrationFee: 535, discountAmount: 100, netAmount: 2385,
        statusGroup2Name: 'Synthetic special status'
    }));
    const f = await controlFixture('payment', async (req, res) => {
        if (req.path === '/payment/status') res.json({ summary: {}, rows: [{ studentId: 1, studentName: 'Synthetic Long Receipt',
            sourceEnrollmentId: 100, subjects: 'ME, EFL, TRP', isPaid: false, expectedNetAmount: 7155 }] });
        else if (req.path === '/payment/printer-status') res.json({ connected: true, supported: true, printerName: 'Synthetic sink' });
        else if (req.path === '/payment/receipt/preview') res.json({ paymentMethods: [{ paymentMethodId: 1, paymentMethodName: 'Cash' }],
            receipt: { billingId: null, studentId: 1, studentName: 'Synthetic Long Receipt (Fixture)',
                center: { centerName: 'Synthetic center' }, receiptBook: 126, receiptNo: 250,
                billingDate: '2026-12-14', billingMonth: 12, billingYear: 2026, paymentMethodId: 1, paymentMethodName: 'Cash',
                details, receiptDetails: details, totalAmount: 7455, discountAmount: 300, netAmount: 7155 } });
        else if (req.path === '/payment/print-receipt') res.status(503).json({ error: Array(12).fill('Synthetic printer unavailable. Please retry.').join('\n') });
        else return false;
        return true;
    }, { embedded });
    await f.page.locator('[data-receipt-row-index]').click();
    await f.page.locator('#receiptPrint:enabled').waitFor();
    return f;
}

async function assertChromeVisible(page, label) {
    const state = await page.evaluate(() => {
        const rect = selector => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
        };
        const visible = selector => {
            const element = document.querySelector(selector), r = element.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return Boolean(hit && (hit === element || element.contains(hit)));
        };
        const dialog = document.querySelector('.receipt-dialog');
        return { width: innerWidth, height: innerHeight, dialog: rect('.receipt-dialog'),
            header: rect('.receipt-dialog-header'), footer: rect('.receipt-actions'),
            closeReachable: visible('#receiptClose'), printReachable: visible('#receiptPrint'), payReachable: visible('#receiptReceivePayment'),
            dialogOverflow: dialog.scrollHeight - dialog.clientHeight,
            horizontalOverflow: document.documentElement.scrollWidth - innerWidth };
    });
    assert.ok(state.dialog.top >= 4 && state.dialog.bottom <= state.height - 4, `${label}: modal fits viewport ${JSON.stringify(state)}`);
    assert.ok(state.header.top >= state.dialog.top && state.footer.bottom <= state.dialog.bottom, `${label}: header/footer remain in the modal`);
    assert.ok(state.closeReachable && state.printReachable && state.payReachable, `${label}: close/print/pay buttons are visibly reachable ${JSON.stringify(state)}`);
    assert.ok(state.dialogOverflow <= 1, `${label}: scrolling belongs inside panels, not a clipped dialog`);
    assert.ok(state.horizontalOverflow <= 1, `${label}: no sideways page overflow`);
}

for (const embedded of [false, true]) test(`Long receipt keeps header/actions visible and both scroll panels usable across PC/tablet sizes (${embedded ? 'desktop' : 'browser'})`, {
    skip: process.env.TEST_BROWSER_UI !== '1', timeout: 45000
}, async () => {
    const f = await fixture(embedded);
    try {
        const { page } = f;
        // 1092x614 models the effective workspace of a 1366x768 PC at 125%.
        for (const [width, height] of [[1366, 768], [1024, 768], [1092, 614], [900, 600], [768, 1024], [640, 800]]) {
            await page.setViewportSize({ width, height });
            await assertChromeVisible(page, `${width}x${height}`);
            const panel = page.locator('.receipt-paper-panel');
            const scroll = await panel.evaluate(element => ({ max: element.scrollHeight - element.clientHeight, overflow: getComputedStyle(element).overflowY }));
            assert.ok(scroll.max > 50, `Long receipt has a scrollable viewport at ${width}x${height}`);
            assert.match(scroll.overflow, /auto|scroll/);
            await panel.evaluate(element => { element.scrollTop = 0; });
            await panel.hover(); await page.mouse.wheel(0, 4000);
            await page.waitForFunction(() => document.querySelector('.receipt-paper-panel').scrollTop > 40);
            await panel.focus();await page.keyboard.press('End');
            await page.waitForFunction(() => {
                const panel=document.querySelector('.receipt-paper-panel');
                return panel.scrollTop>=panel.scrollHeight-panel.clientHeight-1;
            });
            assert.equal(await page.locator('.receipt-promotion').evaluate(element => {
                const r = element.getBoundingClientRect(), p = element.closest('.receipt-paper-panel').getBoundingClientRect();
                return r.top >= p.top && r.bottom <= p.bottom;
            }), true, 'The complete promotion and QR footer can be reached by scrolling');
            await assertChromeVisible(page, `${width}x${height} after scroll`);
            const controls=page.locator('.receipt-control-panel');
            if(await controls.evaluate(element=>element.scrollHeight>element.clientHeight+1)) {
                await controls.hover();await page.mouse.wheel(0,2000);
                await page.waitForFunction(()=>document.querySelector('.receipt-control-panel').scrollTop>0);
                await assertChromeVisible(page, `${width}x${height} after subject scroll`);
            }
            await panel.evaluate(element => { element.scrollTop = 0; });
            if (width === 1366 || width === 1092) await page.screenshot({ path: `logs/receipt-layout-${embedded ? 'desktop' : 'browser'}-${width}.png` });
        }
        await page.setViewportSize({ width: 1092, height: 614 });
        const printed = page.waitForResponse(response => response.url().includes('/print-receipt'));
        await page.locator('#receiptPrint').click(); await printed;
        await page.locator('#receiptMessage:not(.hidden)').waitFor();
        await assertChromeVisible(page, 'Long print failure');
        assert.equal(await page.locator('#receiptEditPrinted').isVisible(), true);
        await page.emulateMedia({ media: 'print' });
        const printLayout = await page.locator('.receipt-paper-panel').evaluate(element => ({
            overflow: getComputedStyle(element).overflowY,
            height: element.clientHeight, content: element.scrollHeight,
            actions: getComputedStyle(document.querySelector('.receipt-actions')).display
        }));
        assert.equal(printLayout.overflow, 'visible');
        assert.ok(printLayout.content <= printLayout.height + 1, 'Print media does not clip the receipt or QR');
        assert.equal(printLayout.actions, 'none');
        assert.deepEqual(f.writes().map(row => row.path), ['/payment/receipt/preview', '/payment/print-receipt']);
        assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
});
