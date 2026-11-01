"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MetaError = exports.DEFAULT_UA = exports.GRAPHQL_URL = exports.ORIGIN = exports.DEFAULT_ACCOUNT = void 0;
exports.ses = ses;
exports.getAccessToken = getAccessToken;
exports.getAccessTokenFromWindow = getAccessTokenFromWindow;
exports.getStatus = getStatus;
exports.loginExternal = loginExternal;
exports.logout = logout;
exports.disposeMeta = disposeMeta;
/**
 * Meta AI session controller — đăng nhập bằng tài khoản Meta/Facebook của user (KHÔNG dùng API key).
 *
 * Provider thứ 2 cho ảnh/video — TÁCH HẲN khỏi Flow. Mỗi tài khoản = 1 `session partition` riêng
 * (`persist:meta-ai:<accountId>`) giữ cookie đăng nhập Meta (datr / ecto_1_sess / c_user...). User
 * đăng nhập 1 lần qua CỬA SỔ THẬT → cookie lưu bền trong partition.
 *
 * MÔ HÌNH MỚI (cookie handoff, không còn UI-automation): backend nói CHUYỆN TRỰC TIẾP với meta.ai
 * bằng SDK Python in-process (app/adapters/metaai) dùng chính cookie này. Sau khi đăng nhập xong ta
 * ĐỌC cookie từ partition rồi GỬI sang backend (xem meta/credentials.ts). Module này KHÔNG còn mở
 * cửa sổ ẩn để gõ prompt / bấm gửi — đã bỏ warm-window/execInPage/learnUi + meta/bridge.ts + meta_api.ts.
 *
 * LƯU Ý: endpoint nội bộ KHÔNG chính thức của Meta, có thể đổi/khoá bất cứ lúc nào. Mọi lỗi ném ra
 * dạng có mã (META_*) để backend báo rõ cho user.
 */
const electron_1 = require("electron");
const credentials_js_1 = require("./credentials.js");
exports.DEFAULT_ACCOUNT = "default";
exports.ORIGIN = "https://www.meta.ai";
exports.GRAPHQL_URL = `${exports.ORIGIN}/api/graphql`;
exports.DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
    "Chrome/144.0.0.0 Safari/537.36 Edg/144.0.0.0";
class MetaError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
exports.MetaError = MetaError;
function partitionOf(accountId) {
    return `persist:meta-ai:${accountId || exports.DEFAULT_ACCOUNT}`;
}
function ses(accountId) {
    const s = electron_1.session.fromPartition(partitionOf(accountId));
    try {
        s.setUserAgent(exports.DEFAULT_UA);
    }
    catch {
        /* ignore */
    }
    return s;
}
/** Đọc cookie theo tên trong partition (không phân biệt domain con). */
async function readCookie(accountId, name) {
    try {
        const cks = await ses(accountId).cookies.get({ name });
        if (cks && cks.length)
            return cks[0].value;
    }
    catch {
        /* ignore */
    }
    return null;
}
/** Có cookie phiên đăng nhập Meta/Facebook ⇒ coi như đã đăng nhập. */
async function hasLoginCookie(accountId) {
    for (const name of ["abra_sess", "ecto_1_sess", "c_user"]) {
        if (await readCookie(accountId, name))
            return true;
    }
    return false;
}
/**
 * Trích `accessToken` (dạng `ecto1:...`) từ HTML trang meta.ai — TÙY CHỌN cho SDK (SDK tự scrape từ
 * HTML nếu thiếu) nhưng lấy sẵn giúp handoff đỡ 1 vòng request. Trả null nếu không thấy.
 */
async function getAccessToken(accountId) {
    const urls = [`${exports.ORIGIN}/`, `https://www.meta.ai/`];
    for (let attempt = 0; attempt < 3; attempt++) {
        for (const url of urls) {
            try {
                const resp = await ses(accountId).fetch(`${url}?__vs_auth_probe=${Date.now()}`, {
                    method: "GET",
                    headers: { "content-type": "text/plain", "cache-control": "no-cache" },
                    credentials: "include",
                });
                if (!resp.ok) {
                    console.log(`[Meta] GET ${url} HTTP ${resp.status}`);
                    continue;
                }
                const html = await resp.text();
                // HTML thường escape nhiều lớp; giữ đúng format ecto1: mà metaai-go yêu
                // cầu và cho phép whitespace/quote variant giữa các bản Meta AI.
                const m = html.match(/accessToken\\?\s*["']?\s*:\s*\\?\s*["']\s*(ecto1:[A-Za-z0-9_-]+)/i)
                    || html.match(/(ecto1:[A-Za-z0-9_-]+)/i);
                if (m?.[1])
                    return m[1];
            }
            catch (e) {
                console.log(`[Meta] getAccessToken lỗi (lần ${attempt + 1}): ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    return null;
}
/**
 * The Meta app can render the token client-side even when a direct partition
 * fetch receives a WAF/403 response. Read the already authenticated page
 * instead of making another server request. This is intentionally limited to
 * the current Meta window and only returns an ecto1 token.
 */
async function getAccessTokenFromWindow(win) {
    if (!win || win.isDestroyed())
        return null;
    try {
        const raw = await win.webContents.executeJavaScript(`(() => {
      const values = [];
      try { values.push(document.documentElement?.innerHTML || ""); } catch {}
      for (const store of [window.localStorage, window.sessionStorage]) {
        try { for (let i = 0; i < store.length; i++) { const k = store.key(i); values.push(String(k || ""), String(store.getItem(k) || "")); } } catch {}
      }
      return values.join("\\n");
    })()`, true);
        const text = String(raw || "");
        const patterns = [
            /ecto1:[A-Za-z0-9_-]+/i,
            /accessToken\\?\\s*["']?\\s*:\\s*\\?\\s*["']\\s*(ecto1:[A-Za-z0-9_-]+)/i,
        ];
        for (const pattern of patterns) {
            const match = text.match(pattern);
            const token = match?.[1] || match?.[0];
            if (token?.startsWith("ecto1:"))
                return token;
        }
    }
    catch (e) {
        console.log(`[Meta] getAccessTokenFromWindow lỗi: ${e instanceof Error ? e.message : String(e)}`);
    }
    return null;
}
/** Meta thay đổi cookie theo vùng/đợt phát hành; token lấy từ trang đã đăng nhập
 * là tín hiệu cuối cùng trước khi coi login hợp lệ. */
async function hasUsableSession(accountId) {
    if (await hasLoginCookie(accountId))
        return true;
    return Boolean(await getAccessToken(accountId));
}
/** Đã đăng nhập nếu có cookie phiên Meta. */
async function getStatus(accountId) {
    const connected = await hasUsableSession(accountId);
    return { connected, email: null, plan: connected ? "Meta AI" : null };
}
/**
 * Đăng nhập: mở cửa sổ thật (full Chromium) tới meta.ai để user đăng nhập Meta/Facebook. Poll cookie
 * phiên (ecto_1_sess...) tới khi xuất hiện hoặc user đóng cửa sổ. Khi đã có cookie → ĐỌC cookie và
 * GỬI sang backend (captureAndHandoffCredentials) để SDK Python dùng. Mỗi tài khoản = 1 partition.
 */
async function loginExternal(accountId) {
    const acct = accountId || exports.DEFAULT_ACCOUNT;
    // Đã đăng nhập sẵn → không cần mở cửa sổ, nhưng vẫn refresh handoff cookie cho backend.
    if (await hasUsableSession(acct)) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const handedOff = await (0, credentials_js_1.captureAndHandoffCredentials)(acct);
        if (handedOff.ok)
            return { ...(await getStatus(acct)) };
        // A stale cookie can survive an expired token. Do not report a terminal
        // failure here: reopen the real Meta window so client-side token capture
        // can refresh the credential instead of retrying the same cookie forever.
        console.warn(`[Meta] cookie có sẵn nhưng handoff thất bại; mở lại cửa sổ để refresh token: ${handedOff.reason || "UNKNOWN"}`);
    }
    return await new Promise((resolve) => {
        let done = false;
        let win = null;
        const finish = async (reason) => {
            if (done)
                return;
            done = true;
            if (timer)
                clearInterval(timer);
            const st = await getStatus(acct);
            // Đăng nhập thành công → đọc + gửi cookie sang backend (điểm mấu chốt của handoff).
            if (st.connected) {
                try {
                    // Meta/Facebook may set the session cookies before meta.ai finishes
                    // rendering the page that contains the ecto1 access token.
                    await new Promise((resolve) => setTimeout(resolve, 2500));
                    const windowToken = await getAccessTokenFromWindow(win);
                    const handedOff = await (0, credentials_js_1.captureAndHandoffCredentials)(acct, windowToken);
                    if (!handedOff.ok) {
                        if (win && !win.isDestroyed()) {
                            try {
                                win.close();
                            }
                            catch { /* ignore */ }
                        }
                        resolve({ connected: false, email: null, plan: null, reason: `HANDOFF_FAILED: ${handedOff.reason || "UNKNOWN"}` });
                        return;
                    }
                }
                catch {
                    if (win && !win.isDestroyed()) {
                        try {
                            win.close();
                        }
                        catch { /* ignore */ }
                    }
                    resolve({ connected: false, email: null, plan: null, reason: "HANDOFF_FAILED" });
                    return;
                }
            }
            if (win && !win.isDestroyed()) {
                try {
                    win.close();
                }
                catch { /* ignore */ }
            }
            resolve({ ...st, reason: st.connected ? null : (reason || "VERIFY_FAILED") });
        };
        try {
            win = new electron_1.BrowserWindow({
                show: true,
                width: 1100,
                height: 860,
                title: "Đăng nhập Meta AI",
                webPreferences: { partition: partitionOf(acct), sandbox: true, contextIsolation: true },
            });
            try {
                win.webContents?.setUserAgent(exports.DEFAULT_UA);
            }
            catch { /* ignore */ }
            void win.loadURL(`${exports.ORIGIN}/`);
            win.on("closed", () => { void finish("CLOSED"); });
        }
        catch (e) {
            void finish(e instanceof Error ? e.message : String(e));
            return;
        }
        // Poll cookie mỗi 2s, tối đa ~5 phút.
        let waited = 0;
        const timer = setInterval(async () => {
            waited += 2;
            if (await hasUsableSession(acct)) {
                void finish();
                return;
            }
            if (waited >= 300) {
                void finish("TIMEOUT");
            }
        }, 2000);
    });
}
/** Đăng xuất: xoá toàn bộ cookie/storage của partition tài khoản Meta. */
async function logout(accountId) {
    const acct = accountId || exports.DEFAULT_ACCOUNT;
    try {
        await ses(acct).clearStorageData();
    }
    catch {
        /* ignore */
    }
}
/** Đóng mọi cửa sổ Meta (gọi khi thoát app). Mô hình cookie handoff không giữ cửa sổ ẩn → no-op. */
function disposeMeta() {
    /* no-op: giữ để tương thích chữ ký gọi trong main.ts */
}
// Giữ tham chiếu app để tránh tree-shaking khi đóng gói.
void electron_1.app;
