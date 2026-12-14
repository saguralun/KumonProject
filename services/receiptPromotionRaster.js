import { RECEIPT_QR_ROWS } from '../public/js/receiptPromotionQr.js';

// Print the same QR as the preview using the existing GS v 0 image command.
// No printer QR firmware, remote image service or network access is required.
export function buildReceiptPromotionRaster() {
    const width = 576, widthBytes = width / 8, dotsPerModule = 6;
    const height = RECEIPT_QR_ROWS.length * dotsPerModule;
    const left = Math.floor((width - height) / 2);
    const pixels = Buffer.alloc(widthBytes * height);
    RECEIPT_QR_ROWS.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
            if (row[x] !== '1') continue;
            for (let dy = 0; dy < dotsPerModule; dy++) {
                const offset = (y * dotsPerModule + dy) * widthBytes;
                for (let dx = 0; dx < dotsPerModule; dx++) {
                    const dot = left + x * dotsPerModule + dx;
                    pixels[offset + (dot >> 3)] |= 1 << (7 - (dot & 7));
                }
            }
        }
    });
    return Buffer.concat([
        Buffer.from([0x1d, 0x76, 0x30, 0x00, widthBytes & 0xff, widthBytes >> 8, height & 0xff, height >> 8]),
        pixels
    ]);
}
