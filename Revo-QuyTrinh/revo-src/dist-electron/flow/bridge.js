"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startFlowBridge = startFlowBridge;
exports.stopFlowBridge = stopFlowBridge;
/**
 * Bridge HTTP cho backend gọi Google Flow qua phiên đăng nhập Google trong Electron.
 * Mirror gemini/bridge.ts. Flow render BẤT ĐỒNG BỘ nên tách submit (trả operationId) và poll.
 *
 * Bảo mật: chỉ nghe loopback 127.0.0.1, kiểm tra X-Studio-Token == token sidecar.
 *
 * Endpoints:
 *   GET  /flow/status                       -> { connected, email, plan }
 *   POST /flow/image  {prompt,aspect,refs}  -> { operation_id }
 *   POST /flow/video  {prompt,image_id,...} -> { operation_id }
 *   POST /flow/poll   {operation_id}        -> { status, url? }
 *   POST /flow/asset  {url}                 -> { base64, content_type }
 */
const node_http_1 = __importDefault(require("node:http"));
const chrome_flow_js_1 = require("./chrome_flow.js");
let server = null;
let bridgePort = 0;
function readJson(req) {
    return new Promise((resolve, reject) => {
        let body = "";
        req.on("data", (c) => {
            body += c;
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
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
}
function startFlowBridge(token) {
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
            // account_id (đa-tài-khoản Flow): GET qua query, POST qua body. Thiếu → "default" (1-tài-khoản cũ).
            const path = (req.url || "").split("?")[0];
            try {
                if (req.method === "GET" && path === "/flow/status") {
                    const q = new URL(req.url || "", "http://127.0.0.1");
                    const accountId = q.searchParams.get("account_id") || "default";
                    const st = await (0, chrome_flow_js_1.getStatus)(accountId);
                    return send(res, 200, { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null });
                }
                if (req.method === "POST" && path === "/flow/image") {
                    const b = await readJson(req);
                    if (!b.prompt)
                        return send(res, 400, { error_code: "FLOW_BAD_RESPONSE", message: "prompt rỗng" });
                    const r = await (0, chrome_flow_js_1.submitImage)(b.prompt, b.aspect || "16:9", b.refs || [], b.account_id || "default", b.project_key || "");
                    return send(res, 200, { operation_id: r.operationId });
                }
                if (req.method === "POST" && path === "/flow/video") {
                    const b = await readJson(req);
                    if (!b.prompt)
                        return send(res, 400, { error_code: "FLOW_BAD_RESPONSE", message: "prompt rỗng" });
                    const r = await (0, chrome_flow_js_1.submitVideo)(b.prompt, b.image_id || "", b.duration_sec || 8, b.aspect || "16:9", b.refs || [], b.account_id || "default", b.project_key || "", b.char_names || [], b.start_image || "", b.end_image || "", b.video_engine ?? null, b.video_model ?? null);
                    return send(res, 200, { operation_id: r.operationId });
                }
                if (req.method === "POST" && path === "/flow/poll") {
                    const b = await readJson(req);
                    if (!b.operation_id)
                        return send(res, 400, { error_code: "FLOW_BAD_RESPONSE", message: "operation_id rỗng" });
                    const r = await (0, chrome_flow_js_1.pollResult)(b.operation_id, b.account_id || "default");
                    return send(res, 200, { status: r.status, url: r.url ?? null });
                }
                if (req.method === "GET" && path === "/flow/selftest") {
                    // P0 self-test: token (auth/session) + số dư credits → kiểm tra fetch-direct hoạt động.
                    const q = new URL(req.url || "", "http://127.0.0.1");
                    const accountId = q.searchParams.get("account_id") || "default";
                    const r = await (0, chrome_flow_js_1.flowApiSelfTest)(accountId);
                    return send(res, 200, r);
                }
                if (req.method === "POST" && path === "/flow/character") {
                    // P3: tạo nhân vật = entity Flow (createEntity → ảnh dưới entity → đặt tên + gắn ảnh).
                    const b = await readJson(req);
                    if (!b.prompt)
                        return send(res, 400, { error_code: "FLOW_BAD_RESPONSE", message: "prompt rỗng" });
                    const r = await (0, chrome_flow_js_1.createCharacterEntity)(b.name || "", b.prompt, b.aspect || "1:1", b.account_id || "default", b.project_key || "");
                    return send(res, 200, { entity_id: r.entityId, media_id: r.mediaId, fife_url: r.fifeUrl });
                }
                if (req.method === "POST" && path === "/flow/asset") {
                    const b = await readJson(req);
                    if (!b.url)
                        return send(res, 400, { error_code: "FLOW_BAD_RESPONSE", message: "url rỗng" });
                    const r = await (0, chrome_flow_js_1.downloadAsset)(b.url, b.account_id || "default");
                    return send(res, 200, { base64: r.base64, content_type: r.contentType });
                }
                return send(res, 404, { error_code: "NOT_FOUND", message: "unknown route" });
            }
            catch (err) {
                if (err instanceof chrome_flow_js_1.FlowError) {
                    return send(res, 502, { error_code: err.code, message: err.message });
                }
                const msg = err instanceof Error ? err.message : String(err);
                return send(res, 500, { error_code: "FLOW_NETWORK", message: msg });
            }
        });
        server.on("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            bridgePort = typeof addr === "object" && addr ? addr.port : 0;
            console.log(`[FlowBridge] listening on http://127.0.0.1:${bridgePort}`);
            resolve(bridgePort);
        });
    });
}
function stopFlowBridge() {
    if (server) {
        server.close();
        server = null;
        bridgePort = 0;
    }
}
