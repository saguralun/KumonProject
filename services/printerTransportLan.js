// Sends raw bytes straight to a network-connected receipt printer over a
// plain TCP socket on port 9100 (the near-universal "raw"/JetDirect-style
// printing port thermal/POS printers listen on — including this Xprinter,
// once it's on Ethernet with a fixed IP). No Windows printer queue, no
// driver, no Chrome — just bytes over a socket, which is why this path is
// worth switching to once a LAN cable is available: it sidesteps every
// class of problem the USB/Windows-spooler path ran into.
import net from "net";
import { httpError } from "./httpError.js";

const CONNECT_TIMEOUT_MS = 5000;

export function createLanSender({ createSocket = () => new net.Socket(), timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
    return function send(buffer, host, port) {
        return new Promise((resolve, reject) => {
            const socket = createSocket();
            let settled = false, writeComplete = false;

            const finish = (error) => {
                if (settled) return;
                settled = true;
                socket.destroy();
                if (error) reject(error);
                else resolve();
            };

            socket.setTimeout(timeoutMs);
            // Drain printer status replies: destroying an unread connection
            // can reset it before the peer consumes the print job.
            socket.on("data", () => {});
            socket.on("timeout", () => {
                // Once end(buffer) has flushed, a peer keeping its read side
                // open only delays cleanup. Bound that wait; never resend.
                finish(writeComplete ? null
                    : httpError(504, `เชื่อมต่อเครื่องพิมพ์ (LAN ${host}:${port}) หมดเวลา`));
            });
            socket.on("error", (error) => {
                finish(httpError(502, `เชื่อมต่อเครื่องพิมพ์ (LAN ${host}:${port}) ไม่สำเร็จ: ${error.message}`));
            });
            socket.on("close", (hadError) => {
                if (settled) return;
                finish(!hadError && writeComplete ? null
                    : httpError(502, `เครื่องพิมพ์ (LAN ${host}:${port}) ปิดการเชื่อมต่อก่อนส่งข้อมูลครบ`));
            });
            socket.connect(port, host, () => {
                // Flush the entire job and a graceful EOF together. The peer
                // still needs EOF after this callback, so do not destroy here.
                socket.end(buffer, () => { writeComplete = true; });
            });
        });
    };
}

export const sendViaLan = createLanSender();
