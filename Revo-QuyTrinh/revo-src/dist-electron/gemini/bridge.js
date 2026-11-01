"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startGeminiBridge = startGeminiBridge;
exports.stopGeminiBridge = stopGeminiBridge;
/**
 * Bridge HTTP server: cho backend (Python sidecar) gọi Gemini thông qua phiên đăng nhập Google
 * trong Electron. Backend KHÔNG tự gọi gemini.google.com (cần cookie Google + token SNlM0e trong
 * trình duyệt); nó gọi bridge này, Electron thực thi bằng session.fetch của partition đã đăng nhập.
 *
 * Bảo mật: chỉ nghe loopback 127.0.0.1, kiểm tra header X-Studio-Token == token của sidecar.
 */
const node_http_1 = __importDefault(require("node:http"));
const session_js_1 = require("./session.js");
let server = null;
let bridgePort = 0;
function readJson(req) {
    return new Promise((resolve, reject) => {
        let body = "";
        req.on("data", (c) => {
            body += c;
            if (body.length > 5000000)
                reject(new Error("payload too large"));
        });
        req.on("end", () => {
            if (!body)
                return resolve({});
            try {
                resolve(JSON.parse(body));
            }
            catch (e) {
                reject(e);
            }
        });
        req.on("error", reject);
    });
}
function send(res, status, obj) {
    const payload = JSON.stringify(obj);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(payload);
}
/**
 * Khởi động bridge, trả về cổng đã chọn. `token` phải trùng token của sidecar để xác thực.
 */
function startGeminiBridge(token) {
    return new Promise((resolve, reject) => {
        if (server) {
            resolve(bridgePort);
            return;
        }
        server = node_http_1.default.createServer(async (req, res) => {
            const incoming = req.headers["x-studio-token"];
            if (!incoming || incoming !== token) {
                return send(res, 401, { error_code: "UNAUTHORIZED", message: "invalid token" });
            }
            try {
                if (req.method === "GET" && req.url === "/gemini/status") {
                    const st = await (0, session_js_1.getStatus)();
                    return send(res, 200, {
                        connected: st.connected,
                        email: st.email ?? null,
                        plan: st.plan ?? null,
                    });
                }
                if (req.method === "POST" && req.url === "/gemini/complete") {
                    const body = await readJson(req);
                    const prompt = typeof body.prompt === "string" ? body.prompt : "";
                    const model = typeof body.model === "string" ? body.model : "flash-3.5";
                    // Nối tiếp hội thoại (storyboard cắt batch trên cùng phiên) — null = hội thoại mới.
                    const conv = body.conversation && typeof body.conversation === "object" ? body.conversation : null;
                    if (!prompt) {
                        return send(res, 400, { error_code: "GEMINI_BAD_RESPONSE", message: "prompt rỗng" });
                    }
                    const result = await (0, session_js_1.complete)(prompt, model, conv);
                    return send(res, 200, { text: result.text, conversation: result.conversation });
                }
                // Xoá hội thoại (dọn lịch sử sau khi tạo nội dung). Nhận {conversation:{cid}} hoặc
                // {conversation_id}. Best-effort → luôn trả 200.
                if (req.method === "POST" && req.url === "/gemini/delete") {
                    const body = await readJson(req);
                    const cid = (body.conversation && typeof body.conversation === "object" && body.conversation.cid) ||
                        body.conversation_id ||
                        "";
                    if (cid)
                        await (0, session_js_1.deleteConversation)(String(cid));
                    return send(res, 200, { ok: true });
                }
                return send(res, 404, { error_code: "NOT_FOUND", message: "unknown route" });
            }
            catch (err) {
                if (err instanceof session_js_1.GeminiError) {
                    return send(res, 502, { error_code: err.code, message: err.message });
                }
                const msg = err instanceof Error ? err.message : String(err);
                return send(res, 500, { error_code: "GEMINI_NETWORK", message: msg });
            }
        });
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            bridgePort = typeof addr === "object" && addr ? addr.port : 0;
            console.log(`[GeminiBridge] listening on http://127.0.0.1:${bridgePort}`);
            resolve(bridgePort);
        });
    });
}
function stopGeminiBridge() {
    if (server) {
        server.close();
        server = null;
        bridgePort = 0;
    }
}
