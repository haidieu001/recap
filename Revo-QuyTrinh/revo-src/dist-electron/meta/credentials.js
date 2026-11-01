"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.configureCredentialHandoff = configureCredentialHandoff;
exports.readMetaCookies = readMetaCookies;
exports.captureAndHandoffCredentials = captureAndHandoffCredentials;
exports.clearHandoffCredentials = clearHandoffCredentials;
/**
 * Meta AI cookie handoff — Electron → backend.
 *
 * BỐI CẢNH: SDK Python in-process (app/adapters/metaai) nói CHUYỆN TRỰC TIẾP với
 * meta.ai qua HTTP/WS bằng CHÍNH cookie trình duyệt của user (datr, ecto_1_sess,
 * ...) + access token `ecto1:...`. Cookie đó nằm trong session partition của
 * Electron (persist:meta-ai:<accountId>), nên sau khi user đăng nhập ta phải
 * ĐỌC cookie từ partition rồi GỬI sang backend để backend lưu (meta_credentials.py).
 *
 * Đây thay cho bridge UI-automation cũ (meta/bridge.ts + meta_api.ts): thay vì
 * điều khiển 1 trình duyệt ẩn, ta chỉ tái sử dụng cookie của nó.
 *
 * Endpoint backend: POST /api/v1/meta/accounts/credentials  (xem app/api/meta_accounts.py)
 * Auth: header X-Studio-Token = token sidecar (dùng chung, giống các bridge cũ).
 */
const node_http_1 = __importDefault(require("node:http"));
const session_js_1 = require("./session.js");
// Cấu hình handoff (backend loopback + token sidecar). Set 1 lần lúc khởi động
// trong main.ts qua configureCredentialHandoff().
let backendBaseUrl = "";
let studioToken = "";
function configureCredentialHandoff(baseUrl, token) {
    backendBaseUrl = (baseUrl || "").replace(/\/+$/, "");
    studioToken = token || "";
}
/**
 * Các cookie Meta cần cho SDK. Đọc THEO URL (không chỉ theo tên) để bắt đúng
 * cookie của cả meta.ai và facebook.com trong partition. SDK chỉ thực sự cần
 * datr + ecto_1_sess, nhưng ta gom thêm các cookie phiên phổ biến cho chắc.
 */
const WANTED_COOKIE_URLS = [
    "https://meta.ai/",
    "https://www.meta.ai/",
    // Một số phiên đăng nhập được cấp qua Facebook rồi Meta AI đổi lấy abra/ecto token.
    "https://www.facebook.com/",
    "https://m.facebook.com/",
];
/** Đọc toàn bộ cookie liên quan từ partition → map {name: value}. */
async function readMetaCookies(accountId) {
    const out = {};
    const cookieStore = (0, session_js_1.ses)(accountId).cookies;
    // Cookie domains can move between meta.ai subdomains and Facebook during
    // OAuth. Read the partition once, then keep only first-party Meta domains;
    // URL-scoped reads alone can miss HttpOnly/session cookies on a redirect host.
    try {
        const all = await cookieStore.get({});
        for (const c of all) {
            const domain = (c.domain || "").toLowerCase().replace(/^\./, "");
            if (!c.name || !(domain === "meta.ai" || domain.endsWith(".meta.ai") || domain === "facebook.com" || domain.endsWith(".facebook.com")))
                continue;
            out[c.name] = c.value;
        }
    }
    catch (e) {
        console.warn(`[Meta] không đọc được toàn bộ cookie partition: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const url of WANTED_COOKIE_URLS) {
        let cks = [];
        try {
            cks = await cookieStore.get({ url });
        }
        catch {
            continue;
        }
        for (const c of cks) {
            if (!c.name)
                continue;
            // Cookie URL cụ thể hơn ghi đè cookie tổng quát cùng tên.
            out[c.name] = c.value;
        }
    }
    return out;
}
function requestJson(method, pathName, body) {
    return new Promise((resolve, reject) => {
        if (!backendBaseUrl) {
            reject(new Error("credential handoff chưa cấu hình (backendBaseUrl trống)"));
            return;
        }
        let u;
        try {
            u = new URL(pathName, backendBaseUrl);
        }
        catch (e) {
            reject(e);
            return;
        }
        const payload = Buffer.from(JSON.stringify(body ?? {}), "utf8");
        const req = node_http_1.default.request({
            hostname: u.hostname,
            port: u.port,
            path: u.pathname + u.search,
            method,
            headers: {
                "content-type": "application/json",
                "content-length": payload.length,
                "x-studio-token": studioToken,
            },
        }, (res) => {
            let text = "";
            res.on("data", (c) => (text += c));
            res.on("end", () => resolve({ status: res.statusCode || 0, text }));
        });
        req.on("error", reject);
        req.write(payload);
        req.end();
    });
}
/**
 * Đọc cookie + access token từ partition của tài khoản và GỬI sang backend.
 * Trả true nếu backend nhận (2xx) và có cookie thật, ngược lại false (không ném
 * để không làm hỏng luồng đăng nhập — chỉ log).
 */
async function captureAndHandoffCredentials(accountId, accessTokenOverride) {
    const acct = accountId || session_js_1.DEFAULT_ACCOUNT;
    let cookies = {};
    try {
        cookies = await readMetaCookies(acct);
    }
    catch (e) {
        console.error(`[Meta] readMetaCookies lỗi: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Object.keys(cookies).length) {
        console.warn(`[Meta] captureCredentials: không tìm thấy cookie cho tài khoản ${acct}`);
        return { ok: false, reason: "NO_META_COOKIES" };
    }
    // access token là TÙY CHỌN (SDK tự scrape từ HTML nếu thiếu). Cố lấy để tiết kiệm 1 request.
    let accessToken = accessTokenOverride || "";
    if (!accessToken) {
        for (const [name, value] of Object.entries(cookies)) {
            if (/^(ecto1|access_token|accessToken)$/i.test(name) && /^ecto1:/i.test(value)) {
                accessToken = value;
                break;
            }
        }
    }
    try {
        accessToken = accessToken || (await (0, session_js_1.getAccessToken)(acct)) || "";
    }
    catch {
        /* ignore — SDK sẽ tự scrape */
    }
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const res = await requestJson("POST", "/api/v1/meta/accounts/credentials", {
                account_id: accountId ?? null,
                cookies,
                access_token: accessToken || null,
                user_agent: session_js_1.DEFAULT_UA,
            });
            if (res.status >= 200 && res.status < 300) {
                console.log(`[Meta] Đã gửi ${Object.keys(cookies).length} cookie sang backend cho tài khoản ${acct}.`);
                return { ok: true };
            }
            const detail = res.text.replace(/\s+/g, " ").slice(0, 240);
            console.error(`[Meta] Handoff cookie thất bại lần ${attempt}/3 HTTP ${res.status}: ${detail}`);
            if (attempt === 3)
                return { ok: false, reason: `HTTP_${res.status}: ${detail}` };
        }
        catch (e) {
            const detail = e instanceof Error ? e.message : String(e);
            console.error(`[Meta] Handoff cookie lỗi lần ${attempt}/3: ${detail}`);
            if (attempt === 3)
                return { ok: false, reason: detail.slice(0, 240) };
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return { ok: false, reason: "HANDOFF_RETRIES_EXHAUSTED" };
}
/** Xoá credential đã lưu ở backend khi user đăng xuất tài khoản Meta. */
async function clearHandoffCredentials(accountId) {
    const acct = accountId || session_js_1.DEFAULT_ACCOUNT;
    try {
        await requestJson("DELETE", `/api/v1/meta/accounts/credentials/${encodeURIComponent(acct)}`, {});
    }
    catch (e) {
        console.error(`[Meta] Xoá cookie backend lỗi: ${e instanceof Error ? e.message : String(e)}`);
    }
}
