"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.FlowError = exports.DEFAULT_ACCOUNT = void 0;
exports.getStatus = getStatus;
exports.loginExternal = loginExternal;
exports.loginViaChrome = loginViaChrome;
exports.logout = logout;
exports.submitImage = submitImage;
exports.submitVideo = submitVideo;
exports.pollResult = pollResult;
exports.downloadAsset = downloadAsset;
exports.flowApiSelfTest = flowApiSelfTest;
exports.createCharacterEntity = createCharacterEntity;
exports.learnFlowManual = learnFlowManual;
exports.learnFlow = learnFlow;
exports.flowRecipeStatus = flowRecipeStatus;
exports.forgetFlowRecipes = forgetFlowRecipes;
exports.disposeFlow = disposeFlow;
/**
 * Lái Google Flow trong CHROME/EDGE THẬT (mỗi tài khoản = 1 profile riêng) qua CDP — thay cho cửa sổ
 * Electron (Google chặn đăng nhập webview, và còn ràng buộc phiên với chính trình duyệt tạo ra nó).
 *
 * Mỗi tài khoản giữ: 1 process Chrome (profile bền ở userData/flow-chrome/<id>) + 1 page target
 * labs.google + 1 CdpClient. JS chạy-trong-trang TÁI DÙNG y nguyên từ session.ts/replay.ts (chỉ đổi
 * "khung": executeJavaScript của Electron → Runtime.evaluate của CDP; sniff video → Network event).
 *
 * Cửa sổ Chrome chạy NỀN: thu nhỏ (minimized) sau khi sẵn sàng; chỉ hiện khi cần đăng nhập.
 */
const electron_1 = require("electron");
const node_child_process_1 = require("node:child_process");
const node_http_1 = __importDefault(require("node:http"));
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const chrome_import_js_1 = require("./chrome_import.js");
const cdp_js_1 = require("./cdp.js");
const recipes_js_1 = require("./recipes.js");
const replay_js_1 = require("./replay.js");
const session_js_1 = require("./session.js");
Object.defineProperty(exports, "FlowError", { enumerable: true, get: function () { return session_js_1.FlowError; } });
const flow_api_js_1 = require("./flow_api.js");
// Engine video: "omni" (Omni Flash abra — async trực tiếp, MẶC ĐỊNH) | "agent" (Veo streamChat — dự phòng).
const FLOW_VIDEO_ENGINE = (process.env.FLOW_VIDEO_ENGINE || "omni").toLowerCase();
exports.DEFAULT_ACCOUNT = "default";
const ORIGIN = "https://labs.google";
const FLOW_URL = `${ORIGIN}/fx/tools/flow`;
const DEBUG = process.env.FLOW_DEBUG === "1" || process.env.FLOW_DEBUG === "true";
const SHOW_WINDOW = process.env.FLOW_SHOW === "1" || process.env.FLOW_SHOW === "true";
function dbg(...a) { if (DEBUG)
    console.log("[FlowChrome]", ...a); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VID_URL_RE = /\.(mp4|webm)(\?|$)/i;
const VID_DENY = /(thumb|poster|sprite|preview_|\.jpg|\.jpeg|\.png|\.webp|\.gif)/i;
// CLIP Veo THẬT nằm trên CDN nội dung của Flow (giống ảnh: flow-content.google). Banner/asset trang
// (gstatic, aitestkitchen, /website/, /banners/) KHÔNG phải clip → loại hẳn để khỏi bắt nhầm.
const VID_ASSET_DENY = /(gstatic\.com|aitestkitchen|\/website\/|\/banners?\/|doubleclick|\/static\/|fonts\.|favicon)/i;
const VID_CLIP_HOST = /(flow-content\.google|googleusercontent|lh3\.google|ablob|usercontent\.google)/i;
// Cache mediaId/handle của ảnh ĐÃ tạo trong project (để video tham chiếu). Khoá = sha256 bytes ảnh →
// lúc tạo video, đọc file ref cùng bytes → tra ra mediaId (không cần upload lại). LƯU XUỐNG ĐĨA để sống
// qua RESTART/RESUME (resume bỏ qua tạo ảnh → cache RAM rỗng; phải đọc lại từ đĩa). mediaId thuộc Flow
// project đã ghim (ensureFlowProject) nên vẫn hợp lệ khi tham chiếu cho video cùng project.
const mediaByHash = new Map();
let _mediaCacheLoaded = false;
function hashB64(b64) { return (0, node_crypto_1.createHash)("sha256").update(Buffer.from(b64, "base64")).digest("hex"); }
function mediaCacheFile() { return (0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-media-cache.json"); }
function ensureMediaCacheLoaded() {
    if (_mediaCacheLoaded)
        return;
    _mediaCacheLoaded = true;
    try {
        const o = JSON.parse((0, node_fs_1.readFileSync)(mediaCacheFile(), "utf-8")) || {};
        for (const k of Object.keys(o))
            if (!mediaByHash.has(k) && o[k]?.mediaId)
                mediaByHash.set(k, o[k]);
    }
    catch { /* chưa có file */ }
}
function persistMediaCache() {
    try {
        const o = {};
        for (const [k, v] of mediaByHash)
            o[k] = v;
        (0, node_fs_1.writeFileSync)(mediaCacheFile(), JSON.stringify(o), "utf-8");
    }
    catch { /* ignore */ }
}
const ctxs = new Map();
function profileDir(accountId) {
    const base = (0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-chrome");
    try {
        (0, node_fs_1.mkdirSync)(base, { recursive: true });
    }
    catch { /* ignore */ }
    const id = (accountId || exports.DEFAULT_ACCOUNT).replace(/[^a-zA-Z0-9_-]/g, "") || exports.DEFAULT_ACCOUNT;
    const dir = (0, node_path_1.join)(base, id);
    try {
        (0, node_fs_1.mkdirSync)(dir, { recursive: true });
    }
    catch { /* ignore */ }
    return dir;
}
function ctxFor(accountId) {
    const id = accountId || exports.DEFAULT_ACCOUNT;
    let c = ctxs.get(id);
    if (!c) {
        c = { accountId: id, proc: null, port: 0, cdp: null, targetId: "", ready: false, minimized: false, headless: false, launching: Promise.resolve(), vidSince: 0, lastReplay: null, lastVideo: null };
        // Khởi tạo Promise.resolve() thay vì null cho launching để tránh lỗi kiểu
        c.launching = null;
        ctxs.set(id, c);
    }
    return c;
}
function getJson(url, timeoutMs = 2500) {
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
        req.setTimeout(timeoutMs, () => req.destroy(new Error("cdp-http-timeout")));
    });
}
/** Chrome còn sống? Kiểm tra bằng CỔNG CDP (KHÔNG dùng handle tiến trình — launcher Chrome thoát ngay
 *  sau khi fork nên handle không tin được; cổng CDP mới phản ánh đúng Chrome thật còn chạy). */
async function chromeUp(c) {
    if (!c.port)
        return false;
    try {
        await getJson(`http://127.0.0.1:${c.port}/json/version`, 1500);
        return true;
    }
    catch {
        return false;
    }
}
/** Spawn Chrome (profile bền) nếu CHƯA chạy. Tái dùng theo CỔNG; khoá chống spawn 2 lần song song. */
async function launchChrome(c, visible) {
    if (await chromeUp(c)) {
        dbg("Chrome đã chạy (port", c.port + ") → tái dùng");
        return;
    }
    if (c.launching) {
        await c.launching.catch(() => undefined);
        if (await chromeUp(c))
            return;
    }
    c.launching = (async () => {
        const exe = (0, chrome_import_js_1.findBrowser)();
        if (!exe)
            throw new session_js_1.FlowError("FLOW_BRIDGE_UNAVAILABLE", "Không tìm thấy Google Chrome trên máy. Vui lòng cài đặt Google Chrome để chạy Flow.");
        c.port = await (0, chrome_import_js_1.freePort)();
        c.headless = !visible && !SHOW_WINDOW;
        const pos = c.headless ? ["--headless=new", "--window-size=1280,800"] : [];
        dbg("spawn Chrome", c.accountId, "port", c.port, visible ? "(hiện)" : "(ẩn)");
        c.proc = (0, node_child_process_1.spawn)(exe, [
            `--user-data-dir=${profileDir(c.accountId)}`,
            `--remote-debugging-port=${c.port}`,
            "--remote-allow-origins=*",
            "--no-first-run", "--no-default-browser-check", "--disable-sync",
            "--disable-features=Translate", ...pos, FLOW_URL,
        ], { detached: false, windowsHide: true });
        // chờ cổng CDP lên
        const end = Date.now() + 25000;
        while (Date.now() < end) {
            if (await chromeUp(c)) {
                dbg("Chrome lên, port", c.port);
                return;
            }
            await sleep(400);
        }
        throw new session_js_1.FlowError("FLOW_BRIDGE_UNAVAILABLE", "Chrome không mở được (CDP không phản hồi).");
    })();
    try {
        await c.launching;
    }
    finally {
        c.launching = null;
    }
}
/** Đóng Chrome của tài khoản (qua CDP Browser.close → đóng đúng instance dù handle tiến trình đã chết). */
async function closeChrome(c) {
    try {
        if (c.cdp && c.cdp.alive)
            await c.cdp.send("Browser.close").catch(() => undefined);
    }
    catch { /* ignore */ }
    if (c.cdp) {
        c.cdp.close();
        c.cdp = null;
    }
    try {
        if (c.proc && c.proc.pid) {
            if (process.platform === "win32")
                (0, node_child_process_1.spawn)("taskkill", ["/pid", String(c.proc.pid), "/T", "/F"], { windowsHide: true });
            else
                c.proc.kill();
        }
    }
    catch { /* ignore */ }
    c.proc = null;
    c.ready = false;
    c.targetId = "";
    c.port = 0;
}
/** Tìm/ tạo page target labs.google, trả {wsUrl, targetId}. */
async function findPage(port) {
    for (let i = 0; i < 20; i++) {
        try {
            const list = await getJson(`http://127.0.0.1:${port}/json/list`);
            const pages = (list || []).filter((t) => t.type === "page");
            const labs = pages.find((t) => /labs\.google/i.test(t.url || "")) || pages[0];
            if (labs && labs.webSocketDebuggerUrl)
                return { wsUrl: labs.webSocketDebuggerUrl, targetId: labs.id };
            // chưa có page → mở mới
            if (!pages.length) {
                try {
                    await getJson(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(FLOW_URL)}`);
                }
                catch { /* ignore */ }
            }
        }
        catch { /* ignore */ }
        await sleep(500);
    }
    throw new session_js_1.FlowError("FLOW_BRIDGE_UNAVAILABLE", "Không tìm thấy tab Flow trong Chrome.");
}
async function setMinimized(c, minimized) {
    if (!c.cdp || !c.targetId)
        return;
    try {
        const w = await c.cdp.send("Browser.getWindowForTarget", { targetId: c.targetId });
        if (!w || w.windowId == null)
            return;
        const windowId = w.windowId;
        if (minimized) {
            await c.cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "minimized" } });
            c.minimized = true;
            return;
        }
        // HIỆN cửa sổ (đăng nhập): phải làm 2 BƯỚC. Chrome KHÔNG cho đặt toạ độ/kích thước chung với
        // windowState; và nếu cửa sổ đang "minimized" thì phải khôi phục "normal" TRƯỚC rồi mới di chuyển
        // on-screen được. Gộp 1 lệnh như cũ → cửa sổ vẫn nằm ở -32000 (spawn nền) hoặc kẹt minimized:
        // hiện trong Task Manager nhưng không bật lên màn hình để đăng nhập.
        await c.cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } }).catch(() => undefined);
        await c.cdp.send("Browser.setWindowBounds", { windowId, bounds: { left: 100, top: 100, width: 1280, height: 800 } }).catch(() => undefined);
        // Kéo tab/cửa sổ lên trước để user thấy ngay (window spawn ẩn cần raise + focus).
        await c.cdp.send("Page.bringToFront").catch(() => undefined);
        c.minimized = false;
    }
    catch { /* không chặn nếu lỗi */ }
}
/** Thu nhỏ MỘT lần cho generation nền (đỡ 2 round-trip CDP mỗi cảnh). Bỏ qua khi FLOW_SHOW. */
async function ensureMinimized(c) {
    if (SHOW_WINDOW || c.headless || c.minimized)
        return;
    await setMinimized(c, true);
}
/** Đảm bảo Chrome chạy + CdpClient nối tới page + đã enable domain & cài hook bắt token/recaptcha. */
async function ensureCdp(accountId, visible = false) {
    const c = ctxFor(accountId);
    await launchChrome(c, visible);
    if (!c.cdp || !c.cdp.alive) {
        const { wsUrl, targetId } = await findPage(c.port);
        c.targetId = targetId;
        c.cdp = new cdp_js_1.CdpClient();
        const ok = await c.cdp.connect(wsUrl);
        if (!ok) {
            c.cdp = null;
            throw new session_js_1.FlowError("FLOW_BRIDGE_UNAVAILABLE", "Không nối được CDP tới Chrome.");
        }
        c.ready = false;
    }
    if (!c.ready) {
        await c.cdp.send("Page.enable").catch(() => undefined);
        await c.cdp.send("Runtime.enable").catch(() => undefined);
        await c.cdp.send("Network.enable").catch(() => undefined);
        // cài hook TRƯỚC mọi script của trang ở các lần nạp sau → bắt được Authorization + reCAPTCHA tươi
        await c.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: replay_js_1.JS_AUTH_HOOK + ";" + replay_js_1.JS_RECAPTCHA_HOOK }).catch(() => undefined);
        c.ready = true;
    }
    return c;
}
async function evalJs(c, code) {
    if (!c.cdp)
        throw new session_js_1.FlowError("FLOW_BRIDGE_UNAVAILABLE", "CDP chưa sẵn sàng.");
    return c.cdp.evaluate(code);
}
/** Adapter cho flow_api: chạy JS in-page (token/recaptcha/fetch) + tải asset không-CORS qua CDP. */
function apiCtx(c) {
    return {
        accountId: c.accountId,
        evalJs: (code) => evalJs(c, code),
        loadResource: (url) => loadViaCdp(c, url),
    };
}
async function isLoggedIn(c) {
    try {
        // TÍN HIỆU CHUẨN & ĐÁNG TIN NHẤT: token auth/session của Flow — gọi thẳng
        // GET labs.google/fx/api/auth/session (credentials:'include') NGAY TRONG TRANG.
        //   - Đăng nhập THẬT → trả access_token (đúng token generation dùng) → nhận đúng.
        //   - Trang Flow CÔNG KHAI (chưa đăng nhập) → token rỗng → KHÔNG nhận nhầm.
        // Thay cho heuristic DOM cũ (`JS_IS_LOGGED_IN` coi "có ô textarea demo" = đã đăng nhập → nhận
        // nhầm trang công khai) VÀ cách đọc cookie qua CDP (dễ trượt domain labs.google ≠ .google.com
        // → nhận HỤT khi đã đăng nhập). getAccessToken tự fetch trong trang nên khỏi lệ thuộc 2 cái đó.
        const tok = await (0, flow_api_js_1.getAccessToken)(apiCtx(c), true).catch(() => "");
        return !!tok;
    }
    catch {
        return false;
    }
}
/** CHỜ trang labs.google load xong + đăng nhập (Chrome cold-start mất vài giây). Quá hạn → FLOW_AUTH.
 *  Tránh FLOW_AUTH oan khi check quá sớm lúc trang chưa kịp điều hướng tới labs.google. */
async function ensureLoggedIn(c, timeoutMs = 35000) {
    const end = Date.now() + timeoutMs;
    let first = true;
    while (Date.now() < end) {
        if (await isLoggedIn(c))
            return;
        // nếu lần đầu chưa thấy → đảm bảo trang đang ở FLOW_URL (cold-start có thể là about:blank/newtab)
        if (first) {
            first = false;
            await c.cdp.send("Page.navigate", { url: FLOW_URL }).catch(() => undefined);
        }
        await sleep(1500);
    }
    dbg("FLOW_AUTH: chờ", timeoutMs, "ms vẫn chưa thấy đăng nhập (acc", c.accountId + ")");
    throw new session_js_1.FlowError("FLOW_AUTH", "Chưa đăng nhập Google Flow trong Chrome (mở Cấu hình → đăng nhập lại tài khoản).");
}
// ───────────────────────────── API ─────────────────────────────
/** Profile Chrome ĐÃ từng đăng nhập? (có file Cookies non-trivial) — để biết "connected" mà KHÔNG cần
 *  bật Chrome (status polling không tự mở Chrome; pipeline vẫn proceed rồi submitImage mới bật thật). */
function profileHasLogin(accountId) {
    const dir = profileDir(accountId);
    for (const rel of ["Default/Network/Cookies", "Default/Cookies"]) {
        const p = (0, node_path_1.join)(dir, rel);
        try {
            if ((0, node_fs_1.existsSync)(p) && (0, node_fs_1.statSync)(p).size > 1024)
                return true;
        }
        catch { /* ignore */ }
    }
    return false;
}
async function getStatus(accountId = exports.DEFAULT_ACCOUNT) {
    try {
        const c = ctxFor(accountId);
        // Chrome ĐANG chạy → kiểm tra trực tiếp (chính xác + lấy email).
        if (await chromeUp(c)) {
            await ensureCdp(accountId, false);
            const ok = await isLoggedIn(ctxFor(accountId));
            if (ok) {
                const email = (await evalJs(ctxFor(accountId), session_js_1.JS_READ_EMAIL).catch(() => "")) || undefined;
                return { connected: true, email, plan: "Google Flow" };
            }
            // isLoggedIn=false KHÔNG chắc là chưa đăng nhập: nó fetch labs.google/fx/api/auth/session NGAY
            // TRONG TRANG, nên nếu tab đang ở about:blank/newtab (Chrome vừa cold-start, hoặc user đã lái
            // sang trang khác) thì fetch cross-origin → token rỗng → báo FLOW_AUTH OAN dù đã đăng nhập.
            // Nhánh "Chrome chưa chạy" bên dưới vốn đã khoan dung (đoán theo profile); giữ cho hai nhánh
            // đối xứng. Phán quyết THẬT nằm ở submitImage/submitVideo → ensureLoggedIn (điều hướng về
            // FLOW_URL rồi chờ tới 35s), và FLOW_AUTH ở đó vẫn kích hoạt failover đổi tài khoản.
            const hinted = profileHasLogin(accountId);
            if (!hinted)
                dbg("getStatus: chưa thấy token VÀ profile chưa từng đăng nhập (acc", accountId + ")");
            return { connected: hinted, plan: hinted ? "Google Flow" : undefined };
        }
        // Chưa chạy → đoán theo profile (KHÔNG tự bật Chrome). Pipeline vẫn proceed; submitImage mới bật.
        const ok = profileHasLogin(accountId);
        return { connected: ok, plan: ok ? "Google Flow" : undefined };
    }
    catch {
        return { connected: false };
    }
}
/** Đăng nhập: mở Chrome HIỆN, chờ user đăng nhập xong rồi thu nhỏ.
 *  keepVisible=true → KHÔNG thu nhỏ sau đăng nhập (dùng khi relogin để user bật Labs Agent).
 *  keepVisible=false → thu nhỏ ngay sau thành công (chế độ add-account cũ). */
async function loginExternal(accountId = exports.DEFAULT_ACCOUNT, keepVisible = false) {
    try {
        const c = await ensureCdp(accountId, true);
        await setMinimized(c, false);
        await c.cdp.send("Page.navigate", { url: FLOW_URL }).catch(() => undefined);
        const end = Date.now() + 5 * 60 * 1000;
        let ok = false;
        while (Date.now() < end) {
            if (await isLoggedIn(c)) {
                ok = true;
                break;
            }
            // User đóng cửa sổ Chrome giữa chừng (không đăng nhập) → dừng ngay, đừng treo tới 5 phút.
            if (c.proc && c.proc.exitCode !== null)
                break;
            await sleep(2500);
        }
        let email;
        if (ok) {
            email = (0, flow_api_js_1.cachedEmail)(accountId) || (await evalJs(c, session_js_1.JS_READ_EMAIL).catch(() => "")) || undefined;
            // Đăng nhập thành công -> Đợi 5 giây rồi tắt trình duyệt để tránh để lại cửa sổ rác
            setTimeout(() => {
                closeChrome(c).catch(() => undefined);
            }, 5000);
        }
        return ok ? { connected: true, email, plan: "Google Flow" } : { connected: false, reason: "VERIFY_FAILED" };
    }
    catch (e) {
        return { connected: false, reason: e instanceof Error ? e.message : String(e) };
    }
}
// Chế độ Chrome thật: "đăng nhập bằng Chrome" CHÍNH LÀ loginExternal (đã chạy trong Chrome).
// keepVisible mặc định TRUE cho relogin (gọi từ ipc handler) — khác add-account (keepVisible=false).
function loginViaChrome(accountId = exports.DEFAULT_ACCOUNT, keepVisible = true) {
    return loginExternal(accountId, keepVisible);
}
async function logout(accountId = exports.DEFAULT_ACCOUNT) {
    const c = ctxFor(accountId);
    c.lastReplay = null;
    c.lastVideo = null;
    await closeChrome(c);
    await sleep(600); // chờ Chrome nhả khoá profile trước khi xoá
    // Xoá profile để "đăng xuất" thật sự (lần sau đăng nhập lại từ đầu).
    try {
        (0, node_fs_1.rmSync)(profileDir(accountId), { recursive: true, force: true });
    }
    catch { /* Chrome có thể còn giữ file — bỏ qua */ }
}
async function readAuth(c) {
    let r = await evalJs(c, replay_js_1.JS_READ_AUTH).catch(() => ({ auth: "", project: "" }));
    if (r && r.auth)
        return r;
    // chưa bắt được → nạp lại trang (hook addScriptToEvaluateOnNewDocument sẽ chạy trước, bắt request authed)
    await c.cdp.send("Page.reload", {}).catch(() => undefined);
    const end = Date.now() + 14000;
    while (Date.now() < end) {
        await sleep(900);
        r = await evalJs(c, replay_js_1.JS_READ_AUTH).catch(() => ({ auth: "", project: "" }));
        if (r && r.auth)
            return r;
    }
    return { auth: "", project: "" };
}
async function syncRecaptcha(c) {
    await evalJs(c, replay_js_1.JS_RECAPTCHA_HOOK).catch(() => undefined);
    const rc = await evalJs(c, replay_js_1.JS_READ_RC).catch(() => null);
    if (rc && rc.siteKey) {
        const cfg = { siteKey: rc.siteKey, action: rc.action || "" };
        (0, recipes_js_1.saveRecaptchaCfg)(cfg);
        return cfg;
    }
    return (0, recipes_js_1.getRecaptchaCfg)();
}
// ── Ghim 1 Flow project cho MỖI app-project (kênh) → ảnh + video cùng project ⇒ agent video resolve
//    được mediaId ảnh ref. Lưu map {accountId:projectKey → flowProjectId} ở userData/flow-projects.json.
function flowProjFile() { return (0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-projects.json"); }
function readFlowProjects() {
    try {
        return JSON.parse((0, node_fs_1.readFileSync)(flowProjFile(), "utf-8")) || {};
    }
    catch {
        return {};
    }
}
function saveFlowProject(key, id) {
    try {
        const m = readFlowProjects();
        m[key] = id;
        (0, node_fs_1.writeFileSync)(flowProjFile(), JSON.stringify(m, null, 2), "utf-8");
    }
    catch { /* ignore */ }
}
// id project Flow đọc từ URL hiện tại (/project/<uuid>) — nguồn tin cậy để biết đang ở project nào.
const JS_READ_PROJECT_ID = `(()=>{const m=(location.href||'').match(/\\/project\\/([0-9a-fA-F-]{36})/);return m?m[1]:'';})()`;
async function currentProjectId(c) {
    return (await evalJs(c, JS_READ_PROJECT_ID).catch(() => "")) || "";
}
/** Tiêu đề Flow project dễ nhận (gắn app-project + ngày giờ tạo). */
function flowProjectTitle(projectKey) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const ts = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    const base = projectKey ? projectKey.slice(0, 8) : "studio";
    return `Revo ${base} ${ts}`;
}
/**
 * Đảm bảo có ĐÚNG Flow project gắn với app-project (projectKey). Lần đầu: tạo project Flow MỚI rồi LƯU
 * id; lần sau: dùng lại id đó. Trả flowProjectId. Nhờ vậy ảnh (batchGenerateImages) và video
 * (streamChat) dùng CHUNG 1 project → mediaId/entityId ref hợp lệ.
 *
 * Tạo project ưu tiên FETCH (project.createProject) — không cần DOM; lỗi → fallback click "Dự án mới".
 * Với fetch-direct, projectId truyền thẳng vào URL/body nên KHÔNG bắt buộc điều hướng trang vào project
 * (vẫn navigate để recipe-fallback/UI nhất quán).
 */
async function ensureFlowProject(c, projectKey) {
    const key = `${c.accountId}:${projectKey || "default"}`;
    const want = readFlowProjects()[key] || "";
    let cur = await currentProjectId(c);
    if (want) {
        if (cur === want)
            return want;
        // fetch-direct dùng projectId TRỰC TIẾP trong URL/body → KHÔNG cần điều hướng để xác minh. Navigate
        // best-effort (cho recipe-fallback/UI) nhưng LUÔN tin id đã lưu — tránh tạo project mới oan khi nav
        // chậm/lỗi (làm ảnh/nhân vật phân mảnh sang project rỗng → entity/mediaId ref không resolve được).
        await c.cdp.send("Page.navigate", { url: `${FLOW_URL}/project/${want}` }).catch(() => undefined);
        const end = Date.now() + 8000;
        while (Date.now() < end) {
            await sleep(600);
            if (await currentProjectId(c) === want)
                break;
        }
        dbg("ensureFlowProject: dùng project đã lưu", want);
        return want;
    }
    // Tạo project Flow MỚI — ưu tiên FETCH.
    try {
        const pid = await (0, flow_api_js_1.apiCreateProject)(apiCtx(c), flowProjectTitle(projectKey));
        if (pid) {
            saveFlowProject(key, pid);
            await c.cdp.send("Page.navigate", { url: `${FLOW_URL}/project/${pid}` }).catch(() => undefined);
            dbg("ensureFlowProject: TẠO project (API)", pid, "cho", key);
            return pid;
        }
    }
    catch (e) {
        dbg("ensureFlowProject: tạo project (API) lỗi → fallback DOM:", e instanceof Error ? e.message : String(e));
    }
    // Fallback DOM: về home (để có nút "Dự án mới") rồi bấm tạo, chờ URL có /project/<id>.
    await c.cdp.send("Page.navigate", { url: FLOW_URL }).catch(() => undefined);
    await sleep(1800);
    for (let attempt = 0; attempt < 3; attempt++) {
        await evalJs(c, (0, session_js_1.jsEnterProject)()).catch(() => undefined);
        const end = Date.now() + 14000;
        while (Date.now() < end) {
            await sleep(900);
            const nid = await currentProjectId(c);
            if (nid) {
                saveFlowProject(key, nid);
                dbg("ensureFlowProject: TẠO project (DOM)", nid, "cho", key);
                return nid;
            }
        }
    }
    // không tạo được → dùng project đang mở (nếu có) để pipeline vẫn chạy
    if (cur)
        saveFlowProject(key, cur);
    dbg("ensureFlowProject: fallback project", cur || "(none)");
    return cur;
}
async function submitImage(prompt, aspect = "16:9", _refs = [], accountId = exports.DEFAULT_ACCOUNT, projectKey = "") {
    const c = await ensureCdp(accountId, false);
    await ensureLoggedIn(c);
    await ensureMinimized(c);
    // Ghim vào ĐÚNG Flow project của app-project này → ảnh nằm trong project đó (video dùng lại mediaId).
    const project = await ensureFlowProject(c, projectKey) || (await readAuth(c)).project;
    if (!project)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Không xác định được Flow project để tạo ảnh.");
    await syncRecaptcha(c).catch(() => null); // đảm bảo có siteKey reCAPTCHA cho flowFetch (best-effort)
    // Gọi THẲNG batchGenerateImages (đúng prompt, đồng bộ, trả fifeUrl + mediaId). KHÔNG fallback recipe.
    const img = await (0, flow_api_js_1.apiGenerateImage)(apiCtx(c), project, prompt, aspect);
    (0, flow_api_js_1.recordImage)(project, { mediaId: img.mediaId, workflowId: img.workflowId, prompt, createdAt: Date.now() });
    const opId = "replay-" + Date.now();
    c.lastReplay = { opId, mediaUrl: img.fifeUrl, mediaId: img.mediaId, handle: "", projectId: project };
    dbg("submitImage(API): mediaId", img.mediaId, "wf", img.workflowId, "project", project);
    return { operationId: opId };
}
// ── video (Veo) qua ENDPOINT in-page (flowCreationAgent:streamChat) + sniff Network bắt clip async ──
async function ensureProject(c) {
    if (await evalJs(c, session_js_1.JS_HAS_CREATE_INPUT).catch(() => false))
        return;
    for (let i = 0; i < 3; i++) {
        await evalJs(c, (0, session_js_1.jsEnterProject)()).catch(() => undefined);
        const end = Date.now() + 12000;
        while (Date.now() < end) {
            if (await evalJs(c, session_js_1.JS_HAS_CREATE_INPUT).catch(() => false))
                return;
            await sleep(1200);
        }
    }
}
/** Tra mediaId của ảnh ref (đã tạo + tải cùng project) từ flow-assets theo sha256 bytes file.
 *  Dùng cho P5 interpolation (ảnh khung đầu→cuối) hoặc image-to-video. */
function resolveMediaRefs(refs, project) {
    const out = [];
    for (const p of refs || []) {
        try {
            const buf = (0, node_fs_1.readFileSync)(p);
            if (buf.length < 100)
                continue;
            const hit = (0, flow_api_js_1.findImageBySha)(project, (0, flow_api_js_1.sha256B64)(buf.toString("base64")));
            if (hit?.mediaId)
                out.push({ mediaId: hit.mediaId, handle: (0, node_path_1.basename)(p) });
        }
        catch { /* ignore */ }
    }
    return out;
}
/** P4: tra entityId nhân vật (đã tạo qua createCharacterEntity) theo TÊN, từ flow-assets cùng project.
 *  → streamChat dùng entityReferences ⇒ agent gọi generate_video_with_references (Veo R2V nhất quán). */
function resolveEntityRefs(charNames, project) {
    const out = [];
    const seen = new Set();
    for (const n of charNames || []) {
        const e = (0, flow_api_js_1.findEntityByName)(project, n);
        if (e?.entityId && !seen.has(e.entityId)) {
            seen.add(e.entityId);
            out.push({ entityId: e.entityId, handle: e.name || "" });
        }
    }
    return out;
}
/** Engine OMNI: nhân vật không có entityId → dùng ẢNH chân dung (imageMediaId) làm referenceImages (R2V). */
function resolveCharRefImages(charNames, project) {
    const out = [];
    const seen = new Set();
    for (const n of charNames || []) {
        const e = (0, flow_api_js_1.findEntityByName)(project, n);
        if (e?.imageMediaId && !seen.has(e.imageMediaId)) {
            seen.add(e.imageMediaId);
            out.push(e.imageMediaId);
        }
    }
    return out;
}
/** Engine OMNI: file ref local → mediaId. Tra cache theo sha trước; nếu chưa có thì UPLOAD lên Flow. */
async function resolveRefImageIds(ctx, refs, project) {
    const out = [];
    const seen = new Set();
    for (const p of refs || []) {
        try {
            const buf = (0, node_fs_1.readFileSync)(p);
            if (buf.length < 100)
                continue;
            const b64 = buf.toString("base64");
            const hit = (0, flow_api_js_1.findImageBySha)(project, (0, flow_api_js_1.sha256B64)(b64));
            let id = hit?.mediaId || "";
            if (!id) {
                id = await (0, flow_api_js_1.apiUploadImage)(ctx, project, b64);
                (0, flow_api_js_1.recordImage)(project, { mediaId: id, workflowId: "", sha256: (0, flow_api_js_1.sha256B64)(b64), createdAt: Date.now() });
            }
            if (id && !seen.has(id)) {
                seen.add(id);
                out.push(id);
            }
        }
        catch (e) {
            dbg("resolveRefImageIds bỏ qua ref:", p, String(e));
        }
    }
    return out;
}
async function submitVideo(prompt, _imageId = "", durSec = 8, aspect = "16:9", refs = [], accountId = exports.DEFAULT_ACCOUNT, projectKey = "", charNames = [], startImage = "", endImage = "", videoEngine = null, videoModel = null) {
    const c = await ensureCdp(accountId, false);
    await ensureLoggedIn(c);
    await ensureMinimized(c);
    // Vào ĐÚNG Flow project đã ghim cho app-project này (CÙNG project với ảnh) → mediaId/entityId ref hợp lệ.
    const project = await ensureFlowProject(c, projectKey) || (await readAuth(c)).project;
    if (!project)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Không xác định được Flow project để tạo video.");
    await syncRecaptcha(c).catch(() => null); // siteKey reCAPTCHA cho flowFetch
    const ctx = apiCtx(c);
    let mediaId = "";
    // Engine: per-account (từ bridge, ưu tiên) → env var → "omni" mặc định
    const effectiveEngine = (videoEngine && ["omni", "agent"].includes(videoEngine))
        ? videoEngine
        : FLOW_VIDEO_ENGINE;
    if (effectiveEngine === "agent") {
        // ── Dự phòng: streamChat (Veo) 2 lượt — entityRefs (nhân vật R2V) + mediaRefs (ảnh khung). Render ASYNC.
        const mediaRefs = resolveMediaRefs(refs || [], project);
        const entityRefs = resolveEntityRefs(charNames || [], project);
        dbg("submitVideo(agent): refs", (refs || []).length, "→ media", mediaRefs.length, "| chars", (charNames || []).length, "→ entity", entityRefs.length, "| project", project);
        // ⚠ flowCreationAgent TỪ CHỐI text-to-video THUẦN (errorEvent {} rỗng) khi project không có ảnh/entity
        // để neo → sinh 1 ảnh cảnh trước rồi animate image-to-video bằng chính ảnh đó.
        if (mediaRefs.length === 0 && entityRefs.length === 0) {
            try {
                const anchor = await (0, flow_api_js_1.apiGenerateImage)(ctx, project, prompt, aspect);
                (0, flow_api_js_1.recordImage)(project, { mediaId: anchor.mediaId, workflowId: anchor.workflowId, prompt, createdAt: Date.now() });
                mediaRefs.push({ mediaId: anchor.mediaId, handle: "scene.png" });
                dbg("submitVideo(agent): tạo ảnh neo", anchor.mediaId, "→ image-to-video");
            }
            catch (e) {
                dbg("submitVideo(agent): tạo ảnh neo lỗi", String(e), "→ vẫn thử text-to-video");
            }
        }
        mediaId = await (0, flow_api_js_1.apiSubmitVideo)(ctx, project, prompt, { mediaRefs, entityRefs });
    }
    else {
        // ── CHÍNH: Omni Flash (abra) async trực tiếp. KHÔNG agent/approve.
        //   Keyframe ưu tiên: start+end → FL (clip chuyển cảnh đầu→cuối) | chỉ start → I2V. Keyframe ĐÃ chứa
        //   nhân vật nên KHÔNG cần thêm ref. Không có keyframe → ref (file) + nhân vật → R2V; else T2V.
        //   videoModelKey: model per-project (Veo) ghi đè abra; rỗng → Omni Flash mặc định (mọi endpoint).
        const videoModelKey = (0, flow_api_js_1.resolveVideoModelKey)(videoModel) || undefined;
        const startId = startImage ? (await resolveRefImageIds(ctx, [startImage], project))[0] || "" : "";
        const endId = endImage ? (await resolveRefImageIds(ctx, [endImage], project))[0] || "" : "";
        if (startId && endId) {
            dbg("submitVideo(omni FL):", startId.slice(0, 8), "→", endId.slice(0, 8), "| dur", durSec, "| model", videoModelKey || "abra", "| project", project);
            mediaId = await (0, flow_api_js_1.apiSubmitVideoOmni)(ctx, project, prompt, { durSec, aspect, startImageMediaId: startId, endImageMediaId: endId, videoModelKey });
        }
        else if (startId) {
            dbg("submitVideo(omni I2V):", startId.slice(0, 8), "| dur", durSec, "| model", videoModelKey || "abra", "| project", project);
            mediaId = await (0, flow_api_js_1.apiSubmitVideoOmni)(ctx, project, prompt, { durSec, aspect, startImageMediaId: startId, videoModelKey });
        }
        else {
            const refImageMediaIds = [
                ...await resolveRefImageIds(ctx, refs || [], project),
                ...resolveCharRefImages(charNames || [], project),
            ];
            dbg("submitVideo(omni R2V/T2V): refs", (refs || []).length, "| chars", (charNames || []).length, "→ refImages", refImageMediaIds.length, "| dur", durSec, "| model", videoModelKey || "abra", "| project", project);
            mediaId = await (0, flow_api_js_1.apiSubmitVideoOmni)(ctx, project, prompt, { durSec, aspect, refImageMediaIds, videoModelKey });
        }
    }
    const opId = "vid-" + Date.now();
    c.lastVideo = { opId, mediaId, projectId: project };
    dbg("submitVideo: queued media_id=", mediaId, "engine", effectiveEngine);
    return { operationId: opId };
}
let _vidPollN = 0;
async function latestVideoUrl(c) {
    const evs = await c.cdp.drain();
    const prefs = []; // clip trên CDN nội dung Flow (chắc chắn là clip sinh ra)
    const falls = []; // video-ish khác (không phải banner/asset) — phương án 2
    const consider = (u, isVideoMime) => {
        if (!u)
            return;
        if (VID_ASSET_DENY.test(u) || VID_DENY.test(u))
            return; // loại banner/asset/thumbnail
        if (!isVideoMime && !VID_URL_RE.test(u))
            return; // phải là .mp4/.webm hoặc mime video/*
        (VID_CLIP_HOST.test(u) ? prefs : falls).push(u); // ƯU TIÊN host clip thật
    };
    for (const e of evs) {
        if (e.ts < c.vidSince)
            continue;
        if (e.method === "Network.responseReceived") {
            const r = e.params?.response || {};
            consider(r.url || "", /^video\//i.test(r.mimeType || ""));
        }
        else if (e.method === "Network.requestWillBeSent") {
            consider(e.params?.request?.url || "", false);
        }
    }
    const url = prefs.length ? prefs[prefs.length - 1] : (falls.length ? falls[falls.length - 1] : null);
    if (DEBUG && (++_vidPollN % 4 === 0 || url)) {
        dbg("vid poll:", evs.length, "event,", prefs.length + falls.length, "video-ish;", url ? `→ CLIP${prefs.length ? "(host)" : "(fallback)"}: ` + url.slice(0, 90) : "chưa thấy clip");
    }
    return url;
}
async function pollResult(operationId, accountId = exports.DEFAULT_ACCOUNT) {
    const c = ctxFor(accountId);
    if (operationId.startsWith("replay-") || operationId.startsWith("replayvid-")) {
        if (c.lastReplay && c.lastReplay.opId === operationId)
            return { status: "done", url: c.lastReplay.mediaUrl };
        return { status: "failed" };
    }
    if (!c.cdp)
        return { status: "pending" };
    if (operationId.startsWith("vid-")) {
        // Ưu tiên POLL API: batchCheckAsyncVideoGenerationStatus theo media_id (chuẩn, không phụ thuộc UI).
        const lv = c.lastVideo;
        if (lv && lv.opId === operationId && lv.mediaId) {
            // P2: poll qua flow_api. URL video KHÔNG nằm trong response batchCheck → lấy qua tRPC redirect
            // (apiVideoUrl); downloadAsset (loadViaCdp) tự follow 307 + gửi cookie phiên Chrome.
            const status = await (0, flow_api_js_1.apiPollVideo)(apiCtx(c), lv.projectId, lv.mediaId).catch((e) => {
                dbg("vid poll lỗi (coi như pending):", e instanceof Error ? e.message : String(e));
                return "active";
            });
            if (DEBUG)
                dbg("vid status:", status);
            if (status === "failed")
                return { status: "failed" };
            if (status === "successful")
                return { status: "done", url: (0, flow_api_js_1.apiVideoUrl)(lv.mediaId) };
            return { status: "pending" };
        }
        // Fallback (không có media_id): sniff network bắt .mp4 như cũ.
        await evalJs(c, session_js_1.JS_VIDEO_NUDGE).catch(() => undefined);
        const url = await latestVideoUrl(c);
        if (url) {
            await evalJs(c, `try{clearInterval(window.__revoApproveIv);}catch(e){}`).catch(() => undefined);
            return { status: "done", url };
        }
        return { status: "pending" };
    }
    const status = await evalJs(c, session_js_1.JS_POLL).catch(() => "pending");
    if (status === "done")
        return { status: "done", url: "inpage://result" };
    if (status === "failed")
        return { status: "failed" };
    return { status: "pending" };
}
/** Tải URL ảnh/clip qua TẦNG MẠNG của Chrome (CDP) — KHÔNG dính CORS (ảnh nằm trên
 *  googleusercontent, khác origin labs.google nên fetch-in-page bị chặn). Dùng cookie phiên Chrome. */
async function loadViaCdp(c, url) {
    try {
        const ft = await c.cdp.send("Page.getFrameTree");
        const frameId = ft?.frameTree?.frame?.id;
        const res = await c.cdp.send("Network.loadNetworkResource", {
            frameId, url, options: { disableCache: true, includeCredentials: true },
        });
        const r = res?.resource;
        if (!r || !r.success || !r.stream) {
            dbg("loadNetworkResource fail:", r?.netErrorName || r?.httpStatusCode);
            return null;
        }
        const chunks = [];
        for (;;) {
            const io = await c.cdp.send("IO.read", { handle: r.stream, size: 1 << 20 });
            if (io && io.data)
                chunks.push(Buffer.from(io.data, io.base64Encoded ? "base64" : "utf-8"));
            if (!io || io.eof)
                break;
        }
        await c.cdp.send("IO.close", { handle: r.stream }).catch(() => undefined);
        const headers = r.headers || {};
        const ct = headers["content-type"] || headers["Content-Type"] || "application/octet-stream";
        const buf = Buffer.concat(chunks);
        if (!buf.length)
            return null;
        return { base64: buf.toString("base64"), contentType: String(ct).split(";")[0] };
    }
    catch (e) {
        dbg("loadViaCdp lỗi:", e);
        return null;
    }
}
/** Ghi nhớ mediaId↔bytes ảnh (nếu url này là ảnh vừa tạo có mediaId) → video tham chiếu lại được.
 *  Ghi vào CẢ cache cũ (mediaByHash, dùng cho fallback recipe) lẫn flow-assets mới (findImageBySha →
 *  resolveMediaRefs cho path API). sha256 chỉ biết SAU khi tải bytes (apiGenerateImage chưa có sha). */
function cacheMediaIfKnown(c, url, base64) {
    const lr = c.lastReplay;
    if (lr && lr.mediaId && lr.mediaUrl === url) {
        ensureMediaCacheLoaded();
        try {
            mediaByHash.set(hashB64(base64), { mediaId: lr.mediaId, handle: lr.handle || "", projectId: lr.projectId || "" });
            persistMediaCache();
        }
        catch { /* ignore */ }
        if (lr.projectId) {
            try {
                (0, flow_api_js_1.recordImage)(lr.projectId, { mediaId: lr.mediaId, workflowId: "", sha256: (0, flow_api_js_1.sha256B64)(base64), createdAt: Date.now() });
            }
            catch { /* ignore */ }
        }
    }
}
async function downloadAsset(url, accountId = exports.DEFAULT_ACCOUNT) {
    const c = ctxFor(accountId);
    if (!c.cdp)
        throw new session_js_1.FlowError("FLOW_BRIDGE_UNAVAILABLE", "Chrome chưa sẵn sàng để tải asset.");
    if (url && url.startsWith("inpage://")) {
        const dataUrl = await evalJs(c, session_js_1.JS_READ_DATA);
        const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl || "");
        if (!m)
            throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Chưa lấy được dữ liệu asset từ trang Flow.");
        return { contentType: m[1] || "image/png", base64: m[2] };
    }
    // URL https (fifeUrl/googleusercontent) → tải qua CDP (không CORS).
    const viaCdp = await loadViaCdp(c, url);
    if (viaCdp && viaCdp.base64) {
        cacheMediaIfKnown(c, url, viaCdp.base64);
        return viaCdp;
    }
    // dự phòng: fetch-in-page no-cors có thể vẫn lấy được vài CDN cho phép
    const js = `(async()=>{try{const r=await fetch(${JSON.stringify(url)},{credentials:'include'});const b=await r.blob();return await new Promise(res=>{const fr=new FileReader();fr.onloadend=()=>res(fr.result);fr.readAsDataURL(b);});}catch(e){return '';}})()`;
    const dataUrl = await evalJs(c, js).catch(() => "");
    const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl || "");
    if (!m)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Chưa tải được ảnh kết quả từ Flow (CORS/redirect). url=${url.slice(0, 80)}`);
    cacheMediaIfKnown(c, url, m[2]);
    return { contentType: m[1] || "application/octet-stream", base64: m[2] };
}
// ── P0/P3: tiện ích fetch-direct (self-test token+credits, tạo nhân vật = entity) ──
/** Self-test P0: lấy token sạch (auth/session) + số dư credits → xác nhận fetch-direct hoạt động. */
async function flowApiSelfTest(accountId = exports.DEFAULT_ACCOUNT) {
    try {
        const c = await ensureCdp(accountId, false);
        await ensureLoggedIn(c);
        const ctx = apiCtx(c);
        await (0, flow_api_js_1.getAccessToken)(ctx, true); // ép lấy token tươi (bỏ cache)
        const cr = await (0, flow_api_js_1.apiCredits)(ctx);
        return { ok: true, email: (0, flow_api_js_1.cachedEmail)(accountId), credits: cr.credits, tier: cr.tier };
    }
    catch (e) {
        return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
}
/** P3: tạo NHÂN VẬT = entity Flow: createEntity → sinh ảnh chân dung DƯỚI entity → đặt tên + gắn ảnh
 *  (workflowId). Persist vào flow-assets (entityId + ảnh) để video R2V (P4) resolve tên→entityId. */
async function createCharacterEntity(name, prompt, aspect = "1:1", accountId = exports.DEFAULT_ACCOUNT, projectKey = "") {
    const c = await ensureCdp(accountId, false);
    await ensureLoggedIn(c);
    await ensureMinimized(c);
    const project = await ensureFlowProject(c, projectKey) || (await readAuth(c)).project;
    if (!project)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Không xác định được Flow project để tạo nhân vật.");
    await syncRecaptcha(c).catch(() => null); // siteKey reCAPTCHA cho ảnh chân dung (IMAGE_GENERATION)
    const ctx = apiCtx(c);
    const entityId = await (0, flow_api_js_1.apiCreateEntity)(ctx, project);
    const img = await (0, flow_api_js_1.apiGenerateImage)(ctx, project, prompt, aspect, { entityId });
    const displayName = name || "Character";
    await (0, flow_api_js_1.apiUpdateEntity)(ctx, project, entityId, displayName, img.workflowId);
    (0, flow_api_js_1.recordImage)(project, { mediaId: img.mediaId, workflowId: img.workflowId, prompt, createdAt: Date.now() });
    // imageMediaId: ảnh chân dung nhân vật → R2V Omni (referenceImages) tra theo tên (resolveCharRefImages).
    (0, flow_api_js_1.recordEntity)(project, { entityId, name: displayName, normName: (0, flow_api_js_1.normName)(displayName), workflowId: img.workflowId, imageMediaId: img.mediaId });
    dbg("createCharacterEntity:", { entityId, mediaId: img.mediaId, name: displayName });
    return { entityId, mediaId: img.mediaId, fifeUrl: img.fifeUrl };
}
// ── Học recipe qua CDP (chế độ Chrome thật): mở Chrome HIỆN, chép prompt mẫu để user tự dán + tạo 1
//    mẫu (ảnh/clip) trong Flow; app CHỈ nghe Network (KHÔNG đụng DOM → không crash) để bắt đúng request
//    (giữ tạm cho fallback recipe; gỡ ở P5 khi fetch-direct ổn định).
//    tạo media → dựng recipe (templatize prompt, xoá reCAPTCHA token nhạy cảm) lưu dùng lại. ──
const LEARN_SAMPLE = {
    character: "a friendly young woman, short black hair, plain grey t-shirt, neutral studio background",
    image: "a single red apple on a white table, soft studio light",
    video: "a calm ocean wave at sunset, gentle camera motion",
};
// Endpoint analytics/log — KHÔNG phải tạo media (hay bắt nhầm vì body chứa text gõ vào).
const DENY_URL = /(batchLogFrontendEvents|clearcut|play\.google|gen_204|jserror|\/log\b|analytics|csi\?|metric)/i;
// Headers KHÔNG gửi lại nguyên si khi replay (volatile / net stack tự set; Authorization đọc tươi).
const SKIP_HEADERS = /^(content-length|host|connection|accept-encoding|cookie|authorization|:.*)$/i;
/** Thay mọi recaptchaContext.token (dùng-1-lần) bằng placeholder để bơm token tươi lúc replay. */
function sanitizeRecaptcha(body) {
    try {
        const obj = JSON.parse(body);
        const walk = (o) => {
            if (!o || typeof o !== "object")
                return;
            if (o.recaptchaContext && typeof o.recaptchaContext === "object")
                o.recaptchaContext.token = (0, recipes_js_1.recaptchaToken)();
            for (const k of Object.keys(o))
                walk(o[k]);
        };
        walk(obj);
        return JSON.stringify(obj);
    }
    catch {
        return body.replace(/("recaptchaContext"\s*:\s*\{[^}]*?"token"\s*:\s*")([^"]+)(")/g, (_m, a, _t, c) => a + (0, recipes_js_1.recaptchaToken)() + c);
    }
}
/** Các biến thể mã hoá của prompt mẫu có thể xuất hiện trong body request (mỏ neo nhận diện). */
function promptVariants(p) {
    const out = [p, JSON.stringify(p).slice(1, -1), encodeURIComponent(p), p.replace(/ /g, "+")];
    return [...new Set(out.filter(Boolean))];
}
/** Lấy postData đầy đủ của 1 request (Network.getRequestPostData khi body bị truncate). */
async function fullPostData(c, requestId, rec, vs) {
    if (rec.postData && vs.some((v) => rec.postData.includes(v)))
        return rec.postData;
    try {
        const r = await c.cdp.send("Network.getRequestPostData", { requestId });
        if (r?.postData)
            return r.postData;
    }
    catch { /* ignore */ }
    return rec.postData || "";
}
// Endpoint tạo VIDEO (Veo) — bắt theo URL này dù prompt không khớp (để vẫn học được khi user đổi prompt).
const VIDEO_URL_RE = /streamChat|flowCreationAgent|batchGenerateVideos|generateVideo/i;
// JS đọc prompt user ĐANG gõ trên trang (textarea/contenteditable lớn nhất) → dùng làm mỏ neo thật, KHÔNG
// bắt user phải dán đúng sample. Đọc nhiều lần trong lúc chờ vì ô bị xoá sau khi Generate.
const JS_READ_PROMPT_INPUT = `(()=>{try{
  const isVis=el=>{try{const r=el.getBoundingClientRect();return r.width>40&&r.height>10;}catch(e){return false;}};
  const ins=[...document.querySelectorAll('textarea,[contenteditable="true"],input[type=text]')].filter(isVis);
  let best=''; for(const el of ins){const v=((el.value!=null?el.value:el.textContent)||'');if(v.trim().length>best.length)best=v.trim();}
  return best;
}catch(e){return '';}})()`;
/** Dựng biến thể mã hoá cho NHIỀU mỏ neo (sample + prompt user gõ), bỏ chuỗi quá ngắn (chống khớp bừa). */
function anchorVariants(anchors) {
    const out = [];
    for (const a of anchors)
        if (a)
            out.push(...promptVariants(a));
    return [...new Set(out.filter((s) => s && s.length >= 8))];
}
/** Quét các request đã gom → dựng recipe. Khớp body theo bất kỳ mỏ neo nào (sample HOẶC prompt user gõ).
 *  Video: nếu thấy URL streamChat mà chưa khớp mỏ neo → log body để chẩn đoán (gửi để chốt). */
async function harvestFrom(c, kind, vs, reqs, seen) {
    let videoSeen = null;
    for (const [id, rec] of reqs) {
        if ((rec.method || "GET").toUpperCase() !== "POST")
            continue;
        if (DENY_URL.test(rec.url || ""))
            continue;
        const body = await fullPostData(c, id, rec, vs);
        const shortUrl = (rec.url || "").split("?")[0];
        const hit = body ? vs.find((v) => body.includes(v)) : undefined;
        if (DEBUG && !seen.has(id)) {
            seen.add(id);
            dbg("POST thấy:", shortUrl, "| bodyLen=", body.length, "| khớp-prompt=", !!hit, "| là-video-url=", VIDEO_URL_RE.test(rec.url || ""));
        }
        if (!body)
            continue;
        if (hit) {
            if (kind === "video" && !VIDEO_URL_RE.test(rec.url || ""))
                continue;
            if (kind !== "video" && VIDEO_URL_RE.test(rec.url || ""))
                continue;
            let bodyTemplate = sanitizeRecaptcha(body.split(hit).join((0, recipes_js_1.promptToken)()));
            const headers = {};
            for (const [k, v] of Object.entries(rec.headers || {}))
                if (!SKIP_HEADERS.test(k))
                    headers[k] = String(v);
            return {
                kind, method: "POST", url: shortUrl, headers,
                bodyTemplate, promptToken: (0, recipes_js_1.promptToken)(),
                resultKind: kind === "video" ? "operation" : "media",
                learnedAt: Date.now(), sample: { status: 0, bodyHead: body.slice(0, 300) },
            };
        }
        if (kind === "video" && VIDEO_URL_RE.test(rec.url || "") && !videoSeen)
            videoSeen = { url: shortUrl, body };
    }
    if (videoSeen) {
        // Thấy endpoint video (streamChat) — KHÔNG cần khớp prompt: templatize theo CẤU TRÚC đã biết
        // (userMessage.userPrompt.parts[].text → token; xoá recaptcha token). buildVideoBody sẽ dựng lại
        // userMessage (parts + mediaReferences) từ refs nên nội dung ref cũ trong template không quan trọng.
        let tmpl = sanitizeRecaptcha(videoSeen.body);
        try {
            const o = JSON.parse(tmpl);
            const parts = o?.userMessage?.userPrompt?.parts;
            if (Array.isArray(parts)) {
                for (const p of parts)
                    if (p && typeof p.text === "string")
                        p.text = (0, recipes_js_1.promptToken)();
                tmpl = JSON.stringify(o);
            }
        }
        catch { /* giữ nguyên nếu parse lỗi */ }
        try {
            (0, node_fs_1.writeFileSync)((0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-video-capture.json"), sanitizeRecaptcha(videoSeen.body), "utf-8");
        }
        catch { /* ignore */ }
        dbg("manual-learn: ĐÃ HỌC video (streamChat)", videoSeen.url, "→ lưu recipe + dump flow-video-capture.json");
        const headers = {};
        // (headers của request video lấy lại từ reqs nếu cần — streamChat dùng default, đọc tươi auth/recaptcha)
        return {
            kind: "video", method: "POST", url: videoSeen.url, headers,
            bodyTemplate: tmpl, promptToken: (0, recipes_js_1.promptToken)(), resultKind: "operation",
            learnedAt: Date.now(), sample: { status: 0, bodyHead: tmpl.slice(0, 300) },
        };
    }
    return null;
}
async function learnFlowManual(kind = "image", accountId = exports.DEFAULT_ACCOUNT) {
    const promptSample = `${LEARN_SAMPLE[kind]} revolearn${Date.now()}`;
    try {
        const c = await ensureCdp(accountId, true);
        await setMinimized(c, false);
        await c.cdp.send("Page.navigate", { url: FLOW_URL }).catch(() => undefined);
        await sleep(1500);
        await ensureLoggedIn(c);
        // cài hook bắt Authorization + reCAPTCHA (siteKey+action) cho trang hiện tại (addScriptOnNewDocument
        // đã cài cho lần nạp sau; eval thêm cho trang đang mở).
        await evalJs(c, replay_js_1.JS_AUTH_HOOK).catch(() => undefined);
        await evalJs(c, replay_js_1.JS_RECAPTCHA_HOOK).catch(() => undefined);
        electron_1.clipboard.writeText(promptSample);
        // KHÔNG xoá recipe cũ ở đây: nếu lần học này thất bại (user đóng sớm / không tạo mẫu) thì recipe
        // đang chạy tốt vẫn còn. Học THÀNH CÔNG sẽ saveRecipe (ghi đè) ở cuối — đủ để cập nhật.
        await c.cdp.drain(); // bỏ event cũ
        dbg("manual-learn:", kind, "— gõ/ dán prompt (bất kỳ) + (video: đính 2 ảnh) + Generate. App tự đọc prompt bạn gõ.");
        // Mỏ neo = sample CHÉP sẵn + MỌI prompt user thực sự gõ trên trang (đọc nhiều lần vì ô bị xoá sau Generate).
        const anchors = new Set([promptSample]);
        const reqs = new Map();
        const seen = new Set();
        let recipe = null;
        const end = Date.now() + (kind === "video" ? 300000 : 180000);
        while (Date.now() < end && !recipe) {
            await sleep(1200);
            // đọc prompt đang gõ → thêm mỏ neo thật (kể cả khi user đổi prompt khác sample)
            const typed = await evalJs(c, JS_READ_PROMPT_INPUT).catch(() => "");
            if (typed && typed.length >= 8 && !anchors.has(typed)) {
                anchors.add(typed);
                dbg("manual-learn: đọc prompt user gõ:", typed.slice(0, 60));
            }
            const evs = await c.cdp.drain(); // gom dần (đệm event của CdpClient có giới hạn)
            for (const e of evs) {
                if (e.method === "Network.requestWillBeSent") {
                    const r = e.params?.request || {};
                    reqs.set(e.params.requestId, { url: r.url || "", method: r.method || "GET", headers: r.headers || {}, postData: r.postData });
                }
            }
            recipe = await harvestFrom(c, kind, anchorVariants([...anchors]), reqs, seen);
        }
        // VIDEO: dump MỌI POST (không phải analytics) + response → bắt endpoint UPLOAD ảnh (lấy mediaId+handle
        // mà agent chấp nhận) bên cạnh streamChat. Gửi mình flow-video-debug.json để chốt bước upload.
        if (kind === "video") {
            await sleep(800);
            for (const e of (await c.cdp.drain())) {
                if (e.method === "Network.requestWillBeSent") {
                    const r = e.params?.request || {};
                    reqs.set(e.params.requestId, { url: r.url || "", method: r.method || "GET", headers: r.headers || {}, postData: r.postData });
                }
            }
            const dump = [];
            for (const [id, rec] of reqs) {
                if ((rec.method || "GET").toUpperCase() !== "POST" || DENY_URL.test(rec.url || ""))
                    continue;
                const post = await fullPostData(c, id, rec, []);
                let resp = "";
                try {
                    const r = await c.cdp.send("Network.getResponseBody", { requestId: id });
                    if (r)
                        resp = (r.base64Encoded ? Buffer.from(r.body, "base64").toString("utf-8") : (r.body || "")).slice(0, 1500);
                }
                catch { /* response có thể đã bị thu hồi */ }
                dump.push({ url: (rec.url || "").split("?")[0], postHead: sanitizeRecaptcha(post || "").slice(0, 1500), respHead: resp });
            }
            try {
                (0, node_fs_1.writeFileSync)((0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-video-debug.json"), JSON.stringify(dump, null, 2), "utf-8");
            }
            catch { /* ignore */ }
            dbg("manual-learn: dump", dump.length, "POST → flow-video-debug.json (xem endpoint upload + streamChat)");
        }
        // học action + siteKey reCAPTCHA thật (trang đã gọi grecaptcha.execute khi user Generate).
        const rc = await evalJs(c, replay_js_1.JS_READ_RC).catch(() => null);
        if (rc && rc.siteKey)
            (0, recipes_js_1.saveRecaptchaCfg)({ siteKey: rc.siteKey, action: rc.action || "" });
        if (recipe) {
            if (rc && rc.action)
                recipe.recaptchaAction = rc.action;
            (0, recipes_js_1.saveRecipe)(recipe);
            dbg("manual-learn ĐÃ HỌC", recipe.kind, recipe.url, "action=", recipe.recaptchaAction || "(none)");
        }
        if (!SHOW_WINDOW)
            await setMinimized(c, true);
        return {
            ok: true, learned: !!recipe, sample: promptSample,
            reason: recipe ? undefined
                : (kind === "video"
                    ? "Hết giờ — chưa bắt được request video. Bật FLOW_DEBUG=1 xem log 'POST thấy' / 'THẤY endpoint video' rồi gửi mình (có thể Flow biến đổi prompt). Đảm bảo đã gõ prompt + đính 2 ảnh + Generate trong CÙNG cửa sổ Flow vừa mở."
                    : "Hết giờ — chưa bắt được request tạo (đã gõ prompt + Generate trong cửa sổ Flow vừa mở chưa?)."),
        };
    }
    catch (e) {
        return { ok: false, learned: false, sample: promptSample, reason: e instanceof Error ? e.message : String(e) };
    }
}
async function learnFlow(kind = "image", accountId = exports.DEFAULT_ACCOUNT) {
    const r = await learnFlowManual(kind, accountId);
    return { ok: r.ok, learned: r.learned, reason: r.reason };
}
function flowRecipeStatus() {
    return { image: !!(0, recipes_js_1.getRecipe)("image"), video: !!(0, recipes_js_1.getRecipe)("video"), character: !!(0, recipes_js_1.getRecipe)("character") };
}
function forgetFlowRecipes() { (0, recipes_js_1.clearRecipe)(); }
function disposeFlow() {
    for (const c of ctxs.values()) {
        void closeChrome(c);
    }
}
