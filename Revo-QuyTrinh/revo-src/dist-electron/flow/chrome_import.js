"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.findBrowser = findBrowser;
exports.freePort = freePort;
exports.importGoogleSessionViaChrome = importGoogleSessionViaChrome;
/**
 * Đăng nhập Google Flow bằng CHROME/EDGE THẬT rồi rút cookie phiên sang phiên Electron.
 *
 * Vì sao: Google chặn đăng nhập trong webview Electron ("This browser or app may not be secure").
 * Cách vòng: mở Chrome/Edge thật (profile TẠM riêng, không đụng profile bạn đang dùng) → bạn đăng
 * nhập Google bình thường (Google chấp nhận trình duyệt thật) → app đọc cookie qua CDP (DevTools
 * Protocol) lúc Chrome còn mở (cookie đã giải mã trong RAM, không cần phá mã ổ đĩa) → nạp cookie vào
 * partition Flow của tài khoản. Sau đó đóng Chrome tạm.
 *
 * Main process (Electron 33 = Node 20) KHÔNG có WebSocket toàn cục → ta mở WS trong 1 BrowserWindow
 * ẩn (Chromium có sẵn WebSocket). Chrome tạm chạy với --remote-allow-origins=* để chấp nhận WS này.
 */
const electron_1 = require("electron");
const node_child_process_1 = require("node:child_process");
const node_http_1 = __importDefault(require("node:http"));
const node_net_1 = __importDefault(require("node:net"));
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
function findBrowser() {
    const pf = process.env["PROGRAMFILES"] || "C:\\Program Files";
    const pf86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const local = process.env["LOCALAPPDATA"] || "";
    const cands = [
        (0, node_path_1.join)(pf, "Google\\Chrome\\Application\\chrome.exe"),
        (0, node_path_1.join)(pf86, "Google\\Chrome\\Application\\chrome.exe"),
        local ? (0, node_path_1.join)(local, "Google\\Chrome\\Application\\chrome.exe") : "",
    ].filter(Boolean);
    for (const c of cands)
        if ((0, node_fs_1.existsSync)(c))
            return c;
    return null;
}
function freePort() {
    return new Promise((resolve, reject) => {
        const srv = node_net_1.default.createServer();
        srv.unref();
        srv.on("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}
function getJson(url, timeoutMs = 2000) {
    return new Promise((resolve, reject) => {
        const req = node_http_1.default.get(url, (res) => {
            let d = "";
            res.on("data", (c) => (d += c));
            res.on("end", () => { try {
                resolve(JSON.parse(d));
            }
            catch (e) {
                reject(e);
            } });
        });
        req.on("error", reject);
        req.setTimeout(timeoutMs, () => { req.destroy(new Error("cdp http timeout")); });
    });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Chờ endpoint CDP của Chrome lên rồi lấy browser webSocketDebuggerUrl. */
async function waitCdpWsUrl(port, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        try {
            const v = await getJson(`http://127.0.0.1:${port}/json/version`);
            if (v && v.webSocketDebuggerUrl)
                return v.webSocketDebuggerUrl;
        }
        catch { /* chưa lên */ }
        await sleep(500);
    }
    return null;
}
/** Mở WS tới Chrome trong 1 cửa sổ Electron ẩn, lặp gọi Storage.getCookies tới khi thấy cookie đăng
 *  nhập Google (SID/__Secure-1PSID) hoặc hết giờ. Trả mảng cookie CDP. */
async function pollCookiesViaHiddenWindow(wsUrl, timeoutMs) {
    const win = new electron_1.BrowserWindow({
        show: false, width: 320, height: 240,
        webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    try {
        await win.loadURL("about:blank");
        const js = `(async (wsUrl, timeoutMs) => {
      const getOnce = () => new Promise((resolve) => {
        let ws; try { ws = new WebSocket(wsUrl); } catch (e) { return resolve(null); }
        const done = (v) => { try { ws.close(); } catch (e) {} resolve(v); };
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Storage.getCookies", params: {} }));
        ws.onmessage = (ev) => { try { const m = JSON.parse(ev.data); if (m.id === 1) done((m.result && m.result.cookies) || []); } catch (e) { done(null); } };
        ws.onerror = () => done(null);
        setTimeout(() => done(null), 7000);
      });
      const hasAuth = (cs) => Array.isArray(cs) && cs.some(c => /^(__Secure-1PSID|__Secure-3PSID|SID|LSID)$/.test(c.name) && c.value);
      const end = Date.now() + timeoutMs;
      let last = [];
      while (Date.now() < end) {
        const cs = await getOnce();
        if (cs) { last = cs; if (hasAuth(cs)) return cs; }
        await new Promise(r => setTimeout(r, 2500));
      }
      return last;
    })(${JSON.stringify(wsUrl)}, ${timeoutMs})`;
        const cookies = await win.webContents.executeJavaScript(js, true);
        return Array.isArray(cookies) ? cookies : [];
    }
    finally {
        if (!win.isDestroyed())
            win.destroy();
    }
}
function mapSameSite(s) {
    if (s === "None")
        return "no_restriction";
    if (s === "Strict")
        return "strict";
    if (s === "Lax")
        return "lax";
    return "unspecified";
}
/** Nạp cookie CDP vào partition Electron. Trả số cookie nạp thành công. */
async function injectCookies(partition, cookies) {
    const ses = electron_1.session.fromPartition(partition);
    let n = 0;
    for (const c of cookies) {
        const host = c.domain.replace(/^\./, "");
        const url = `${c.secure ? "https" : "http"}://${host}${c.path || "/"}`;
        try {
            await ses.cookies.set({
                url, name: c.name, value: c.value, domain: c.domain, path: c.path || "/",
                secure: !!c.secure, httpOnly: !!c.httpOnly,
                sameSite: mapSameSite(c.sameSite),
                expirationDate: (!c.session && c.expires && c.expires > 0) ? c.expires : undefined,
            });
            n++;
        }
        catch { /* cookie lỗi (vd __Host- sai path) — bỏ qua */ }
    }
    return n;
}
function killTree(pid) {
    try {
        if (process.platform === "win32")
            (0, node_child_process_1.spawn)("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
        else
            process.kill(pid);
    }
    catch { /* ignore */ }
}
/**
 * Mở Chrome/Edge thật cho user đăng nhập Google rồi rút cookie sang `partition`.
 * Chờ tối đa `timeoutMs` (mặc định 5 phút). KHÔNG đụng profile thật của user (dùng profile tạm).
 */
async function importGoogleSessionViaChrome(partition, timeoutMs = 5 * 60 * 1000) {
    const exe = findBrowser();
    if (!exe)
        return { connected: false, reason: "Không tìm thấy Google Chrome trên máy. Vui lòng cài đặt Google Chrome để đăng nhập." };
    const port = await freePort();
    const userDir = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "revo-flow-login-"));
    let child = null;
    try {
        child = (0, node_child_process_1.spawn)(exe, [
            `--user-data-dir=${userDir}`,
            `--remote-debugging-port=${port}`,
            "--remote-allow-origins=*",
            "--no-first-run",
            "--no-default-browser-check",
            "--new-window",
            "https://labs.google/fx/tools/flow",
        ], { detached: false, windowsHide: false });
        const wsUrl = await waitCdpWsUrl(port, 20000);
        if (!wsUrl)
            return { connected: false, reason: "Không kết nối được Chrome (CDP). Thử lại." };
        const cookies = await pollCookiesViaHiddenWindow(wsUrl, timeoutMs);
        const hasAuth = cookies.some((c) => /^(__Secure-1PSID|__Secure-3PSID|SID|LSID)$/.test(c.name) && c.value);
        if (!hasAuth)
            return { connected: false, reason: "Chưa thấy bạn đăng nhập Google (hết giờ chờ)." };
        const injected = await injectCookies(partition, cookies);
        return { connected: injected > 0, injected, reason: injected > 0 ? undefined : "Nạp cookie thất bại." };
    }
    catch (e) {
        return { connected: false, reason: e instanceof Error ? e.message : String(e) };
    }
    finally {
        if (child && child.pid)
            killTree(child.pid);
        try {
            (0, node_fs_1.rmSync)(userDir, { recursive: true, force: true });
        }
        catch { /* Chrome có thể còn giữ file — bỏ qua */ }
    }
}
