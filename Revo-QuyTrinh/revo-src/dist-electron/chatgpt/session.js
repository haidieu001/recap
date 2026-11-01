"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ChatGPTError = exports.ORIGIN = void 0;
exports.getUA = getUA;
exports.setUA = setUA;
exports.baseHeaders = baseHeaders;
exports.sessionFetch = sessionFetch;
exports.warmUp = warmUp;
exports.getStatus = getStatus;
exports.getStatusWarm = getStatusWarm;
exports.login = login;
exports.importSessionToken = importSessionToken;
exports.importCookies = importCookies;
exports.loginExternal = loginExternal;
exports.logout = logout;
exports.disposeChatGPT = disposeChatGPT;
/**
 * ChatGPT SESSION controller — CHỈ lo vòng đời phiên đăng nhập (KHÔNG dùng API key). Chức năng thật
 * của ChatGPT (dịch/kịch bản/SEO/ý tưởng/tạo ảnh + Proof-of-Work) nằm ở `chatgpt/api.ts`.
 *
 * Ý tưởng (GIỐNG gemini/session.ts): tận dụng trình duyệt Chromium của Electron.
 *  - Một `session partition` riêng (`persist:chatgpt`) giữ cookie đăng nhập (cf_clearance,
 *    __Secure-next-auth.session-token...). User đăng nhập 1 lần trong cửa sổ thật → cookie bền vững.
 *  - Gọi ChatGPT bằng `session.fetch` (đi qua network stack Chromium, tự kèm cookie + cf_clearance
 *    theo UA của partition) — ĐÚNG cách Gemini làm. KHÔNG chạy fetch trong trang (executeJavaScript)
 *    vì cách đó từng gây crash cửa sổ; session.fetch đã đủ (auth + backend-api chạy được).
 *  - Cửa sổ "ấm" (`warmWindow`) chỉ NẠP SẴN chatgpt.com để làm mới cf_clearance (không chạy JS).
 *
 * Module này export cho api.ts: `ORIGIN`, `getUA`, `baseHeaders`, `sessionFetch`, `warmUp`,
 * `getStatus`, `ChatGPTError`.
 *
 * LƯU Ý: endpoint nội bộ KHÔNG chính thức của ChatGPT, có thể đổi/khoá bất cứ lúc nào và có rủi ro
 * với tài khoản. Mọi lỗi ném ra dạng có mã (CHATGPT_*) để backend báo rõ cho user.
 */
const electron_1 = require("electron");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const browser_login_js_1 = require("./browser-login.js");
const PARTITION = "persist:chatgpt";
exports.ORIGIN = "https://chatgpt.com";
const DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";
// cf_clearance gắn chặt với User-Agent. Ta dùng đúng UA của trình duyệt đã đăng nhập và lưu lại
// (sống qua restart) để session.fetch của Electron khớp với cf_clearance đã lấy.
let CURRENT_UA = null;
function uaFile() {
    return node_path_1.default.join(electron_1.app.getPath("userData"), "chatgpt-ua.txt");
}
function getUA() {
    if (CURRENT_UA)
        return CURRENT_UA;
    try {
        const v = node_fs_1.default.readFileSync(uaFile(), "utf8").trim();
        if (v) {
            CURRENT_UA = v;
            return v;
        }
    }
    catch {
        /* chưa có file */
    }
    CURRENT_UA = DEFAULT_UA;
    return CURRENT_UA;
}
function setUA(ua) {
    const v = (ua || "").trim();
    if (!v)
        return;
    CURRENT_UA = v;
    try {
        node_fs_1.default.writeFileSync(uaFile(), v, "utf8");
    }
    catch {
        /* ignore */
    }
}
class ChatGPTError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
exports.ChatGPTError = ChatGPTError;
let warmWindow = null;
// Chống race khi nhiều request GỌI SONG SONG (vd tạo ảnh nhiều cảnh cùng lúc) cùng lúc thấy
// warmWindow=null → mỗi cái tạo 1 BrowserWindow (rò rỉ cửa sổ mồ côi). Gom về 1 promise dùng chung.
let warmingPromise = null;
function ses() {
    const s = electron_1.session.fromPartition(PARTITION);
    // UA đồng nhất giữa cửa sổ đăng nhập và session.fetch (cf_clearance gắn theo UA).
    try {
        s.setUserAgent(getUA());
    }
    catch {
        /* ignore */
    }
    return s;
}
// Chromium's network stack (session.fetch) TỪ CHỐI các "forbidden header" (User-Agent, Referer,
// Sec-*, Cookie...) → ném net::ERR_INVALID_ARGUMENT. Vì vậy chỉ set header an toàn ở đây; UA đặt
// qua session.setUserAgent (trong ses()), còn sec-ch-ua/Referer do Chromium tự thêm.
function baseHeaders(extra = {}) {
    return {
        accept: "application/json",
        "content-type": "application/json",
        "cache-control": "no-cache",
        "oai-language": "en-US",
        ...extra,
    };
}
/** Gọi `session.fetch` của partition ChatGPT (kèm cookie/cf_clearance). Dùng cho api.ts. */
function sessionFetch(url, init) {
    return ses().fetch(url, init);
}
/**
 * Cửa sổ ẩn nạp sẵn chatgpt.com để "giữ ấm" phiên (cf_clearance được làm mới như trình duyệt thật).
 * CHỈ nạp trang — KHÔNG chạy JS trong trang. Không bắt buộc cho mỗi request nhưng giúp giảm bị chặn.
 */
async function ensureWarmWindow() {
    if (warmWindow && !warmWindow.isDestroyed())
        return;
    // Đang có 1 lượt "hâm nóng" chạy dở → chờ chung, KHÔNG tạo cửa sổ thứ 2 (tránh mồ côi khi song song).
    if (warmingPromise)
        return warmingPromise;
    warmingPromise = _createWarmWindow();
    try {
        await warmingPromise;
    }
    finally {
        warmingPromise = null;
    }
}
async function _createWarmWindow() {
    // Chỉ là tối ưu — nuốt trọn lỗi, không bao giờ ném ra ngoài làm hỏng luồng đăng nhập.
    try {
        if (warmWindow && !warmWindow.isDestroyed())
            return;
        const win = new electron_1.BrowserWindow({
            show: false,
            width: 1280,
            height: 900,
            webPreferences: {
                partition: PARTITION,
                sandbox: true,
                contextIsolation: true,
            },
        });
        warmWindow = win;
        win.on("closed", () => {
            if (warmWindow === win)
                warmWindow = null;
        });
        try {
            win.webContents?.setUserAgent(getUA());
        }
        catch {
            /* webContents có thể chưa sẵn — bỏ qua */
        }
        try {
            await win.loadURL(exports.ORIGIN + "/");
        }
        catch {
            /* trang có thể redirect/treo nhẹ — bỏ qua */
        }
    }
    catch (e) {
        console.log(`[ChatGPT] ensureWarmWindow lỗi (bỏ qua): ${e instanceof Error ? e.message : String(e)}`);
        warmWindow = null;
    }
}
/** Đảm bảo có cửa sổ ấm (làm mới cf_clearance) trước khi gọi API. Dùng cho api.ts. */
async function warmUp() {
    await ensureWarmWindow();
}
/** Đọc /api/auth/session (1 lần) → trạng thái. Không tự hâm nóng/thử lại. */
async function _readSession() {
    try {
        const resp = await ses().fetch(`${exports.ORIGIN}/api/auth/session`, {
            method: "GET",
            headers: baseHeaders(),
            credentials: "include",
        });
        if (!resp.ok) {
            console.log(`[ChatGPT] /api/auth/session HTTP ${resp.status} (UA=${getUA().slice(0, 40)}…)`);
            return { connected: false };
        }
        const data = await resp.json().catch(() => ({}));
        if (data && data.user && data.accessToken) {
            return {
                connected: true,
                email: data.user.email,
                plan: data.user?.planType || data.user?.plan || undefined,
                accessToken: data.accessToken,
            };
        }
        console.log(`[ChatGPT] /api/auth/session 200 nhưng thiếu user/accessToken (keys: ${Object.keys(data || {}).join(",")})`);
        return { connected: false };
    }
    catch (e) {
        console.log(`[ChatGPT] /api/auth/session lỗi: ${e instanceof Error ? e.message : String(e)}`);
        return { connected: false };
    }
}
/**
 * Đọc /api/auth/session để biết đã đăng nhập chưa + lấy accessToken (JWT).
 *
 * ĐỌC THUẦN (không tự hâm nóng/thử lại) — vì hàm này dùng CHUNG cho vòng lặp poll khi ĐANG ĐĂNG NHẬP
 * (main process). Nếu ở đây tự mở cửa sổ ẩn nạp chatgpt.com liên tục sẽ khiến Cloudflare rate-limit cả
 * phiên → login không vào được. Việc "hâm nóng để làm mới cf_clearance" đặt ở NƠI GỌI khi tạo nội
 * dung/ảnh (complete/generateImage warmUp trước) và ở bridge /chatgpt/status — KHÔNG dính luồng login.
 */
async function getStatus() {
    return _readSession();
}
/**
 * Trạng thái CÓ HÂM NÓNG — CHỈ dùng cho luồng tạo nội dung/ảnh (complete/image) và bridge status,
 * TUYỆT ĐỐI KHÔNG dùng trong luồng login() poll (sẽ rate-limit Cloudflare → login hỏng).
 *
 * Nếu đọc lần đầu fail (thường do cf_clearance chưa sẵn/hết hạn khi app vừa mở hoặc sau loạt request),
 * hâm nóng cửa sổ (làm mới cf_clearance) + chờ rồi thử lại 1 lần trước khi kết luận đăng xuất. Nhờ vậy
 * research/tạo ảnh không báo "mất tài khoản" vì lỗi cf_clearance tạm thời (cookie đăng nhập vẫn còn).
 */
async function getStatusWarm() {
    let st = await _readSession();
    if (!st.connected) {
        await ensureWarmWindow();
        await new Promise((r) => setTimeout(r, 2000));
        st = await _readSession();
    }
    return st;
}
/**
 * Mở cửa sổ đăng nhập thật để user login ChatGPT. Resolve khi phát hiện đã đăng nhập
 * (poll /api/auth/session) hoặc khi user đóng cửa sổ.
 */
async function login() {
    // Nếu đã đăng nhập rồi thì trả luôn.
    const pre = await getStatus();
    if (pre.connected) {
        await ensureWarmWindow();
        return pre;
    }
    const win = new electron_1.BrowserWindow({
        width: 480,
        height: 720,
        title: "Đăng nhập ChatGPT",
        autoHideMenuBar: true,
        webPreferences: {
            partition: PARTITION,
            sandbox: true,
            contextIsolation: true,
        },
    });
    win.webContents.setUserAgent(getUA());
    await win.loadURL(`${exports.ORIGIN}/auth/login`);
    return await new Promise((resolve) => {
        let done = false;
        const finish = async (closeWin) => {
            if (done)
                return;
            const st = await getStatus();
            if (st.connected || closeWin) {
                done = true;
                clearInterval(timer);
                if (!win.isDestroyed() && closeWin)
                    win.close();
                if (st.connected)
                    await ensureWarmWindow();
                resolve(st);
            }
        };
        const timer = setInterval(() => void finish(false), 2000);
        win.on("closed", () => {
            clearInterval(timer);
            if (!done) {
                done = true;
                void getStatus().then(resolve);
            }
        });
    });
}
/**
 * Nhập thủ công session token (cookie `__Secure-next-auth.session-token`) lấy từ Chrome thật.
 * Dùng khi tài khoản đăng nhập bằng Google (Google chặn webview nhúng nên không login in-app được).
 * Sau khi set cookie, cửa sổ ẩn nạp chatgpt.com để Chromium tự lấy cf_clearance.
 */
async function importSessionToken(token) {
    const value = (token || "").trim();
    if (!value)
        throw new ChatGPTError("CHATGPT_AUTH", "Token rỗng");
    const s = ses();
    // Cookie có prefix __Secure- → bắt buộc secure + đặt từ URL https.
    await s.cookies.set({
        url: exports.ORIGIN,
        name: "__Secure-next-auth.session-token",
        value,
        domain: "chatgpt.com",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
    });
    await ensureWarmWindow();
    // Cho cửa sổ ẩn vài giây để vượt Cloudflare (lấy cf_clearance) trước khi kiểm tra.
    const status = await getStatus();
    return status;
}
/** Inject danh sách cookie (lấy từ trình duyệt thật) vào partition ChatGPT. */
async function importCookies(cookies) {
    const s = ses();
    // XOÁ cookie cũ trong partition trước khi inject: các lần đăng nhập/thử trước có thể để lại cookie
    // rác (analytics…) → tích luỹ làm header `Cookie` phình → /api/auth/session trả 431. Partition này
    // DÀNH RIÊNG cho ChatGPT nên xoá sạch cookie là an toàn (chỉ cần bộ cookie mới inject bên dưới).
    try {
        await s.clearStorageData({ storages: ["cookies"] });
    }
    catch { /* ignore */ }
    for (const c of cookies) {
        try {
            await s.cookies.set({
                url: c.url,
                name: c.name,
                value: c.value,
                domain: c.domain,
                path: c.path,
                secure: c.secure,
                httpOnly: c.httpOnly,
                expirationDate: c.expirationDate,
                sameSite: c.sameSite,
            });
        }
        catch {
            // Một số cookie có thể bị từ chối (prefix/domain) — bỏ qua, miễn là session-token vào được.
        }
    }
}
/**
 * Đăng nhập qua Chrome/Edge thật (Google không chặn trình duyệt thật), tự đọc cookie và inject.
 */
async function loginExternal() {
    const result = await (0, browser_login_js_1.loginViaRealBrowser)();
    if (!result.ok) {
        return { connected: false, reason: result.reason };
    }
    // Dùng đúng UA của trình duyệt thật để cf_clearance khớp khi gọi từ Electron.
    if (result.userAgent)
        setUA(result.userAgent);
    await importCookies(result.cookies);
    // Tạo lại cửa sổ ẩn với UA mới để làm mới cf_clearance đúng UA.
    disposeChatGPT();
    await ensureWarmWindow();
    // Cửa sổ ẩn có thể còn đang vượt Cloudflare → thử lại vài lần.
    let st = { connected: false };
    for (let i = 0; i < 5; i++) {
        st = await getStatus();
        if (st.connected)
            break;
        await new Promise((r) => setTimeout(r, 2000));
    }
    return { ...st, reason: st.connected ? undefined : "VERIFY_FAILED" };
}
/** Đăng xuất: xoá toàn bộ cookie/storage của partition ChatGPT. */
async function logout() {
    const s = ses();
    try {
        await s.clearStorageData();
    }
    catch {
        /* ignore */
    }
    if (warmWindow && !warmWindow.isDestroyed()) {
        warmWindow.close();
        warmWindow = null;
    }
}
function disposeChatGPT() {
    if (warmWindow && !warmWindow.isDestroyed()) {
        warmWindow.close();
        warmWindow = null;
    }
}
// Giữ tham chiếu app để tránh tree-shaking module phụ khi đóng gói.
void electron_1.app;
