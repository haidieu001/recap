"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.findBrowser = findBrowser;
exports.loginViaRealBrowser = loginViaRealBrowser;
/**
 * Đăng nhập Gemini (tài khoản Google) bằng trình duyệt THẬT (Chrome/Edge) rồi tự đọc cookie qua CDP.
 *
 * Giống ChatGPT: Google chặn đăng nhập trong webview/Electron nhúng, nhưng cho phép trình duyệt thật.
 * Ta mở Chrome/Edge của máy (profile tạm) tới gemini.google.com, user đăng nhập Google như bình
 * thường, sau đó đọc cookie phiên (__Secure-1PSID...) qua DevTools Protocol và inject vào partition
 * của Electron — user KHÔNG phải copy token thủ công.
 *
 * Dùng lại CDP tối giản của module chatgpt (không phụ thuộc domain).
 */
const node_child_process_1 = require("node:child_process");
const node_http_1 = __importDefault(require("node:http"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_os_1 = __importDefault(require("node:os"));
const node_crypto_1 = require("node:crypto");
const electron_1 = require("electron");
const cdp_js_1 = require("../chatgpt/cdp.js");
const ports_js_1 = require("../ports.js");
// Cookie phiên chính của tài khoản Google. Có nó coi như đã đăng nhập.
const SESSION_RE = /^__Secure-1PSID$/;
// Lấy mọi cookie thuộc google.com (1PSID, 1PSIDTS, 1PSIDCC, SID, HSID, SSID, NID...) để Gemini hoạt động.
const RELEVANT = /(^|\.)google\.com$/i;
function existsFirst(paths) {
    for (const p of paths) {
        if (p && node_fs_1.default.existsSync(p))
            return p;
    }
    return null;
}
/** Tìm Chrome rồi Edge trên Windows. */
function findBrowser() {
    const pf = process.env["ProgramFiles"] || "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = process.env["LOCALAPPDATA"] || node_path_1.default.join(node_os_1.default.homedir(), "AppData", "Local");
    const chrome = existsFirst([
        node_path_1.default.join(pf, "Google\\Chrome\\Application\\chrome.exe"),
        node_path_1.default.join(pf86, "Google\\Chrome\\Application\\chrome.exe"),
        node_path_1.default.join(local, "Google\\Chrome\\Application\\chrome.exe"),
    ]);
    if (chrome)
        return { path: chrome, name: "Chrome" };
    const edge = existsFirst([
        node_path_1.default.join(pf86, "Microsoft\\Edge\\Application\\msedge.exe"),
        node_path_1.default.join(pf, "Microsoft\\Edge\\Application\\msedge.exe"),
    ]);
    if (edge)
        return { path: edge, name: "Edge" };
    return null;
}
function waitForDebugger(port, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve, reject) => {
        const tryOnce = () => {
            const req = node_http_1.default.get(`http://127.0.0.1:${port}/json/version`, (res) => {
                let body = "";
                res.on("data", (c) => (body += c));
                res.on("end", () => {
                    try {
                        const data = JSON.parse(body);
                        if (data.webSocketDebuggerUrl)
                            return resolve(data.webSocketDebuggerUrl);
                    }
                    catch {
                        /* chưa sẵn sàng */
                    }
                    retry();
                });
            });
            req.on("error", retry);
            req.setTimeout(2000, () => req.destroy());
        };
        const retry = () => {
            if (Date.now() > deadline)
                return reject(new Error("Trình duyệt không mở được cổng debug."));
            setTimeout(tryOnce, 500);
        };
        tryOnce();
    });
}
function mapSameSite(s) {
    switch ((s || "").toLowerCase()) {
        case "strict": return "strict";
        case "lax": return "lax";
        case "none": return "no_restriction";
        default: return "unspecified";
    }
}
function toImportCookie(c) {
    const domain = c.domain || "";
    const host = domain.replace(/^\./, "");
    const name = c.name || "";
    // __Host- và __Secure- bắt buộc secure. __Host- phải host-only (KHÔNG kèm domain) + path "/".
    const isHostPrefix = name.startsWith("__Host-");
    const isSecurePrefix = isHostPrefix || name.startsWith("__Secure-");
    const out = {
        url: `https://${host}${c.path || "/"}`,
        name,
        value: c.value,
        path: isHostPrefix ? "/" : (c.path || "/"),
        secure: isSecurePrefix ? true : !!c.secure,
        httpOnly: !!c.httpOnly,
        sameSite: mapSameSite(c.sameSite),
    };
    if (!isHostPrefix)
        out.domain = domain; // host-only thì để Electron suy từ url
    if (typeof c.expires === "number" && c.expires > 0)
        out.expirationDate = c.expires;
    return out;
}
/**
 * Mở Chrome/Edge tới gemini.google.com, đợi user đăng nhập Google, đọc cookie, trả về để inject.
 * Reject/`ok:false` nếu không tìm thấy trình duyệt, user đóng sớm, hoặc quá thời gian.
 */
async function loginViaRealBrowser(timeoutMs = 5 * 60 * 1000) {
    const browser = findBrowser();
    if (!browser) {
        return { ok: false, reason: "NO_BROWSER", cookies: [] };
    }
    const port = await (0, ports_js_1.findFreePort)(9343);
    const tmpDir = node_path_1.default.join(electron_1.app.getPath("temp"), `vs-gemini-login-${(0, node_crypto_1.randomBytes)(6).toString("hex")}`);
    node_fs_1.default.mkdirSync(tmpDir, { recursive: true });
    const child = (0, node_child_process_1.spawn)(browser.path, [
        `--user-data-dir=${tmpDir}`,
        `--remote-debugging-port=${port}`,
        "--remote-allow-origins=*",
        "--no-first-run",
        "--no-default-browser-check",
        "--new-window",
        "https://gemini.google.com/app",
    ], { detached: false, stdio: "ignore" });
    let processAlive = true;
    child.on("exit", () => { processAlive = false; });
    const cleanup = () => {
        try {
            if (processAlive)
                child.kill();
        }
        catch { /* ignore */ }
        setTimeout(() => {
            try {
                node_fs_1.default.rmSync(tmpDir, { recursive: true, force: true });
            }
            catch { /* ignore */ }
        }, 1500);
    };
    let cdp = null;
    try {
        const wsUrl = await waitForDebugger(port);
        cdp = await cdp_js_1.CDP.connect(wsUrl);
        let realUA = "";
        try {
            const ver = await cdp.send("Browser.getVersion", {}, 5000);
            realUA = (ver && ver.userAgent) || "";
            realUA = realUA.replace("HeadlessChrome", "Chrome");
        }
        catch {
            /* không lấy được UA → để mặc định */
        }
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (!processAlive) {
                cleanup();
                return { ok: false, reason: "CLOSED", cookies: [] };
            }
            let cookies = [];
            try {
                const res = await cdp.send("Storage.getCookies", {});
                cookies = (res && res.cookies) || [];
            }
            catch {
                cookies = [];
            }
            if (cookies.length === 0) {
                try {
                    const res2 = await cdp.send("Network.getAllCookies", {});
                    cookies = (res2 && res2.cookies) || [];
                }
                catch {
                    cookies = [];
                }
            }
            const hasSession = cookies.some((c) => SESSION_RE.test(c.name) && /google\.com$/i.test((c.domain || "").replace(/^\./, "")));
            if (hasSession) {
                const relevant = cookies
                    .filter((c) => RELEVANT.test((c.domain || "").replace(/^\./, "")))
                    .map(toImportCookie);
                console.log(`[GeminiLogin] phát hiện đăng nhập — ${relevant.length} cookie google.com`);
                try {
                    await cdp.send("Browser.close", {}, 3000);
                }
                catch { /* ignore */ }
                cdp.close();
                cleanup();
                return { ok: true, cookies: relevant, userAgent: realUA || undefined };
            }
            await new Promise((r) => setTimeout(r, 2000));
        }
        cdp.close();
        cleanup();
        return { ok: false, reason: "TIMEOUT", cookies: [] };
    }
    catch (err) {
        if (cdp)
            cdp.close();
        cleanup();
        return {
            ok: false,
            reason: err instanceof Error ? err.message : String(err),
            cookies: [],
        };
    }
}
