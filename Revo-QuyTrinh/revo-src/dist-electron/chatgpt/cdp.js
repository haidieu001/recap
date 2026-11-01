"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CDP = void 0;
/**
 * Chrome DevTools Protocol client tối giản qua WebSocket — KHÔNG dùng thư viện ngoài.
 *
 * Chỉ phục vụ nhu cầu hẹp: kết nối tới endpoint debug của Chrome/Edge thật rồi gọi vài lệnh
 * CDP (Storage.getCookies, Browser.close). Tự bắt tay WebSocket + mã hoá/giải mã frame.
 */
const node_http_1 = __importDefault(require("node:http"));
const node_crypto_1 = require("node:crypto");
class CDP {
    constructor(socket) {
        this.nextId = 1;
        this.pending = new Map();
        this.rxBuffer = Buffer.alloc(0);
        this.fragments = [];
        this.closed = false;
        this.socket = socket;
        this.socket.on("data", (chunk) => this.onData(chunk));
        this.socket.on("close", () => this.onClose());
        this.socket.on("error", () => this.onClose());
    }
    static connect(wsUrl, timeoutMs = 10000) {
        return new Promise((resolve, reject) => {
            const u = new URL(wsUrl);
            const key = (0, node_crypto_1.randomBytes)(16).toString("base64");
            const req = node_http_1.default.request({
                hostname: u.hostname,
                port: u.port,
                path: u.pathname + u.search,
                method: "GET",
                headers: {
                    Connection: "Upgrade",
                    Upgrade: "websocket",
                    "Sec-WebSocket-Version": "13",
                    "Sec-WebSocket-Key": key,
                    Host: u.host,
                },
            });
            const t = setTimeout(() => {
                req.destroy();
                reject(new Error("CDP connect timeout"));
            }, timeoutMs);
            req.on("upgrade", (_res, socket) => {
                clearTimeout(t);
                resolve(new CDP(socket));
            });
            req.on("error", (e) => {
                clearTimeout(t);
                reject(e);
            });
            req.end();
        });
    }
    send(method, params = {}, timeoutMs = 15000) {
        if (this.closed)
            return Promise.reject(new Error("CDP closed"));
        const id = this.nextId++;
        const payload = Buffer.from(JSON.stringify({ id, method, params }), "utf8");
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`CDP ${method} timeout`));
            }, timeoutMs);
            this.pending.set(id, {
                resolve: (v) => { clearTimeout(t); resolve(v); },
                reject: (e) => { clearTimeout(t); reject(e); },
            });
            try {
                this.socket.write(this.encodeFrame(payload, 0x1));
            }
            catch (e) {
                clearTimeout(t);
                this.pending.delete(id);
                reject(e);
            }
        });
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        try {
            this.socket.write(this.encodeFrame(Buffer.alloc(0), 0x8)); // close frame
            this.socket.end();
        }
        catch {
            /* ignore */
        }
    }
    // ---- WebSocket framing ----
    encodeFrame(payload, opcode) {
        const len = payload.length;
        const mask = (0, node_crypto_1.randomBytes)(4);
        let header;
        if (len < 126) {
            header = Buffer.from([0x80 | opcode, 0x80 | len]);
        }
        else if (len < 65536) {
            header = Buffer.alloc(4);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | 126;
            header.writeUInt16BE(len, 2);
        }
        else {
            header = Buffer.alloc(10);
            header[0] = 0x80 | opcode;
            header[1] = 0x80 | 127;
            header.writeBigUInt64BE(BigInt(len), 2);
        }
        const masked = Buffer.alloc(len);
        for (let i = 0; i < len; i++)
            masked[i] = payload[i] ^ mask[i % 4];
        return Buffer.concat([header, mask, masked]);
    }
    onData(chunk) {
        this.rxBuffer = Buffer.concat([this.rxBuffer, chunk]);
        // eslint-disable-next-line no-constant-condition
        while (true) {
            if (this.rxBuffer.length < 2)
                return;
            const b0 = this.rxBuffer[0];
            const b1 = this.rxBuffer[1];
            const fin = (b0 & 0x80) !== 0;
            const opcode = b0 & 0x0f;
            const masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f;
            let offset = 2;
            if (len === 126) {
                if (this.rxBuffer.length < offset + 2)
                    return;
                len = this.rxBuffer.readUInt16BE(offset);
                offset += 2;
            }
            else if (len === 127) {
                if (this.rxBuffer.length < offset + 8)
                    return;
                len = Number(this.rxBuffer.readBigUInt64BE(offset));
                offset += 8;
            }
            let maskKey = null;
            if (masked) {
                if (this.rxBuffer.length < offset + 4)
                    return;
                maskKey = this.rxBuffer.subarray(offset, offset + 4);
                offset += 4;
            }
            if (this.rxBuffer.length < offset + len)
                return;
            let payload = this.rxBuffer.subarray(offset, offset + len);
            if (maskKey) {
                const um = Buffer.alloc(len);
                for (let i = 0; i < len; i++)
                    um[i] = payload[i] ^ maskKey[i % 4];
                payload = um;
            }
            this.rxBuffer = this.rxBuffer.subarray(offset + len);
            if (opcode === 0x8) {
                this.onClose();
                return;
            }
            else if (opcode === 0x9) {
                // ping → pong
                try {
                    this.socket.write(this.encodeFrame(payload, 0xa));
                }
                catch { /* ignore */ }
            }
            else if (opcode === 0x0 || opcode === 0x1) {
                this.fragments.push(payload);
                if (fin) {
                    const full = Buffer.concat(this.fragments);
                    this.fragments = [];
                    this.handleMessage(full.toString("utf8"));
                }
            }
            // opcode 0xa (pong) bỏ qua
        }
    }
    handleMessage(text) {
        let msg;
        try {
            msg = JSON.parse(text);
        }
        catch {
            return;
        }
        if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error)
                p.reject(new Error(msg.error.message || "CDP error"));
            else
                p.resolve(msg.result);
        }
        // event (không có id) → bỏ qua
    }
    onClose() {
        if (this.closed && this.pending.size === 0)
            return;
        this.closed = true;
        for (const p of this.pending.values())
            p.reject(new Error("CDP connection closed"));
        this.pending.clear();
    }
}
exports.CDP = CDP;
