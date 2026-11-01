"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.JS_VIDEO_NUDGE = exports.JS_READ_DATA = exports.JS_POLL = exports.JS_HAS_CREATE_INPUT = exports.JS_READ_EMAIL = exports.JS_IS_LOGGED_IN = exports.FlowError = exports.DEFAULT_ACCOUNT = void 0;
exports.getStatus = getStatus;
exports.loginExternal = loginExternal;
exports.loginViaChrome = loginViaChrome;
exports.logout = logout;
exports.jsEnterProject = jsEnterProject;
exports.mimeOf = mimeOf;
exports.readRefs = readRefs;
exports.jsAttachIngredients = jsAttachIngredients;
exports.jsSelectModel = jsSelectModel;
exports.jsListControls = jsListControls;
exports.jsStartGeneration = jsStartGeneration;
exports.submitImage = submitImage;
exports.submitVideo = submitVideo;
exports.pollResult = pollResult;
exports.downloadAsset = downloadAsset;
exports.learnFlow = learnFlow;
exports.learnFlowManual = learnFlowManual;
exports.flowRecipeStatus = flowRecipeStatus;
exports.forgetFlowRecipes = forgetFlowRecipes;
exports.disposeFlow = disposeFlow;
/**
 * Google Flow session controller (labs.google/fx/tools/flow) — tạo ẢNH/VIDEO bằng tài khoản Google
 * của user, KHÔNG API key. Viết cho bản REDESIGN 2026 (workspace theo PROJECT: sidebar Nhân vật /
 * Cảnh / Công cụ + panel tạo kiểu chat "Bạn muốn tạo gì?" + chọn model Nano Banana 2 / Veo).
 *
 * ĐA TÀI KHOẢN (2026-06): mỗi tài khoản Flow = 1 partition Electron riêng
 * `persist:google-flow:<accountId>` (accountId "default" = partition cũ `persist:google-flow`, giữ
 * tương thích người dùng đang đăng nhập). Mọi STATE phiên (cửa sổ, token bắt được, sniff video,
 * capture/replay) tách theo accountId trong `accounts` map ⇒ backend xoay vòng tài khoản khi 1 cái
 * hết quota NGÀY. RECIPE (endpoint/body template/reCAPTCHA) DÙNG CHUNG mọi tài khoản vì là của CÙNG
 * web app Flow — chỉ token/projectId là khác (bắt tươi theo từng cửa sổ).
 *
 * Triết lý: "đăng nhập xong là dùng được". Cách làm:
 *   1. ĐĂNG NHẬP: mở trang Flow trong BrowserWindow (partition riêng). User đăng nhập Google ngay
 *      trên trang → cookie tự lưu.
 *   2. ĐỒNG BỘ NHÂN VẬT ↔ CẢNH: backend khoá ảnh nhân vật (ingredient) một lần, rồi với MỖI cảnh
 *      gửi kèm `refs` = đường dẫn ảnh nhân vật. Ở đây ta ĐÍNH ảnh đó vào ô tạo (như "Thành phần"/
 *      ingredient) trước khi bấm tạo ⇒ nhân vật nhất quán mọi cảnh.
 *   3. TẠO ẢNH/VIDEO: điều khiển giao diện thật qua executeJavaScript: đảm bảo đang ở trong 1 project
 *      → đính ingredient (nếu có) → chọn model → gõ prompt → bấm Generate → quan sát DOM lấy kết quả.
 *
 * An toàn: KHÔNG dò được ô tạo / chưa đăng nhập → ném FLOW_* để backend rơi về placeholder (pipeline
 * không chết). UI Flow hay đổi → cho phép override selector qua env và bật FLOW_DEBUG=1 để hiện cửa sổ
 * + log từng bước hầu chỉnh heuristic. Đây là tự động hoá website không chính thức (có rủi ro tài khoản).
 */
const electron_1 = require("electron");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const capture_js_1 = require("./capture.js");
const recipes_js_1 = require("./recipes.js");
const replay_js_1 = require("./replay.js");
const chrome_import_js_1 = require("./chrome_import.js");
exports.DEFAULT_ACCOUNT = "default";
const PARTITION_BASE = "persist:google-flow";
const ORIGIN = "https://labs.google";
const FLOW_URL = `${ORIGIN}/fx/tools/flow`;
const DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";
/** Partition Electron theo accountId. "default" = partition gốc (tương thích bản 1-tài-khoản cũ).
 *  Dùng dấu '-' (không phải ':' thứ 2) để tên partition sạch: persist:google-flow-<id>. */
function partitionFor(accountId) {
    if (!accountId || accountId === exports.DEFAULT_ACCOUNT)
        return PARTITION_BASE;
    const safe = accountId.replace(/[^a-zA-Z0-9_-]/g, "");
    return `${PARTITION_BASE}-${safe}`;
}
// Selector ép buộc (tùy chọn) — để trống thì dùng heuristic tự dò.
const SEL_PROMPT = process.env.FLOW_SEL_PROMPT || "";
const SEL_GENERATE = process.env.FLOW_SEL_GENERATE || "";
const SEL_UPLOAD = process.env.FLOW_SEL_UPLOAD || ""; // input[type=file] cho ingredient
const SEL_NEWPROJECT = process.env.FLOW_SEL_NEWPROJECT || "";
// FLOW_DEBUG: chỉ bật LOG chi tiết (KHÔNG hiện cửa sổ — để khỏi chen ngang khi bạn đang làm việc khác).
const DEBUG = process.env.FLOW_DEBUG === "1" || process.env.FLOW_DEBUG === "true";
// FLOW_SHOW: ép HIỆN cửa sổ Flow (chỉ khi muốn tận mắt xem nó thao tác). Mặc định ẩn hoàn toàn.
const SHOW_WINDOW = process.env.FLOW_SHOW === "1" || process.env.FLOW_SHOW === "true";
class FlowError extends Error {
    constructor(code, message) { super(message); this.code = code; }
}
exports.FlowError = FlowError;
const accounts = new Map();
function ctxFor(accountId) {
    const id = accountId || exports.DEFAULT_ACCOUNT;
    let c = accounts.get(id);
    if (!c) {
        c = {
            accountId: id, win: null, capturedAuth: "", capturedProject: "", authCaptureOn: false,
            vidHits: [], vidWatchSince: 0, vidWatchWc: null, vidListener: null,
            activeCapture: null, activeCaptureKind: "image", lastReplay: null,
        };
        accounts.set(id, c);
    }
    return c;
}
const VID_URL_RE = /\.(mp4|webm)(\?|$)/i;
// loại thumbnail/poster/sprite (không phải clip thật)
const VID_DENY = /(thumb|poster|sprite|preview_|\.jpg|\.jpeg|\.png|\.webp|\.gif)/i;
function dbg(...a) { if (DEBUG)
    console.log("[Flow]", ...a); }
function ses(accountId) {
    const s = electron_1.session.fromPartition(partitionFor(accountId));
    try {
        s.setUserAgent(DEFAULT_UA);
    }
    catch { /* ignore */ }
    return s;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
// ── bắt Authorization + projectId TƯƠI từ chính request của trang (per-account) ──
function setupAuthCapture(c) {
    if (c.authCaptureOn)
        return;
    c.authCaptureOn = true;
    try {
        ses(c.accountId).webRequest.onSendHeaders({ urls: ["https://*.googleapis.com/*", "https://aisandbox-pa.googleapis.com/*"] }, (d) => {
            const h = d.requestHeaders || {};
            const a = h["Authorization"] || h["authorization"];
            if (a)
                c.capturedAuth = a;
            const m = (d.url || "").match(/\/projects\/([0-9a-fA-F-]{36})/);
            if (m)
                c.capturedProject = m[1];
        });
    }
    catch { /* ignore */ }
}
/** Tạo/đảm bảo cửa sổ Flow đã nạp trang. `visible` = bước cần user thao tác (đăng nhập/học). */
async function ensureWindow(accountId, visible = false) {
    const c = ctxFor(accountId);
    const show = visible || SHOW_WINDOW;
    if (c.win && !c.win.isDestroyed()) {
        if (show)
            c.win.show();
        return c.win;
    }
    const win = new electron_1.BrowserWindow({
        show, width: 1360, height: 900,
        skipTaskbar: !show, // ẩn khỏi taskbar khi chạy nền
        webPreferences: {
            partition: partitionFor(accountId), sandbox: true, contextIsolation: true,
            backgroundThrottling: false, // cửa sổ ẩn vẫn chạy JS (replay) bình thường
        },
    });
    c.win = win;
    win.on("closed", () => { if (c.win === win)
        c.win = null; });
    try {
        win.webContents.setUserAgent(DEFAULT_UA);
    }
    catch { /* ignore */ }
    setupAuthCapture(c); // bắt token ngay từ những request đầu tiên của trang
    try {
        await win.loadURL(FLOW_URL);
    }
    catch { /* redirect/treo nhẹ — bỏ qua */ }
    return win;
}
async function exec(accountId, code) {
    const win = await ensureWindow(accountId, false);
    return win.webContents.executeJavaScript(code, true);
}
async function waitFor(fn, timeoutMs, intervalMs = 1500) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        try {
            if (await fn())
                return true;
        }
        catch { /* tiếp */ }
        await sleep(intervalMs);
    }
    return false;
}
// ── theo dõi network bắt URL clip Veo (kết quả ASYNC) — per-account ──
function makeVidListener(c) {
    return (_e, method, params) => {
        try {
            if (method === "Network.responseReceived") {
                const r = params.response || {};
                const url = r.url || "";
                const mime = r.mimeType || "";
                if ((/^video\//i.test(mime) || (VID_URL_RE.test(url) && !VID_DENY.test(url))) && !VID_DENY.test(url)) {
                    c.vidHits.push({ url, ts: Date.now(), mime });
                    dbg("video URL nhìn thấy:", mime || "?", url.slice(0, 160));
                }
            }
            else if (method === "Network.requestWillBeSent") {
                const u = params.request?.url || "";
                if (VID_URL_RE.test(u) && !VID_DENY.test(u)) {
                    c.vidHits.push({ url: u, ts: Date.now() });
                    dbg("video req:", u.slice(0, 160));
                }
            }
        }
        catch { /* ignore */ }
    };
}
/** Bật sniff network bắt clip (gọi NGAY trước khi submit video). Reset mốc thời gian + danh sách. */
async function startVideoWatch(accountId) {
    const c = ctxFor(accountId);
    const win = await ensureWindow(accountId, false);
    const wc = win.webContents;
    c.vidWatchSince = Date.now();
    c.vidHits = [];
    if (c.vidWatchWc === wc)
        return; // đã gắn cho đúng cửa sổ này
    stopVideoWatch(accountId); // đổi cửa sổ → gỡ cái cũ
    try {
        if (!wc.debugger.isAttached())
            wc.debugger.attach("1.3");
        c.vidListener = makeVidListener(c);
        wc.debugger.on("message", c.vidListener);
        wc.debugger.sendCommand("Network.enable");
        c.vidWatchWc = wc;
        dbg("video-watch: đã gắn sniff network");
    }
    catch (e) {
        dbg("video-watch attach lỗi (DevTools đang mở?):", e);
    }
}
/** URL clip mới nhất bắt được SAU lúc submit (null nếu chưa có). */
function latestVideoUrl(accountId) {
    const c = ctxFor(accountId);
    const hits = c.vidHits.filter((h) => h.ts >= c.vidWatchSince);
    return hits.length ? hits[hits.length - 1].url : null;
}
function stopVideoWatch(accountId) {
    const c = ctxFor(accountId);
    try {
        if (c.vidWatchWc) {
            if (c.vidListener)
                c.vidWatchWc.debugger.off("message", c.vidListener);
            if (c.vidWatchWc.debugger.isAttached())
                c.vidWatchWc.debugger.detach();
        }
    }
    catch { /* ignore */ }
    c.vidWatchWc = null;
    c.vidListener = null;
}
// ───────────────────────────── đăng nhập ─────────────────────────────
// LƯU Ý: chỉ dựa DOM nên KHÔNG chắc chắn — luồng Chrome thật (chrome_flow.ts) xác thực bằng
// COOKIE phiên Google qua CDP (đáng tin hơn). Ở đây yêu cầu dấu hiệu tài khoản THẬT (menu/avatar
// Google hoặc email hiển thị), KHÔNG coi "có ô textarea demo" = đã đăng nhập (trang Flow công khai
// chưa đăng nhập vẫn có ô nhập demo → trước đây bị nhận nhầm là đã đăng nhập).
exports.JS_IS_LOGGED_IN = `(()=>{try{
  const href=location.href||'';
  if(/accounts\\.google\\.com|ServiceLogin|\\/signin/i.test(href)) return false;
  if(!/labs\\.google/i.test(href)) return false;
  if(document.querySelector('a[href*="SignOutOptions"],a[href*="accounts.google.com/SignOut"],[aria-label*="Google Account"],[aria-label*="Tài khoản Google"]')) return true;
  const RE=/[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}/i;
  const els=[...document.querySelectorAll('[aria-label],[data-email],img[alt]')];
  for(const el of els){const s=(el.getAttribute('aria-label')||'')+' '+(el.getAttribute('data-email')||'')+' '+(el.getAttribute('alt')||'');if(RE.test(s))return true;}
  return false;
}catch(e){return false;}})()`;
// Đọc email tài khoản Google đang đăng nhập (best-effort): quét aria-label/text có dạng email.
exports.JS_READ_EMAIL = `(()=>{try{
  const RE=/[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}/i;
  const cands=[...document.querySelectorAll('[aria-label],[data-email],a[href^="https://accounts.google.com"]')];
  for(const el of cands){const s=(el.getAttribute('aria-label')||'')+' '+(el.getAttribute('data-email')||'')+' '+(el.getAttribute('href')||'');const m=s.match(RE);if(m)return m[0];}
  const m2=((document.body&&document.body.innerText)||'').match(RE);
  return m2?m2[0]:'';
}catch(e){return '';}})()`;
/** Kiểm tra đăng nhập bằng COOKIE (không mở cửa sổ) — để status polling không tự bật cửa sổ Flow.
 *  Có cookie phiên Google (SID/__Secure-1PSID…) coi như đã đăng nhập. */
async function isLoggedInByCookie(accountId) {
    try {
        const cookies = await ses(accountId).cookies.get({ url: "https://accounts.google.com" });
        return cookies.some((ck) => /^(__Secure-1PSID|__Secure-3PSID|SID|LSID)$/i.test(ck.name) && !!ck.value);
    }
    catch {
        return false;
    }
}
async function getStatus(accountId = exports.DEFAULT_ACCOUNT) {
    try {
        const c = ctxFor(accountId);
        // Nếu ĐÃ có cửa sổ sống (vd vừa đăng nhập/đang tạo) → kiểm tra chính xác trên DOM + lấy email.
        if (c.win && !c.win.isDestroyed()) {
            const ok = await exec(accountId, exports.JS_IS_LOGGED_IN).catch(() => false);
            let email;
            if (ok)
                email = (await exec(accountId, exports.JS_READ_EMAIL).catch(() => "")) || undefined;
            return { connected: !!ok, email, plan: ok ? "Google Flow" : undefined };
        }
        // KHÔNG có cửa sổ → kiểm tra cookie, KHÔNG mở cửa sổ (tránh tự bật phiên Flow gây khó chịu).
        const ok = await isLoggedInByCookie(accountId);
        return { connected: ok, plan: ok ? "Google Flow" : undefined };
    }
    catch {
        return { connected: false };
    }
}
/** Mở trang Flow để user đăng nhập Google ngay tại đó; chờ tới khi đăng nhập xong rồi ẩn cửa sổ.
 *  Nếu user TỰ ĐÓNG cửa sổ đăng nhập → dừng ngay (KHÔNG hồi sinh cửa sổ ẩn để poll tiếp). */
async function loginExternal(accountId = exports.DEFAULT_ACCOUNT) {
    try {
        const win = await ensureWindow(accountId, true);
        win.show();
        let userClosed = false;
        const onClose = () => { userClosed = true; };
        win.once("close", onClose);
        try {
            await win.webContents.loadURL(FLOW_URL);
        }
        catch { /* ignore */ }
        // Poll TRỰC TIẾP trên cửa sổ này (không qua exec → tránh tạo lại cửa sổ ẩn khi user đóng).
        const ok = await waitFor(async () => {
            if (userClosed || win.isDestroyed())
                return true; // thoát vòng chờ
            return await win.webContents.executeJavaScript(exports.JS_IS_LOGGED_IN, true).catch(() => false);
        }, 5 * 60 * 1000, 2000);
        if (!win.isDestroyed())
            win.removeListener("close", onClose);
        if (userClosed || win.isDestroyed()) {
            return { connected: false, reason: "WINDOW_CLOSED" };
        }
        const loggedIn = await win.webContents.executeJavaScript(exports.JS_IS_LOGGED_IN, true).catch(() => false);
        let email;
        if (loggedIn)
            email = (await win.webContents.executeJavaScript(exports.JS_READ_EMAIL, true).catch(() => "")) || undefined;
        if (!SHOW_WINDOW && !win.isDestroyed())
            win.hide();
        return loggedIn ? { connected: true, email, plan: "Google Flow" } : { connected: false, reason: "VERIFY_FAILED" };
    }
    catch (e) {
        return { connected: false, reason: e instanceof Error ? e.message : String(e) };
    }
}
/** Đăng nhập bằng CHROME/EDGE THẬT rồi rút cookie sang phiên Flow (vòng qua chặn webview của Google).
 *  Mở Chrome thật (profile tạm) cho user đăng nhập → nạp cookie vào partition của accountId. */
async function loginViaChrome(accountId = exports.DEFAULT_ACCOUNT) {
    const r = await (0, chrome_import_js_1.importGoogleSessionViaChrome)(partitionFor(accountId));
    if (!r.connected)
        return { connected: false, reason: r.reason };
    // Cookie đã nạp vào partition → có cửa sổ Flow nào đang mở thì nạp lại trang để dùng phiên mới.
    const c = ctxFor(accountId);
    if (c.win && !c.win.isDestroyed()) {
        try {
            await c.win.webContents.loadURL(FLOW_URL);
        }
        catch { /* ignore */ }
    }
    c.capturedAuth = "";
    c.capturedProject = ""; // buộc bắt token mới của tài khoản vừa nạp
    return { connected: true, plan: "Google Flow" };
}
async function logout(accountId = exports.DEFAULT_ACCOUNT) {
    const c = ctxFor(accountId);
    try {
        await ses(accountId).clearStorageData();
    }
    catch { /* ignore */ }
    stopVideoWatch(accountId);
    if (c.win && !c.win.isDestroyed()) {
        c.win.close();
        c.win = null;
    }
    c.capturedAuth = "";
    c.capturedProject = "";
    c.lastReplay = null;
}
// ───────────────────────── đảm bảo đang ở trong 1 project ─────────────────────────
/** JS: có ô tạo (prompt) dùng được chưa? Flow redesign yêu cầu vào project mới có ô này. */
exports.JS_HAS_CREATE_INPUT = `(()=>{try{
  const isVis=el=>{try{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>40&&r.height>10&&s.visibility!=='hidden'&&s.display!=='none';}catch(e){return false;}};
  const ins=[...document.querySelectorAll('textarea,[contenteditable="true"],input[type="text"],input:not([type])')].filter(isVis);
  return ins.length>0;
}catch(e){return false;}})()`;
/** JS: thử mở/ tạo project để xuất hiện ô tạo (bấm "Dự án mới"/"New project"/thẻ project đầu tiên). */
function jsEnterProject() {
    const SELN = JSON.stringify(SEL_NEWPROJECT);
    return `(()=>{try{
  const isVis=el=>{try{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>20&&r.height>10&&s.visibility!=='hidden'&&s.display!=='none';}catch(e){return false;}};
  const selN=${SELN};
  if(selN){const e=[...document.querySelectorAll(selN)].find(isVis);if(e){e.click();return {clicked:'override'};}}
  const NEW=/(new project|dự án mới|tạo dự án|create project|new flow|bắt đầu|get started)/i;
  let btn=[...document.querySelectorAll('button,a,[role="button"]')].filter(isVis).find(b=>NEW.test((b.textContent||'')+(b.getAttribute('aria-label')||'')));
  if(btn){btn.click();return {clicked:'new'};}
  // không có nút tạo → mở project gần nhất (thẻ trong lưới)
  const card=[...document.querySelectorAll('a[href*="/flow/"],a[href*="project"],[role="link"]')].filter(isVis)[0];
  if(card){card.click();return {clicked:'card'};}
  return {clicked:null};
}catch(e){return {clicked:null,reason:String(e&&e.message||e)};}})()`;
}
async function ensureProject(accountId) {
    if (await exec(accountId, exports.JS_HAS_CREATE_INPUT).catch(() => false)) {
        dbg("đã có ô tạo");
        return;
    }
    dbg("chưa có ô tạo → thử vào project");
    for (let i = 0; i < 3; i++) {
        const r = await exec(accountId, jsEnterProject()).catch(() => ({ clicked: null }));
        dbg("enterProject:", r);
        if (await waitFor(async () => await exec(accountId, exports.JS_HAS_CREATE_INPUT), 12000, 1200))
            return;
    }
    // Không vào được project — vẫn để startGeneration thử (có thể ô tạo xuất hiện chậm).
}
function mimeOf(path) {
    const e = (0, node_path_1.extname)(path).toLowerCase();
    if (e === ".jpg" || e === ".jpeg")
        return "image/jpeg";
    if (e === ".webp")
        return "image/webp";
    if (e === ".mp4")
        return "video/mp4";
    return "image/png";
}
/** Đọc các file ref (cùng máy với backend) → base64 để bơm vào trang. Bỏ qua file đọc lỗi. */
function readRefs(paths) {
    const out = [];
    for (const p of paths || []) {
        try {
            const buf = (0, node_fs_1.readFileSync)(p);
            if (buf.length < 100)
                continue;
            out.push({ name: (0, node_path_1.basename)(p), mime: mimeOf(p), b64: buf.toString("base64") });
        }
        catch (e) {
            dbg("không đọc được ref:", p, e);
        }
    }
    return out;
}
/** JS: bơm danh sách File vào <input type=file> (ingredient) qua DataTransfer (không mở dialog OS). */
function jsAttachIngredients(refs) {
    const R = JSON.stringify(refs);
    const SELU = JSON.stringify(SEL_UPLOAD);
    return `(async()=>{try{
  const refs=${R}; const selU=${SELU};
  if(!refs.length) return {ok:true,attached:0};
  const isVis=el=>{try{const r=el.getBoundingClientRect();return true;}catch(e){return false;}};
  // tìm input file: ưu tiên selector override, else mọi input[type=file] (kể cả ẩn — React thường giấu)
  let inputs=selU?[...document.querySelectorAll(selU)]:[...document.querySelectorAll('input[type=file]')];
  // nếu chưa có input, thử bấm nút "+"/Thành phần/Tải lên để lộ input
  if(!inputs.length){
    const ADD=/(thành phần|ingredient|tải lên|upload|reference|tham chiếu|add image|thêm ảnh|\\+)/i;
    const btn=[...document.querySelectorAll('button,[role="button"],label')].find(b=>ADD.test((b.textContent||'')+(b.getAttribute('aria-label')||'')+(b.title||'')));
    if(btn){try{btn.click();}catch(e){}}
    await new Promise(r=>setTimeout(r,600));
    inputs=[...document.querySelectorAll('input[type=file]')];
  }
  if(!inputs.length) return {ok:false,reason:'no-file-input'};
  const input=inputs.find(i=>!i.disabled)||inputs[0];
  const dt=new DataTransfer();
  for(const r of refs){
    const bin=atob(r.b64); const u8=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++) u8[i]=bin.charCodeAt(i);
    dt.items.add(new File([u8],r.name,{type:r.mime}));
  }
  try{input.files=dt.files;}catch(e){return {ok:false,reason:'set-files:'+String(e&&e.message||e)};}
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.dispatchEvent(new Event('change',{bubbles:true}));
  return {ok:true,attached:refs.length};
}catch(e){return {ok:false,reason:String(e&&e.message||e)};}})()`;
}
// ───────────────────────── điều khiển giao diện tạo ảnh/video ─────────────────────────
/** JS: chọn model (Nano Banana cho ảnh / Veo cho video) — best-effort, không bắt buộc. */
function jsSelectModel(isVideo) {
    return `(()=>{try{
  const isVis=el=>{try{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>10&&r.height>6&&s.visibility!=='hidden'&&s.display!=='none';}catch(e){return false;}};
  const txt=el=>((el.textContent||'')+' '+(el.getAttribute&&el.getAttribute('aria-label')||'')+' '+(el.title||'')).toLowerCase();
  let mode=null, model=null;
  // 0) CHUYỂN SANG CHẾ ĐỘ VIDEO (Flow tách "Tạo hình ảnh" / "Tạo video"): bấm tab/nút "video".
  if(${isVideo}){
    const VMODE=/(tạo video|create video|\\bvideo\\b)/i;
    const tab=[...document.querySelectorAll('button,[role="tab"],[role="button"],a')].filter(isVis)
      .find(b=>VMODE.test(txt(b)) && !/(hình ảnh|image|ảnh)/i.test(txt(b)));
    if(tab){try{tab.click();mode='video';}catch(e){}}
  }
  // 1) Chọn MODEL (ảnh: Nano Banana/Imagen; video: Veo/Omni Flash).
  const WANT=${isVideo}?/(veo|omni|video)/i:/(nano banana|banana|imagen|image|hình ảnh)/i;
  const TRIG=${isVideo}?/(veo|omni|model|mô hình|video)/i:/(nano banana|imagen|model|mô hình)/i;
  const triggers=[...document.querySelectorAll('button,[role="button"],[role="combobox"]')].filter(isVis).filter(b=>TRIG.test(txt(b)));
  for(const t of triggers){
    try{t.click();}catch(e){continue;}
    const opt=[...document.querySelectorAll('[role="option"],[role="menuitem"],li,button')].filter(isVis).find(o=>WANT.test(o.textContent||''));
    if(opt){try{opt.click();model=(opt.textContent||'').trim().slice(0,30);break;}catch(e){}}
  }
  return {ok:!!(mode||model),mode:mode,model:model};
}catch(e){return {ok:false,reason:String(e&&e.message||e)};}})()`;
}
/** JS chẩn đoán: liệt kê các control hiển thị (tab/nút/model/ô nhập) để soi UI Flow khi video lỗi. */
function jsListControls() {
    return `(()=>{try{
  const isVis=el=>{try{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>8&&r.height>6&&s.visibility!=='hidden'&&s.display!=='none';}catch(e){return false;}};
  const lab=el=>((el.textContent||'').trim()||el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.title||'').replace(/\\s+/g,' ').slice(0,40);
  const btns=[...document.querySelectorAll('button,[role="button"],[role="tab"],[role="combobox"]')].filter(isVis).map(lab).filter(Boolean).slice(0,40);
  const ins=[...document.querySelectorAll('textarea,[contenteditable="true"],input[type=text],input:not([type])')].filter(isVis).map(e=>e.getAttribute('placeholder')||e.getAttribute('aria-label')||'(input)').slice(0,10);
  return {url:location.href,buttons:btns,inputs:ins};
}catch(e){return {err:String(e&&e.message||e)};}})()`;
}
/** JS: dò ô prompt + arm observer kết quả + gõ prompt + bấm Generate. Trả {ok,reason}.
 *  isVideo=true: chỉ nhận kết quả là <video>/<source> (bỏ poster ảnh) + tự DUYỆT các nút xác nhận
 *  chi phí mà panel Agent chat Veo bật lên sau khi gửi (vd "Duyệt"/"Tiếp tục"/"Tạo video"). */
function jsStartGeneration(prompt, isVideo) {
    const P = JSON.stringify(prompt);
    const SELP = JSON.stringify(SEL_PROMPT);
    const SELG = JSON.stringify(SEL_GENERATE);
    const DBG = DEBUG ? "true" : "false";
    return `(async()=>{try{
  const selP=${SELP}, selG=${SELG}, DBG=${DBG}, IS_VIDEO=${isVideo};
  const isVis=el=>{try{const r=el.getBoundingClientRect();const s=getComputedStyle(el);return r.width>40&&r.height>10&&s.visibility!=='hidden'&&s.display!=='none';}catch(e){return false;}};
  const KWP=/(prompt|describe|idea|mô tả|ý tưởng|nhập|tạo gì|generate|create)/i;
  // 1) ô prompt
  let inputs=selP?[...document.querySelectorAll(selP)]:[...document.querySelectorAll('textarea,[contenteditable="true"],input[type="text"],input:not([type])')];
  inputs=inputs.filter(isVis);
  if(!inputs.length) return {ok:false,reason:'no-input'};
  inputs.sort((a,b)=>{const ka=KWP.test((a.getAttribute('placeholder')||'')+(a.getAttribute('aria-label')||''))?1:0;const kb=KWP.test((b.getAttribute('placeholder')||'')+(b.getAttribute('aria-label')||''))?1:0;if(ka!==kb)return kb-ka;const ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();return rb.width*rb.height-ra.width*ra.height;});
  const input=inputs[0]; input.focus();
  const val=${P};
  if(input.tagName==='TEXTAREA'||input.tagName==='INPUT'){const proto=input.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const set=Object.getOwnPropertyDescriptor(proto,'value').set;set.call(input,'');set.call(input,val);input.dispatchEvent(new Event('input',{bubbles:true}));}
  else{input.textContent='';try{document.execCommand('insertText',false,val);}catch(e){input.textContent=val;}input.dispatchEvent(new Event('input',{bubbles:true}));}
  // 2) arm observer kết quả (chỉ bắt media MỚI). Video → CHỈ <video>/<source> (bỏ ảnh poster nhỏ).
  const SCANSEL=IS_VIDEO?'video,source':'img,video,source';
  const MEDIA=IS_VIDEO?/(blob:|\\.mp4|\\.webm)/i:/(googleusercontent|lh3\\.google|ggpht|blob:|\\.png|\\.jpe?g|\\.webp|\\.mp4|\\.webm)/i;
  const snap=new Set([...document.querySelectorAll(SCANSEL)].map(e=>e.currentSrc||e.src).filter(Boolean));
  window.__revoFlow={status:'pending',dataUrl:null,reason:null,t0:Date.now(),isVideo:IS_VIDEO};
  const grab=src=>{if(!src||window.__revoFlow.status==='done'||!MEDIA.test(src))return;fetch(src).then(r=>r.blob()).then(b=>{const min=IS_VIDEO?100000:8000;if(b.size<min)return;return new Promise(res=>{const fr=new FileReader();fr.onloadend=()=>res(fr.result);fr.readAsDataURL(b);});}).then(d=>{if(d&&window.__revoFlow.status!=='done'){window.__revoFlow.dataUrl=d;window.__revoFlow.status='done';try{obs.disconnect();}catch(e){}try{clearInterval(window.__revoApproveIv);}catch(e){}}}).catch(()=>{});};
  const scan=()=>{[...document.querySelectorAll(SCANSEL)].forEach(e=>{const s=e.currentSrc||e.src;if(s&&!snap.has(s))grab(s);});};
  const obs=new MutationObserver(scan);obs.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['src','currentSrc']});window.__revoFlowObs=obs;
  // 3) GỬI: ảnh → bấm nút Generate; VIDEO (ô chat Veo) → ưu tiên ENTER (đáng tin), tránh bấm nhầm nút
  //    "Tạo" khác trên trang khiến prompt KHÔNG được gửi (→ Veo không nhận lệnh, không trừ credit).
  const BTN=/(generate|create|render|tạo|send|run|submit|arrow_forward|arrow_upward)/i;
  const enter=()=>['keydown','keypress','keyup'].forEach(t=>input.dispatchEvent(new KeyboardEvent(t,{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true})));
  let gen=null;
  if(selG){gen=[...document.querySelectorAll(selG)].find(isVis);}
  if(!gen && !IS_VIDEO){const btns=[...document.querySelectorAll('button,[role="button"]')].filter(b=>isVis(b)&&!b.disabled);gen=btns.find(b=>BTN.test((b.textContent||'')+(b.getAttribute('aria-label')||'')+(b.title||'')));}
  if(gen){try{gen.click();}catch(e){}}
  else{enter();}
  setTimeout(scan,1500);
  // 4) VIDEO: panel Agent chat Veo thường hỏi DUYỆT chi phí trước khi render → tự click nút duyệt mỗi
  //    2.5s (trừ chính nút Generate gốc, tránh gửi lại). Dừng khi đã có clip (status='done').
  if(IS_VIDEO){
    // Hộp xác nhận Veo: "Phê duyệt" / "Phê duyệt, không hỏi lại" / "Từ chối". ƯU TIÊN "không hỏi lại"
    // để vừa duyệt video này vừa TẮT hỏi cho các lần sau (khỏi phải set "Không bao giờ" thủ công).
    const NOASK=/(không hỏi lại|đừng hỏi|do(n.?t| not) ask)/i;
    const APPROVE=/(phê duyệt|approve|confirm|accept|proceed|duyệt|đồng ý|xác nhận|chấp nhận|create video|generate video|tạo video|bắt đầu tạo|render video)/i;
    const DENY=/(từ chối|decline|reject|hủy|huỷ|cancel)/i;
    const clicked=new WeakSet(); if(gen) clicked.add(gen);
    try{clearInterval(window.__revoApproveIv);}catch(e){}
    const PLAY=/(\\bplay\\b|phát|xem video|watch)/i;
    const lbl=b=>((b.textContent||'')+' '+(b.getAttribute('aria-label')||'')+' '+(b.title||''));
    // GIỚI HẠN ~90s (36 nhịp): duyệt chi phí chỉ cần ở vài giây đầu. Chạy mãi sẽ làm NGHẼN trang →
    // các lệnh CDP khác (replay ảnh/poll) timeout → Chrome có thể sập. Sau đó việc PLAY clip để bắt
    // .mp4 do backend nudge mỗi lần poll lo (JS_VIDEO_NUDGE).
    let __vn=0;
    window.__revoApproveIv=setInterval(()=>{try{
      if(!window.__revoFlow||window.__revoFlow.status==='done'||(++__vn>36)){clearInterval(window.__revoApproveIv);return;}
      const bs=[...document.querySelectorAll('button,[role="button"]')].filter(b=>isVis(b)&&!b.disabled&&!clicked.has(b));
      // duyệt chi phí: ƯU TIÊN "không hỏi lại"; không có thì bấm "Phê duyệt" (bỏ qua nút "Từ chối").
      const noask=bs.find(b=>NOASK.test(lbl(b)));
      if(noask){clicked.add(noask);try{noask.click();}catch(e){}}
      else{for(const b of bs){const t=lbl(b);if(APPROVE.test(t)&&!DENY.test(t)){clicked.add(b);try{b.click();}catch(e){}break;}}}
      // mở/PLAY clip khi card kết quả hiện ra (1 lần/nút) — chỉ theo aria-label/title để tránh nhầm
      for(const b of bs){if(!clicked.has(b)&&PLAY.test((b.getAttribute('aria-label')||'')+(b.title||''))){clicked.add(b);try{b.click();}catch(e){}}}
      [...document.querySelectorAll('video')].forEach(v=>{try{v.muted=true;const p=v.play&&v.play();if(p&&p.catch)p.catch(()=>{});}catch(e){}});
      scan();
    }catch(e){}},2500);
  }
  return {ok:true,usedButton:!!gen,nInputs:inputs.length};
}catch(e){return {ok:false,reason:String(e&&e.message||e)};}})()`;
}
exports.JS_POLL = `(()=>{const f=window.__revoFlow;if(!f)return 'pending';return f.status||'pending';})()`;
exports.JS_READ_DATA = `(()=>{const f=window.__revoFlow;return (f&&f.dataUrl)||'';})()`;
// Nudge mỗi lần backend poll video: ép mọi <video> tải/chạy để trang fetch .mp4 (network watcher bắt URL).
// CHỈ play (an toàn) — KHÔNG bấm nút tạo/duyệt ở đây (việc đó do interval có-tracking trong startGeneration lo).
exports.JS_VIDEO_NUDGE = `(()=>{try{[...document.querySelectorAll('video')].forEach(v=>{try{v.muted=true;const p=v.play&&v.play();if(p&&p.catch)p.catch(()=>{});}catch(e){}});return document.querySelectorAll('video').length;}catch(e){return -1;}})()`;
async function ensureLoggedIn(accountId) {
    const ok = await exec(accountId, exports.JS_IS_LOGGED_IN).catch(() => false);
    if (!ok)
        throw new FlowError("FLOW_AUTH", "Chưa đăng nhập Google Flow (mở AI Studio → Đăng nhập Flow).");
}
async function startGeneration(accountId, prompt, isVideo, refPaths, learn, captureKind) {
    const c = ctxFor(accountId);
    await ensureWindow(accountId, false);
    await ensureLoggedIn(accountId);
    await ensureProject(accountId);
    // Đính ảnh nhân vật (ingredient) để đồng bộ — best-effort, không chặn nếu UI chưa hỗ trợ.
    const refs = readRefs(refPaths || []);
    if (refs.length) {
        const ar = await exec(accountId, jsAttachIngredients(refs)).catch((e) => ({ ok: false, reason: String(e) }));
        dbg("attachIngredients:", ar);
        await sleep(800);
    }
    // Chọn model (best-effort).
    await exec(accountId, jsSelectModel(isVideo)).catch(() => undefined);
    await sleep(300);
    // Auto-capture: học recipe TỪ chính lần điều khiển giao diện này (chỉ học khi chưa có recipe).
    cleanupCapture(accountId);
    if (learn) {
        const k = captureKind || (isVideo ? "video" : "image");
        const cap = new capture_js_1.FlowCapture((await ensureWindow(accountId, false)).webContents);
        if (cap.arm(k, prompt)) {
            c.activeCapture = cap;
            c.activeCaptureKind = k;
            dbg("capture armed cho", c.activeCaptureKind);
        }
    }
    const res = await exec(accountId, jsStartGeneration(prompt, isVideo));
    dbg("startGeneration:", res);
    if (!res || !res.ok) {
        cleanupCapture(accountId);
        const why = res?.reason === "no-input"
            ? "Không tìm thấy ô nhập prompt trên trang Flow (chưa vào project hoặc giao diện đã đổi)."
            : `Không khởi động được tạo trên Flow: ${res?.reason || "unknown"}`;
        throw new FlowError("FLOW_BAD_RESPONSE", why);
    }
    return { operationId: "ui-" + Date.now() };
}
function cleanupCapture(accountId) {
    const c = ctxFor(accountId);
    if (c.activeCapture) {
        try {
            c.activeCapture.detach();
        }
        catch { /* ignore */ }
        c.activeCapture = null;
    }
}
/** Recipe endpoint tạo ảnh thật (image hoặc character — cùng dùng flowMedia:batchGenerateImages).
 *  Recipe DÙNG CHUNG mọi tài khoản (cùng web app Flow). */
function imageGenRecipe() {
    const img = (0, recipes_js_1.getRecipe)("image");
    if ((0, replay_js_1.isImageGenRecipe)(img))
        return img;
    const chr = (0, recipes_js_1.getRecipe)("character");
    if ((0, replay_js_1.isImageGenRecipe)(chr))
        return chr;
    return null;
}
/** Đảm bảo đã bắt được token: nếu chưa, nạp lại trang để ép trang gọi API (authed) rồi chờ vài giây. */
async function ensureAuth(accountId, win) {
    const c = ctxFor(accountId);
    if (c.capturedAuth)
        return c.capturedAuth;
    try {
        await win.webContents.loadURL(FLOW_URL);
    }
    catch { /* ignore */ }
    const end = Date.now() + 12000;
    while (Date.now() < end && !c.capturedAuth) {
        await sleep(700);
    }
    return c.capturedAuth;
}
async function submitImage(prompt, aspect = "16:9", _refs = [], accountId = exports.DEFAULT_ACCOUNT) {
    const c = ctxFor(accountId);
    const recipe = imageGenRecipe();
    if (!recipe) {
        throw new FlowError("FLOW_BAD_RESPONSE", "Chưa học endpoint tạo ảnh Flow (mở AI Studio → 🎓 Học: Ảnh).");
    }
    const win = await ensureWindow(accountId, false);
    await ensureLoggedIn(accountId);
    const auth = await ensureAuth(accountId, win);
    if (!auth) {
        throw new FlowError("FLOW_AUTH", "Chưa bắt được token Flow (mở 1 project Flow để trang gọi API, hoặc đăng nhập lại).");
    }
    const out = await (0, replay_js_1.replayImage)(win, recipe, { prompt, aspect }, auth, c.capturedProject);
    dbg("replayImage:", { ok: out.ok, status: out.status, hasMedia: !!out.mediaUrl, reason: out.reason });
    if (out.ok && out.mediaUrl) {
        const opId = "replay-" + Date.now();
        c.lastReplay = { opId, mediaUrl: out.mediaUrl };
        return { operationId: opId };
    }
    // 429 RESOURCE_EXHAUSTED: phân biệt hết-quota-NGÀY (không cứu được hôm nay) vs throttle (chờ rồi thử lại).
    if (out.status === 429 || /RESOURCE_EXHAUSTED|"code"\s*:\s*429|TOO_MANY_REQUESTS/i.test(out.raw || "")) {
        const daily = /DAILY_QUOTA|PER_MODEL_DAILY/i.test(out.raw || "");
        if (daily) {
            throw new FlowError("FLOW_QUOTA", "Hết quota tạo ảnh Flow trong NGÀY (Google giới hạn theo ngày của tài khoản).");
        }
        throw new FlowError("FLOW_RATE_LIMIT", "Flow giới hạn tốc độ (429). Chờ ít rồi thử lại.");
    }
    // Có response nhưng chưa rút được URL ảnh (kết quả bất đồng bộ?) → log để hoàn thiện parse.
    if (out.raw)
        dbg("replayImage response (gửi Tuấn để hoàn thiện đọc kết quả):\n", out.raw.slice(0, 2000));
    throw new FlowError("FLOW_BAD_RESPONSE", out.reason || "Flow nhận lệnh nhưng response chưa có URL ảnh (kết quả async — cần học bước poll).");
}
async function submitVideo(prompt, _imageId = "", _dur = 8, _aspect = "16:9", refs = [], accountId = exports.DEFAULT_ACCOUNT) {
    // Veo (Flow redesign) tạo qua panel Agent chat (flowCreationAgent:streamChat, reCAPTCHA action
    // CHAT_GENERATION) — kết quả BẤT ĐỒNG BỘ: Flow trả "scheduled in queue", clip .mp4 chỉ xuất hiện
    // vài phút sau. Nên KHÔNG chờ <video> ngay được. Cách làm: bật sniff network (CDP) bắt URL .mp4 →
    // điều khiển GIAO DIỆN THẬT: chọn Veo → đính ref (ảnh nguồn image-to-video + nhân vật) → gõ prompt →
    // Generate → tự DUYỆT chi phí + tự PLAY để ép trang tải clip. Backend poll opId "vid-…" tới khi
    // network thấy URL clip. (KHÔNG arm FlowCapture ở đây để tránh tranh debugger với video-watch.)
    await startVideoWatch(accountId); // gắn sniff TRƯỚC khi submit (mốc thời gian = bây giờ)
    await startGeneration(accountId, prompt, true, refs || [], false, "video");
    return { operationId: "vid-" + Date.now() };
}
async function pollResult(operationId, accountId = exports.DEFAULT_ACCOUNT) {
    const c = ctxFor(accountId);
    if (operationId.startsWith("replay-")) {
        if (c.lastReplay && c.lastReplay.opId === operationId)
            return { status: "done", url: c.lastReplay.mediaUrl };
        return { status: "failed" };
    }
    if (operationId.startsWith("vid-")) {
        // Video Veo (async/queue): kiểm tra network có URL clip mới chưa; đồng thời ép trang PLAY clip
        // (để nó tải .mp4 → network thấy URL). Backend tự bỏ cuộc khi quá max_wait.
        await exec(accountId, exports.JS_VIDEO_NUDGE).catch(() => undefined);
        const url = latestVideoUrl(accountId);
        if (url) {
            stopVideoWatch(accountId);
            await exec(accountId, `try{clearInterval(window.__revoApproveIv);if(window.__revoFlow)window.__revoFlow.status='done';}catch(e){}`).catch(() => undefined);
            dbg("video xong, URL:", url.slice(0, 160));
            return { status: "done", url };
        }
        return { status: "pending" };
    }
    const status = await exec(accountId, exports.JS_POLL).catch(() => "pending");
    if (status === "done") {
        await harvestCapture(accountId); // học recipe từ lần tạo vừa thành công (nếu đang bật capture)
        return { status: "done", url: "inpage://result" };
    }
    if (status === "failed") {
        cleanupCapture(accountId);
        return { status: "failed" };
    }
    return { status: "pending" };
}
/** Khi 1 lần tạo (qua giao diện) thành công → thu hoạch recipe và lưu lại để lần sau replay. */
async function harvestCapture(accountId) {
    const c = ctxFor(accountId);
    if (!c.activeCapture)
        return;
    try {
        const recipe = await c.activeCapture.harvest();
        if (recipe) {
            (0, recipes_js_1.saveRecipe)(recipe);
            dbg("đã HỌC recipe", recipe.kind, recipe.url, "→ lần sau replay; resultKind=", recipe.resultKind);
        }
        else {
            dbg("chưa harvest được recipe (không khớp request)");
        }
    }
    catch (e) {
        dbg("harvest lỗi:", e);
    }
    finally {
        cleanupCapture(accountId);
    }
}
/** Tải asset: kết quả đã được trang chuyển sẵn thành data URL (đọc thẳng trong phiên đăng nhập). */
async function downloadAsset(url, accountId = exports.DEFAULT_ACCOUNT) {
    if (url && url.startsWith("inpage://")) {
        const dataUrl = await exec(accountId, exports.JS_READ_DATA);
        const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl || "");
        if (!m)
            throw new FlowError("FLOW_BAD_RESPONSE", "Chưa lấy được dữ liệu ảnh từ trang Flow.");
        return { contentType: m[1] || "image/png", base64: m[2] };
    }
    // URL https trực tiếp (hiếm) — tải qua phiên đã đăng nhập.
    const resp = await ses(accountId).fetch(url, { method: "GET", credentials: "include" });
    if (!resp.ok)
        throw new FlowError("FLOW_NETWORK", `Tải asset HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    return { base64: buf.toString("base64"), contentType: resp.headers.get("content-type") || "application/octet-stream" };
}
// ───────────────────────── Học Flow (thao tác mẫu 1 lần → tự bắt recipe) ─────────────────────────
/**
 * "Học Flow": mở cửa sổ, tự tạo 1 mẫu (ảnh/video) qua giao diện trong khi sniff network → lưu recipe
 * để mọi lần sau replay nhanh. Cũng tự diễn ra ngầm ở lần tạo đầu tiên; nút này để học chủ động/ học lại.
 * Học bằng tài khoản nào cũng được (recipe dùng chung) — mặc định "default".
 */
const LEARN_SAMPLE = {
    character: "a friendly young woman, short black hair, plain grey t-shirt, neutral studio background",
    image: "a single red apple on a white table, soft studio light",
    video: "a calm ocean wave at sunset, gentle camera motion",
};
async function learnFlow(kind = "image", accountId = exports.DEFAULT_ACCOUNT) {
    try {
        const win = await ensureWindow(accountId, true);
        win.show();
        await ensureLoggedIn(accountId);
        const sample = `${LEARN_SAMPLE[kind]} __revolearn_${Date.now()}`;
        (0, recipes_js_1.clearRecipe)(kind);
        // character/image dùng luồng ảnh (isVideo=false); video dùng Veo.
        await startGeneration(accountId, sample, kind === "video", [], true, kind);
        const end = Date.now() + (kind === "video" ? 300000 : 120000);
        while (Date.now() < end) {
            const st = await exec(accountId, exports.JS_POLL).catch(() => "pending");
            if (st === "done") {
                await harvestCapture(accountId);
                break;
            }
            if (st === "failed") {
                cleanupCapture(accountId);
                return { ok: false, learned: false, reason: "generation-failed" };
            }
            await sleep(2500);
        }
        const learned = !!(0, recipes_js_1.getRecipe)(kind);
        if (!SHOW_WINDOW && win && !win.isDestroyed())
            win.hide();
        return { ok: true, learned, reason: learned ? undefined : "no-recipe-captured" };
    }
    catch (e) {
        cleanupCapture(accountId);
        return { ok: false, learned: false, reason: e instanceof Error ? e.message : String(e) };
    }
}
/**
 * "Học có hướng dẫn" (an toàn — app KHÔNG đụng vào trang Flow): mở cửa sổ + chép sẵn 1 prompt mẫu vào
 * clipboard, BẠN tự dán + bấm Generate; app chỉ đứng nghe network để bắt recipe. Tránh việc tự động
 * thao tác làm Flow crash. Trả kèm `sample` để UI hiện cho bạn dán.
 */
async function learnFlowManual(kind = "image", accountId = exports.DEFAULT_ACCOUNT) {
    const c = ctxFor(accountId);
    const sample = `${LEARN_SAMPLE[kind]} revolearn${Date.now()}`;
    try {
        const win = await ensureWindow(accountId, true);
        win.show();
        // Nạp lại trang sạch (phòng khi phiên trước đã crash "client-side exception").
        try {
            await win.webContents.loadURL(FLOW_URL);
        }
        catch { /* ignore */ }
        await sleep(1500);
        await ensureLoggedIn(accountId);
        // Cài hook bắt Authorization + reCAPTCHA (siteKey+action) TRƯỚC khi bạn tạo mẫu → học luôn cả 2.
        await win.webContents.executeJavaScript(replay_js_1.JS_AUTH_HOOK, true).catch(() => undefined);
        await win.webContents.executeJavaScript(replay_js_1.JS_RECAPTCHA_HOOK, true).catch(() => undefined);
        electron_1.clipboard.writeText(sample);
        (0, recipes_js_1.clearRecipe)(kind);
        cleanupCapture(accountId);
        const cap = new capture_js_1.FlowCapture(win.webContents);
        if (!cap.arm(kind, sample)) {
            return { ok: false, learned: false, sample, reason: "Không gắn được bộ ghi (đóng DevTools của cửa sổ Flow rồi thử lại)." };
        }
        c.activeCapture = cap;
        c.activeCaptureKind = kind;
        dbg("manual-learn: chờ bạn dán prompt + Generate. sample =", sample);
        // Chờ tối đa 4 phút cho bạn thao tác; quét recipe mỗi 3s.
        const end = Date.now() + 240000;
        let recipe = null;
        while (Date.now() < end) {
            await sleep(3000);
            recipe = await cap.harvest();
            if (recipe)
                break;
        }
        cleanupCapture(accountId);
        // Sau khi bạn tạo mẫu, trang đã gọi grecaptcha.execute → đọc siteKey+action thật.
        const rc = await (0, replay_js_1.syncRecaptchaCfg)(win).catch(() => null);
        if (rc)
            dbg("manual-learn: reCAPTCHA action =", rc.action || "(rỗng)");
        // Gắn action ĐÚNG vào CHÍNH recipe này (mỗi endpoint một action: ảnh=IMAGE_GENERATION, chat=CHAT_GENERATION).
        if (recipe) {
            if (rc && rc.action)
                recipe.recaptchaAction = rc.action;
            (0, recipes_js_1.saveRecipe)(recipe);
            dbg("manual-learn ĐÃ HỌC", recipe.kind, recipe.url, "action=", recipe.recaptchaAction || "(none)");
        }
        if (!SHOW_WINDOW && win && !win.isDestroyed())
            win.hide(); // học xong → ẩn lại, khỏi chen ngang
        return { ok: true, learned: !!recipe, sample, reason: recipe ? undefined : "Hết giờ chờ — chưa bắt được request tạo (bạn đã dán đúng prompt mẫu + bấm Generate chưa?)" };
    }
    catch (e) {
        cleanupCapture(accountId);
        return { ok: false, learned: false, sample, reason: e instanceof Error ? e.message : String(e) };
    }
}
/** Trạng thái recipe đã học (để UI hiện "đã học ✓/chưa"). Recipe dùng chung mọi tài khoản. */
function flowRecipeStatus() {
    return { image: !!(0, recipes_js_1.getRecipe)("image"), video: !!(0, recipes_js_1.getRecipe)("video"), character: !!(0, recipes_js_1.getRecipe)("character") };
}
/** Quên recipe đã học (buộc học lại từ đầu). */
function forgetFlowRecipes() { (0, recipes_js_1.clearRecipe)(); }
function disposeFlow() {
    for (const c of accounts.values()) {
        cleanupCapture(c.accountId);
        stopVideoWatch(c.accountId);
        if (c.win && !c.win.isDestroyed()) {
            c.win.close();
            c.win = null;
        }
    }
}
