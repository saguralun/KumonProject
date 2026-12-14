import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReceiptPayload } from '../services/printerRawService.js';
import { buildReceiptPromotionRaster } from '../services/receiptPromotionRaster.js';
import { receiptPromotion, receiptPromotionMarkup } from '../public/js/receiptPromotion.js';
import { RECEIPT_QR_ROWS, RECEIPT_QR_URL } from '../public/js/receiptPromotionQr.js';

const url = 'https://mathsolve-kids.mathssolve-kids.workers.dev/';
const receipt = { receiptBook: 1, receiptNo: 42, studentId: 99, studentName: 'Synthetic Receipt',
    center: { centerName: 'Synthetic center' }, billingDate: '2026-12-11', billingMonth: 12, billingYear: 2026,
    paymentMethodName: 'Cash', totalAmount: 1700, discountAmount: 0, netAmount: 1700,
    receiptDetails: [{ enrollmentId: 101, subjectCode: 'ME', currentLevelCode: 'A', tuitionFee: 1700, netAmount: 1700 }] };

test('Receipt promotion uses the fixed public URL without student data or remote QR images', () => {
    assert.equal(RECEIPT_QR_URL, url);
    assert.equal(receiptPromotion.url, url);
    assert.match(receiptPromotionMarkup, /<svg/);
    assert.match(receiptPromotionMarkup, /MathsSolve/);
    assert.doesNotMatch(receiptPromotionMarkup, /<img|<script|https?:\/\/[^" ]+(?:student|billing)/);
    const size = RECEIPT_QR_ROWS.length;
    assert.ok(size >= 29 && size <= 49);
    for (const [y, row] of RECEIPT_QR_ROWS.entries()) {
        assert.match(row, new RegExp(`^[01]{${size}}$`));
        assert.equal(row.slice(0, 4), '0000');
        assert.equal(row.slice(-4), '0000');
        if (y < 4 || y >= size - 4) assert.equal(row, '0'.repeat(size));
    }
});

test('Thermal QR raster retains every module, its quiet zone and centered integer dot scaling', () => {
    const raster = buildReceiptPromotionRaster(), widthBytes = raster.readUInt16LE(4), height = raster.readUInt16LE(6);
    assert.deepEqual([...raster.subarray(0, 4)], [0x1d, 0x76, 0x30, 0]);
    assert.equal(widthBytes, 72); assert.equal(height, RECEIPT_QR_ROWS.length * 6);
    assert.equal(raster.length, 8 + widthBytes * height);
    const left = (576 - height) / 2;
    for (let y = 0; y < height; y++) for (let x = 0; x < 576; x++) {
        const moduleX = Math.floor((x - left) / 6), moduleY = Math.floor(y / 6);
        const expected = moduleX >= 0 && moduleX < RECEIPT_QR_ROWS.length && RECEIPT_QR_ROWS[moduleY][moduleX] === '1';
        const actual = Boolean(raster[8 + y * widthBytes + (x >> 3)] & (1 << (7 - (x & 7))));
        assert.equal(actual, expected, `QR dot ${x},${y}`);
    }
});

test('Draft and paid receipts append a QR before the single cut without changing receipt data', () => {
    for (const billingId of [null, 808]) {
        const input = { ...structuredClone(receipt), billingId }, before = structuredClone(input);
        const raw = buildReceiptPayload(input), qr = buildReceiptPromotionRaster();
        const qrAt = raw.indexOf(qr);
        assert.ok(qrAt > raw.indexOf(Buffer.from('Thank you\n')));
        assert.equal(raw.indexOf(qr, qrAt + qr.length), -1);
        assert.match(raw.subarray(0, qrAt).toString('ascii'), /Net\s+1,700\.00 THB/);
        assert.equal(raw.includes(Buffer.from('*** PAID - Billing #808 ***')), Boolean(billingId));
        assert.deepEqual([...raw.subarray(-3)], [0x1d, 0x56, 0]);
        assert.deepEqual(input, before);
    }
});
