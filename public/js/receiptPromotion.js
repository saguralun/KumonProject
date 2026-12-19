import { RECEIPT_QR_URL, RECEIPT_QR_ROWS } from './receiptPromotionQr.js';

// Shared by the preview and thermal print footer. Advertising is independent
// of the receipt's amounts, payment snapshot and stored student information.
export const receiptPromotion = Object.freeze({
    title: 'MathsSolve',
    headline: 'วันนี้ลองชวนลูกคิดเลขกัน',
    description: 'โจทย์คณิต ป.4–ป.6 และแนวสอบเข้า ม.1',
    invitation: 'สแกนแล้วลองทำด้วยกันสักข้อ',
    url: RECEIPT_QR_URL
});

function qrSvg() {
    const size = RECEIPT_QR_ROWS.length;
    const path = RECEIPT_QR_ROWS.flatMap((row, y) => {
        const runs = [];
        for (let x = 0; x < row.length;) {
            if (row[x] !== '1') { x++; continue; }
            const start = x;
            while (row[x] === '1') x++;
            runs.push(`M${start} ${y}h${x - start}v1H${start}z`);
        }
        return runs;
    }).join('');
    return `<svg class="receipt-promotion-qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"
        role="img" aria-label="QR Code เปิดเว็บไซต์ MathsSolve" shape-rendering="crispEdges">
        <rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

export const receiptPromotionMarkup = `
    <div class="receipt-promotion receipt-center">
        <strong>${receiptPromotion.title}</strong>
        <div><strong>${receiptPromotion.headline}</strong></div>
        <div>${receiptPromotion.description}</div>
        ${qrSvg()}
        <div><b>${receiptPromotion.invitation}</b></div>
    </div>`;
