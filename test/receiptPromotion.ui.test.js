import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlFixture } from './support/controlFixture.js';
import { receiptSnapshot } from '../public/js/receiptSnapshot.js';

for (const embedded of [false, true]) test(`MathsSolve QR is visible offline on draft and paid receipts without changing print/payment data (${embedded ? 'desktop' : 'browser'})`, {
    skip: process.env.TEST_BROWSER_UI !== '1', timeout: 35000
}, async () => {
    const prints = [], payments = [];
    const detail = { enrollmentId: 101, subjectCode: 'ME', currentLevelCode: 'A', tuitionFee: 1700, netAmount: 1700,
        discountAmount: 0, isSelected: true, isPaid: false };
    const baseReceipt = { studentId: 99, studentName: 'Synthetic Receipt', receiptBook: 1, receiptNo: 42,
        billingDate: '2026-12-11', billingMonth: 12, billingYear: 2026, paymentMethodId: 1, paymentMethodName: 'Cash',
        center: { centerName: 'Synthetic center' }, totalAmount: 1700, discountAmount: 0, netAmount: 1700,
        details: [detail], receiptDetails: [detail] };
    const f = await controlFixture('payment', async (req, res) => {
        if (req.path === '/payment/printer-status') res.json({ supported: true, connected: true, printerName: 'Synthetic sink' });
        else if (req.path === '/payment/status') res.json({ summary: {}, rows: [false, true].map((isPaid, i) => ({
            studentId: 99 + i, sourceEnrollmentId: 101, studentName: 'Synthetic Receipt', subjects: 'ME',
            isPaid, billingId: isPaid ? 808 : null, expectedNetAmount: 1700
        })) });
        else if (req.path === '/payment/receipt/preview') res.json({ paymentMethods: [{ paymentMethodId: 1, paymentMethodName: 'Cash' }],
            receipt: { ...baseReceipt, billingId: req.body.existingBillingId || null } });
        else if (req.path === '/payment/print-receipt') { prints.push(req.body); res.json({ success: true }); }
        else if (req.path === '/payment/receipt/payment') { payments.push(req.body); res.status(409).json({ error: 'No payment permitted in this fixture' }); }
        else return false;
        return true;
    }, { embedded });
    try {
        const { page } = f, outside = [];
        page.on('request', request => { if (!request.url().startsWith(f.origin)) outside.push(request.url()); });
        for (const [index, billingId] of [[0, null], [1, 808]]) {
            await page.locator(`[data-receipt-row-index="${index}"]`).click();
            await page.locator('#receiptPrint:enabled').waitFor();
            const footer = page.locator('#receiptPaper .receipt-promotion');
            assert.equal(await footer.count(), 1);
            assert.match(await footer.innerText(), /MathsSolve/);
            assert.match(await footer.innerText(), /วันนี้ลองชวนลูกคิดเลขกัน\s+โจทย์คณิต ป\.4–ป\.6 และแนวสอบเข้า ม\.1\s+สแกนแล้วลองทำด้วยกันสักข้อ/);
            const qr = footer.locator('svg');
            assert.equal(await qr.isVisible(), true);
            const bounds = await qr.boundingBox();
            assert.ok(bounds.width > 115 && bounds.width < 125);
            assert.equal(bounds.width, bounds.height);
            assert.match(await page.locator('#receiptPaper .receipt-total').innerText(), /1,700/);
            await page.emulateMedia({ media: 'print' });
            assert.equal(await qr.isVisible(), true);
            assert.equal(await footer.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
            await page.emulateMedia({ media: 'screen' });
            if (!billingId) {
                await footer.screenshot({ path: `logs/receipt-footer-01-${embedded ? 'desktop' : 'browser'}.png` });
                await qr.screenshot({ path: `logs/receipt-promotion-qr-${embedded ? 'desktop' : 'browser'}.png` });
                await page.locator('#receiptPaper').screenshot({ path: `logs/receipt-promotion-preview-${embedded ? 'desktop' : 'browser'}.png` });
            }
            const sent = page.waitForResponse(response => response.url().includes('/print-receipt'));
            await page.locator('#receiptPrint').click(); await sent;
            assert.equal(prints.at(-1).billingId, billingId);
            assert.equal(receiptSnapshot(prints.at(-1)), receiptSnapshot({ ...baseReceipt, billingId }));
            await page.locator('#receiptClose').click();
            if (!billingId) await page.locator('#receiptConfirmAccept').click();
        }
        assert.equal(prints.length, 2); assert.equal(payments.length, 0);
        assert.deepEqual(outside, []); assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
});
