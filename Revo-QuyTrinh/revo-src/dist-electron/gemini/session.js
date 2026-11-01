"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GeminiError = void 0;
exports.setUA = setUA;
exports.getStatus = getStatus;
exports.importCookies = importCookies;
exports.loginExternal = loginExternal;
exports.logout = logout;
exports.complete = complete;
exports.deleteConversation = deleteConversation;
exports.disposeGemini = disposeGemini;
/**
 * Gemini session controller (đăng nhập bằng tài khoản Google của user, KHÔNG dùng API key).
 *
 * Ý tưởng giống module chatgpt: tận dụng trình duyệt Chromium của Electron.
 *  - Một `session partition` riêng (`persist:gemini`) giữ cookie đăng nhập Google
 *    (__Secure-1PSID / __Secure-1PSIDTS / __Secure-1PSIDCC / SID / HSID / SSID / NID...).
 *    User đăng nhập 1 lần qua trình duyệt thật (Google chặn webview nhúng) → cookie được inject
 *    vào partition và lưu bền vững.
 *  - Khi cần gọi Gemini, ta dùng `session.fetch` (đi qua network stack Chromium, tự kèm cookie của
 *    partition). KHÁC ChatGPT: Gemini KHÔNG có proof-of-work; thay vào đó cần token `SNlM0e` ("at")
 *    trích từ HTML trang /app, và gọi endpoint batchexecute `StreamGenerate` (form-urlencoded).
 *
 * LƯU Ý: đây là endpoint nội bộ KHÔNG chính thức của Gemini, có thể đổi/khoá bất cứ lúc nào và có
 * rủi ro với tài khoản. Cookie `__Secure-1PSIDTS` xoay liên tục → giữ warm window + lấy lại SNlM0e
 * mỗi request. Mọi lỗi ném ra dạng có mã (GEMINI_*) để backend báo rõ cho user.
 */
const electron_1 = require("electron");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const browser_login_js_1 = require("./browser-login.js");
const PARTITION = "persist:gemini";
const ORIGIN = "https://gemini.google.com";
const APP_URL = `${ORIGIN}/app`;
const STREAM_URL = `${ORIGIN}/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate`;
const DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36";
/**
 * Header chọn model Gemini web (x-goog-ext-525001261-jspb) — khớp picker 3.x trên gemini.google.com:
 * "3.1 Flash-Lite", "3.5 Flash" (mặc định), "3.1 Pro".
 *
 * Giá trị là 1 chuỗi JSPB chứa "hash model" do Google quy định, KHÁC nhau theo model và CÓ THỂ ĐỔI.
 * Hiện CHƯA xác định giá trị thật cho dòng 3.x → để trống: khi không có header, Gemini dùng đúng
 * model đang chọn sẵn trên tài khoản (mặc định 3.5 Flash). Khi capture được giá trị thật từ request
 * thật của trình duyệt (DevTools → Network → StreamGenerate → request header), điền vào đây để bật
 * chuyển model trong app.
 */
const MODEL_HEADER = "x-goog-ext-525001261-jspb";
const MODEL_HEADER_VALUES = {
// "flash-lite-3.1": '[1,null,null,null,"..."]',
// "flash-3.5": '[1,null,null,null,"..."]',
// "pro-3.1": '[1,null,null,null,"..."]',
};
const DEFAULT_MODEL = "flash-3.5";
let CURRENT_UA = null;
function uaFile() {
    return node_path_1.default.join(electron_1.app.getPath("userData"), "gemini-ua.txt");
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
class GeminiError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
exports.GeminiError = GeminiError;
let warmWindow = null;
function ses() {
    const s = electron_1.session.fromPartition(PARTITION);
    try {
        s.setUserAgent(getUA());
    }
    catch {
        /* ignore */
    }
    return s;
}
/**
 * Cửa sổ ẩn nạp sẵn gemini.google.com để "giữ ấm" phiên (Chromium tự làm mới cookie 1PSIDTS xoay).
 *
 * Đây CHỈ là tối ưu (không bắt buộc để cookie hoạt động). Vì vậy mọi lỗi tạo cửa sổ phải được
 * NUỐT TRỌN tại đây — không bao giờ ném ra ngoài, tránh làm hỏng cả luồng đăng nhập (đã có lúc
 * báo "Cannot read properties of null (reading 'on')" khi tạo BrowserWindow thất bại sau khi
 * cookie đã được nạp thành công).
 */
async function ensureWarmWindow() {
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
            await win.loadURL(APP_URL);
        }
        catch {
            /* trang có thể redirect/treo nhẹ — bỏ qua */
        }
    }
    catch (e) {
        console.log(`[Gemini] ensureWarmWindow lỗi (bỏ qua): ${e instanceof Error ? e.message : String(e)}`);
        warmWindow = null;
    }
}
/**
 * GET /app và trích các token cần để gọi StreamGenerate. Nếu chưa đăng nhập (redirect về
 * accounts.google.com) sẽ không có SNlM0e → trả null.
 */
async function getAccessContext() {
    try {
        const resp = await ses().fetch(APP_URL, {
            method: "GET",
            headers: { "content-type": "text/plain" },
            credentials: "include",
        });
        if (!resp.ok) {
            console.log(`[Gemini] GET /app HTTP ${resp.status}`);
            return null;
        }
        const html = await resp.text();
        const snlm0e = html.match(/"SNlM0e":"([^"]+)"/)?.[1];
        if (!snlm0e) {
            console.log("[Gemini] /app 200 nhưng không thấy SNlM0e (chưa đăng nhập?)");
            return null;
        }
        const bl = html.match(/"cfb2h":"([^"]+)"/)?.[1] || "";
        const fsid = html.match(/"FdrFJe":"([^"]*?)"/)?.[1] || "";
        return { snlm0e, bl, fsid };
    }
    catch (e) {
        console.log(`[Gemini] /app lỗi: ${e instanceof Error ? e.message : String(e)}`);
        return null;
    }
}
/** Có lấy được SNlM0e ⇒ đã đăng nhập. */
async function getStatus() {
    const ctx = await getAccessContext();
    if (ctx)
        return { connected: true, plan: "Gemini" };
    return { connected: false };
}
/** Inject danh sách cookie (lấy từ trình duyệt thật) vào partition Gemini. */
async function importCookies(cookies) {
    const s = ses();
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
            // Một số cookie có thể bị từ chối (prefix/domain) — bỏ qua, miễn 1PSID vào được.
        }
    }
}
/** Đăng nhập qua Chrome/Edge thật (Google không chặn trình duyệt thật), tự đọc cookie và inject. */
async function loginExternal() {
    let result;
    try {
        result = await (0, browser_login_js_1.loginViaRealBrowser)();
    }
    catch (e) {
        return { connected: false, reason: e instanceof Error ? e.message : String(e) };
    }
    if (!result.ok) {
        return { connected: false, reason: result.reason };
    }
    // Cookie đã lấy được — từ đây mọi lỗi (warm window, fetch verify…) KHÔNG được làm cả đăng nhập
    // thất bại bằng một TypeError thô. Bọc trọn phần xác minh để luôn trả outcome có mã rõ ràng.
    try {
        if (result.userAgent)
            setUA(result.userAgent);
        await importCookies(result.cookies);
        disposeGemini();
        await ensureWarmWindow();
        // Cửa sổ ẩn có thể còn đang nạp /app → thử lại vài lần để chờ SNlM0e xuất hiện.
        let st = { connected: false };
        for (let i = 0; i < 5; i++) {
            st = await getStatus();
            if (st.connected)
                break;
            await new Promise((r) => setTimeout(r, 2000));
        }
        return { ...st, reason: st.connected ? undefined : "VERIFY_FAILED" };
    }
    catch (e) {
        console.log(`[Gemini] loginExternal verify lỗi: ${e instanceof Error ? e.message : String(e)}`);
        // Cookie đã nạp — thử xác minh nhẹ nhàng lần cuối; nếu vẫn lỗi, báo VERIFY_FAILED.
        try {
            const st = await getStatus();
            return { ...st, reason: st.connected ? undefined : "VERIFY_FAILED" };
        }
        catch {
            return { connected: false, reason: "VERIFY_FAILED" };
        }
    }
}
/** Đăng xuất: xoá toàn bộ cookie/storage của partition Gemini. */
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
// ----------------- StreamGenerate (batchexecute) -----------------
function reqId() {
    return Math.floor(100000 + Math.random() * 900000);
}
/**
 * Body `f.req` cho 1 lượt prompt. Nếu `conv` có → nối tiếp hội thoại cũ (giữ ngữ cảnh); nếu không →
 * mở hội thoại mới. Cấu trúc mảng lồng theo định dạng nội bộ của Gemini; CÓ THỂ ĐỔI nếu Google cập nhật.
 */
function buildFreq(prompt, conv) {
    const inner = [
        [prompt, 0, null, null, null, null, 0],
        ["en"],
        conv ? [conv.cid, conv.rid, conv.rcid] : ["", "", ""], // [conversation_id, response_id, choice_id]
        null,
        null,
        null,
        [1],
        0,
        [],
        [],
        1,
        0,
    ];
    return JSON.stringify([null, JSON.stringify(inner)]);
}
/**
 * Trích bộ định danh hội thoại từ payload đã parse: payload[1] = [conversation_id, response_id],
 * payload[4][0][0] = choice_id của lựa chọn đầu. Thiếu bất kỳ phần nào → null (sẽ mở hội thoại mới
 * ở lượt sau). Index nội bộ Gemini CÓ THỂ ĐỔI; thiếu thì hệ thống tự suy biến về "mỗi lượt độc lập".
 */
function extractConversation(payload) {
    try {
        const cid = payload?.[1]?.[0];
        const rid = payload?.[1]?.[1];
        const rcid = payload?.[4]?.[0]?.[0];
        if (typeof cid === "string" && cid && typeof rid === "string" && rid &&
            typeof rcid === "string" && rcid) {
            return { cid, rid, rcid };
        }
    }
    catch {
        /* ignore */
    }
    return null;
}
/**
 * Đệ quy tìm chuỗi "dài nhất, giống câu trả lời nhất" trong cấu trúc mảng lồng.
 *
 * Vì prompt dịch yêu cầu trả về 1 MẢNG JSON [{seq,text}], câu trả lời thật của Gemini gần như luôn
 * là chuỗi dài nhất chứa '[' và ']'. Heuristic này CHỊU ĐƯỢC khi Google đổi vị trí index (nguyên
 * nhân số 1 khiến "đăng nhập được nhưng không dịch được"): thay vì phụ thuộc payload[4][0][1][0].
 */
function deepLongestString(node, bias) {
    let best = "";
    let bestScore = -1;
    const visit = (n) => {
        if (typeof n === "string") {
            const score = n.length + bias(n);
            if (score > bestScore) {
                bestScore = score;
                best = n;
            }
        }
        else if (Array.isArray(n)) {
            for (const c of n)
                visit(c);
        }
        else if (n && typeof n === "object") {
            for (const k of Object.keys(n))
                visit(n[k]);
        }
    };
    visit(node);
    return best;
}
/** Trích text trả lời từ payload đã parse (cấu trúc mảng lồng của batchexecute). */
function extractText(payload) {
    try {
        const cands = payload?.[4];
        if (Array.isArray(cands) && cands.length) {
            const first = cands[0];
            const textArr = first?.[1];
            if (Array.isArray(textArr) && typeof textArr[0] === "string" && textArr[0].trim()) {
                return textArr[0];
            }
            // một số biến thể: text nằm sâu hơn 1 lớp
            if (typeof first?.[1]?.[0]?.[0] === "string" && first[1][0][0].trim()) {
                return first[1][0][0];
            }
        }
    }
    catch {
        /* fallthrough sang heuristic */
    }
    // Fallback chịu-lỗi: chuỗi dài nhất, ưu tiên chuỗi trông như mảng JSON ta yêu cầu.
    const guess = deepLongestString(payload, (s) => s.includes("[") && s.includes("]") && /"?seq"?/.test(s) ? 100000 : 0);
    return guess && guess.trim().length > 1 ? guess : "";
}
/**
 * Parse response batchexecute của StreamGenerate → text trả lời.
 * StreamGenerate stream NHIỀU frame `wrb.fr`, mỗi frame chứa bản trả lời TÍCH LUỸ tới thời điểm đó;
 * frame cuối mới đầy đủ. Vì vậy phải lấy bản DÀI NHẤT, KHÔNG được return ngay chunk đầu (sẽ bị cụt
 * với câu trả lời dài như premium/medium_vn → JSON hỏng → BAD_RESPONSE).
 */
function parseStreamGenerate(raw) {
    const text = raw.replace(/^\)\]\}'\n?/, "");
    let best = "";
    let bestConv = null;
    for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t.startsWith("["))
            continue;
        let outer;
        try {
            outer = JSON.parse(t);
        }
        catch {
            continue;
        }
        if (!Array.isArray(outer))
            continue;
        for (const item of outer) {
            if (!Array.isArray(item) || item[0] !== "wrb.fr")
                continue;
            const payloadStr = item[2];
            if (typeof payloadStr !== "string")
                continue;
            let payload;
            try {
                payload = JSON.parse(payloadStr);
            }
            catch {
                continue;
            }
            const out = extractText(payload);
            if (out && out.length > best.length) {
                best = out;
                // Lấy bộ định danh hội thoại từ ĐÚNG frame có câu trả lời dài nhất (frame cuối/đầy đủ).
                bestConv = extractConversation(payload);
            }
        }
    }
    return { text: best, conversation: bestConv };
}
/**
 * Gửi 1 prompt tới Gemini (đăng nhập), trả về text + bộ định danh hội thoại. Ném GeminiError khi lỗi.
 *
 * `conv` (tùy chọn): nối tiếp hội thoại trước đó để GIỮ NGỮ CẢNH (storyboard cắt nhiều batch trên
 * cùng phiên). Trả về `conversation` để lượt sau truyền lại.
 */
function extractBardError(node) {
    if (!node)
        return null;
    if (Array.isArray(node)) {
        if (node.length === 2 && typeof node[0] === "string" && node[0].includes("BardErrorInfo")) {
            const code = Array.isArray(node[1]) ? node[1][0] : node[1];
            if (typeof code === "number") {
                return { code };
            }
        }
        for (const child of node) {
            const res = extractBardError(child);
            if (res)
                return res;
        }
    }
    else if (typeof node === "object") {
        for (const key of Object.keys(node)) {
            const res = extractBardError(node[key]);
            if (res)
                return res;
        }
    }
    return null;
}
/**
 * Gửi 1 prompt tới Gemini (đăng nhập), trả về text + bộ định danh hội thoại. Ném GeminiError khi lỗi.
 *
 * `conv` (tùy chọn): nối tiếp hội thoại trước đó để GIỮ NGỮ CẢNH (storyboard cắt nhiều batch trên
 * cùng phiên). Trả về `conversation` để lượt sau truyền lại.
 */
async function complete(prompt, model = DEFAULT_MODEL, conv) {
    const ctx = await getAccessContext();
    if (!ctx) {
        throw new GeminiError("GEMINI_AUTH", "Chưa đăng nhập Gemini (hoặc phiên hết hạn)");
    }
    await ensureWarmWindow();
    const params = new URLSearchParams({
        bl: ctx.bl,
        "f.sid": ctx.fsid,
        hl: "en",
        _reqid: String(reqId()),
        rt: "c",
    });
    const body = new URLSearchParams({
        "f.req": buildFreq(prompt, conv),
        at: ctx.snlm0e,
    });
    const headers = {
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "x-same-domain": "1",
    };
    const modelHeader = MODEL_HEADER_VALUES[model];
    if (modelHeader)
        headers[MODEL_HEADER] = modelHeader;
    const resp = await ses().fetch(`${STREAM_URL}?${params.toString()}`, {
        method: "POST",
        headers,
        body: body.toString(),
        credentials: "include",
    });
    if (resp.status === 401 || resp.status === 403) {
        throw new GeminiError("GEMINI_AUTH", `StreamGenerate ${resp.status}`);
    }
    if (resp.status === 429) {
        throw new GeminiError("GEMINI_RATE_LIMIT", "Hết hạn mức Gemini (429)");
    }
    if (!resp.ok) {
        const t = await resp.text().catch(() => "");
        throw new GeminiError("GEMINI_NETWORK", `StreamGenerate HTTP ${resp.status}: ${t.slice(0, 200)}`);
    }
    const raw = await resp.text();
    // Nếu trả về HTML (redirect login) thay vì batchexecute → coi như mất phiên.
    if (raw.trimStart().startsWith("<")) {
        throw new GeminiError("GEMINI_AUTH", "Gemini trả HTML (phiên hết hạn?)");
    }
    // Kiểm tra lỗi có cấu trúc từ Google/Bard.
    // JSON.parse phải bọc try RIÊNG cho TỪNG dòng: response là nhiều frame nối nhau, một frame hỏng/cắt
    // cụt không được phép huỷ việc quét các frame còn lại. Trước đây try bao cả vòng lặp nên chỉ cần
    // dòng đầu hỏng là bỏ sót BardErrorInfo ở dòng sau → lỗi 1155 hiện thành GEMINI_BAD_RESPONSE khó hiểu.
    if (raw.includes("BardErrorInfo")) {
        const text = raw.replace(/^\)\]\}'\n?/, "");
        for (const line of text.split("\n")) {
            const t = line.trim();
            if (!t.startsWith("["))
                continue;
            let outer;
            try {
                outer = JSON.parse(t);
            }
            catch {
                continue; // frame hỏng → bỏ qua, quét frame tiếp theo
            }
            const err = extractBardError(outer);
            if (!err)
                continue;
            if (err.code === 1155) {
                // 1155 = Google quá tải / timeout. KHÁC hẳn hết-hạn-mức (HTTP 429): nó TẠM THỜI, nên phải
                // mang mã riêng để backend tự thử lại có backoff thay vì bỏ cuộc ngay.
                throw new GeminiError("GEMINI_OVERLOAD", "Gemini báo lỗi 1155 (hệ thống Google quá tải hoặc timeout).");
            }
            throw new GeminiError("GEMINI_BAD_RESPONSE", `Gemini trả về lỗi từ hệ thống Google (Mã lỗi: ${err.code}).`);
        }
    }
    const parsed = parseStreamGenerate(raw);
    if (!parsed.text) {
        // Dump raw để chẩn đoán (prompt quá dài? frame lỗi? model "thinking" chỉ trả thoughts?) + nhét
        // snippet vào message để hiện NGAY trong Nhật ký app, khỏi phải đào file.
        let dumpInfo = "";
        try {
            const dumpPath = node_path_1.default.join(electron_1.app.getPath("userData"), "gemini-bad-response.txt");
            node_fs_1.default.writeFileSync(dumpPath, raw, "utf8");
            dumpInfo = ` [đã ghi ${dumpPath}]`;
        }
        catch {
            /* ignore */
        }
        const snippet = raw.replace(/\s+/g, " ").trim().slice(0, 280);
        throw new GeminiError("GEMINI_BAD_RESPONSE", `Không trích xuất được nội dung trả lời (prompt ${prompt.length} ký tự, raw ${raw.length}B)${dumpInfo}: ${snippet}`);
    }
    return parsed;
}
// ----------------- Xoá hội thoại (dọn lịch sử sau khi tạo nội dung) -----------------
// Gemini "xoá" hội thoại qua batchexecute RPC `GzXR5e` (giống nút Delete trên gemini.google.com).
// Dùng để tự dọn hội thoại sau khi tạo nội dung (dịch/SEO/kịch bản). RPC id CÓ THỂ ĐỔI nếu Google cập
// nhật → best-effort, nuốt lỗi (không được làm hỏng luồng chính).
const BATCH_URL = `${ORIGIN}/_/BardChatUi/data/batchexecute`;
const DELETE_RPC = process.env.GEMINI_DELETE_RPC || "GzXR5e";
/** Xoá 1 hội thoại Gemini theo conversation_id ("c_…"). Best-effort. */
async function deleteConversation(cid) {
    const id = (cid || "").trim();
    if (!id)
        return;
    try {
        const ctx = await getAccessContext();
        if (!ctx)
            return;
        const params = new URLSearchParams({
            rpcids: DELETE_RPC,
            "source-path": "/app",
            bl: ctx.bl,
            "f.sid": ctx.fsid,
            hl: "en",
            _reqid: String(reqId()),
            rt: "c",
        });
        const inner = JSON.stringify([id]);
        const freq = JSON.stringify([[[DELETE_RPC, inner, null, "generic"]]]);
        const body = new URLSearchParams({ "f.req": freq, at: ctx.snlm0e });
        await ses().fetch(`${BATCH_URL}?${params.toString()}`, {
            method: "POST",
            headers: {
                "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
                "x-same-domain": "1",
            },
            body: body.toString(),
            credentials: "include",
        });
    }
    catch (e) {
        console.log(`[Gemini] deleteConversation lỗi (bỏ qua): ${e instanceof Error ? e.message : String(e)}`);
    }
}
function disposeGemini() {
    if (warmWindow && !warmWindow.isDestroyed()) {
        warmWindow.close();
        warmWindow = null;
    }
}
// Giữ tham chiếu app để tránh tree-shaking khi đóng gói.
void electron_1.app;
