"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startChatGPTBridge = startChatGPTBridge;
exports.stopChatGPTBridge = stopChatGPTBridge;
/**
 * Bridge HTTP server: cho backend (Python sidecar) gọi ChatGPT thông qua phiên đăng nhập
 * trong Electron. Backend KHÔNG tự gọi chatgpt.com (sẽ bị Cloudflare chặn); nó gọi bridge này,
 * Electron thực thi request bằng session.fetch của partition đã đăng nhập.
 *
 * Bảo mật: chỉ nghe loopback 127.0.0.1, kiểm tra header X-Studio-Token == token của sidecar.
 */
const node_http_1 = __importDefault(require("node:http"));
const session_js_1 = require("./session.js");
const api_js_1 = require("./api.js");
let server = null;
let bridgePort = 0;
function readJson(req) {
    return new Promise((resolve, reject) => {
        let body = "";
        req.on("data", (c) => {
            body += c;
            // Cho phép payload lớn: ảnh tham chiếu (dataURL base64) khi tạo ảnh có ref.
            if (body.length > 20000000)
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
function startChatGPTBridge(token) {
    return new Promise((resolve, reject) => {
        if (server) {
            resolve(bridgePort);
            return;
        }
        server = node_http_1.default.createServer(async (req, res) => {
            // Xác thực
            const incoming = req.headers["x-studio-token"];
            if (!incoming || incoming !== token) {
                return send(res, 401, { error_code: "UNAUTHORIZED", message: "invalid token" });
            }
            try {
                if (req.method === "GET" && req.url === "/chatgpt/status") {
                    // Backend hỏi trạng thái (không phải luồng login tương tác) → dùng getStatusWarm (tự hâm nóng
                    // + thử lại), tránh báo "chưa đăng nhập" sai khi app vừa mở lại / cf_clearance hết hạn.
                    const st = await (0, session_js_1.getStatusWarm)();
                    return send(res, 200, {
                        connected: st.connected,
                        email: st.email ?? null,
                        plan: st.plan ?? null,
                    });
                }
                if (req.method === "POST" && req.url === "/chatgpt/complete") {
                    const body = await readJson(req);
                    const prompt = typeof body.prompt === "string" ? body.prompt : "";
                    const model = typeof body.model === "string" ? body.model : "auto";
                    // Nối tiếp hội thoại (storyboard cắt batch trên cùng phiên) — null = hội thoại mới.
                    const conv = body.conversation && typeof body.conversation === "object" ? body.conversation : null;
                    if (!prompt) {
                        return send(res, 400, { error_code: "CHATGPT_BAD_RESPONSE", message: "prompt rỗng" });
                    }
                    const result = await (0, api_js_1.complete)(prompt, model, conv);
                    return send(res, 200, { text: result.text, conversation: result.conversation });
                }
                // Tạo ảnh (ĐỒNG BỘ: giữ request mở tới khi ảnh xong ~15–90s). ChatGPT chỉ tạo ẢNH (không
                // video). `references` (tuỳ chọn): danh sách dataURL/đường-dẫn ảnh tham chiếu (image-to-image).
                if (req.method === "POST" && req.url === "/chatgpt/image") {
                    const body = await readJson(req);
                    const prompt = typeof body.prompt === "string" ? body.prompt : "";
                    const aspect = typeof body.aspect === "string" ? body.aspect : "16:9";
                    const model = typeof body.model === "string" ? body.model : undefined;
                    const refs = Array.isArray(body.references) ? body.references.filter((r) => typeof r === "string") : [];
                    const conv = body.conversation && typeof body.conversation === "object" ? body.conversation : null;
                    if (!prompt) {
                        return send(res, 400, { error_code: "CHATGPT_BAD_RESPONSE", message: "prompt rỗng" });
                    }
                    const result = refs.length
                        ? await (0, api_js_1.generateImageWithReference)(prompt, refs, { aspect, model, conversation: conv })
                        : await (0, api_js_1.generateImage)(prompt, { aspect, model, conversation: conv });
                    return send(res, 200, { images: result.images, conversation: result.conversation });
                }
                // Xoá hội thoại (dọn lịch sử sau khi tạo nội dung). Nhận {conversation:{conversationId}} hoặc
                // {conversation_id}. Best-effort → luôn trả 200 (không chặn luồng chính của backend).
                if (req.method === "POST" && req.url === "/chatgpt/delete") {
                    const body = await readJson(req);
                    const cid = (body.conversation && typeof body.conversation === "object" && body.conversation.conversationId) ||
                        body.conversation_id ||
                        "";
                    if (cid)
                        await (0, api_js_1.deleteConversation)(String(cid));
                    return send(res, 200, { ok: true });
                }
                return send(res, 404, { error_code: "NOT_FOUND", message: "unknown route" });
            }
            catch (err) {
                if (err instanceof session_js_1.ChatGPTError) {
                    return send(res, 502, { error_code: err.code, message: err.message });
                }
                const msg = err instanceof Error ? err.message : String(err);
                return send(res, 500, { error_code: "CHATGPT_NETWORK", message: msg });
            }
        });
        server.on("error", reject);
        // cổng 0 → OS cấp cổng trống
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            bridgePort = typeof addr === "object" && addr ? addr.port : 0;
            console.log(`[ChatGPTBridge] listening on http://127.0.0.1:${bridgePort}`);
            resolve(bridgePort);
        });
    });
}
function stopChatGPTBridge() {
    if (server) {
        server.close();
        server = null;
        bridgePort = 0;
    }
}
