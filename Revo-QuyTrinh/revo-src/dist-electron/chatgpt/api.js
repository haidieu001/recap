"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.complete = complete;
exports.generateImage = generateImage;
exports.deleteConversation = deleteConversation;
exports.generateImageWithReference = generateImageWithReference;
/**
 * ChatGPT API (chức năng): hoàn thành hội thoại (dịch/kịch bản/SEO/ý tưởng) + Proof-of-Work sentinel
 * + tạo ảnh. TÁCH RIÊNG khỏi session.ts (chỉ lo vòng đời phiên: đăng nhập/cookie/cửa sổ ấm/trạng thái).
 *
 * Mọi request nghiệp vụ chạy qua `pageFetch` (fetch TRONG trang chatgpt.com) do session.ts cung cấp —
 * Cloudflare coi là request thật của trình duyệt. Xem session.ts để hiểu vì sao KHÔNG dùng session.fetch.
 *
 * LƯU Ý: đây là endpoint nội bộ KHÔNG chính thức của ChatGPT, có thể đổi/khoá bất cứ lúc nào và có
 * rủi ro với tài khoản. Mọi lỗi ném ra dạng có mã (CHATGPT_*) để backend báo rõ cho user.
 */
const electron_1 = require("electron");
const node_crypto_1 = require("node:crypto");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const sha3_js_1 = require("./sha3.js");
const session_js_1 = require("./session.js");
// ----------------- Sentinel / Proof-of-Work -----------------
// Port từ project reverse-engineering công khai (ChatGPTReversed). Thuật toán có thể lỗi thời
// nếu OpenAI đổi cơ chế — khi đó request sẽ fail và backend báo rõ cho user.
// LƯU Ý: sha3-512 phải dùng impl thuần JS (sha3.ts) vì Electron/BoringSSL không có
// crypto.createHash('sha3-512') (ném "Digest method not supported").
function fakeSentinelToken() {
    const config = [
        (0, node_crypto_1.randomInt)(3000, 6000),
        new Date().toUTCString().replace("GMT", "GMT+0100 (Central European Time)"),
        4294705152,
        0,
        (0, session_js_1.getUA)(),
        "en-US",
        "en",
        401,
        "mediaSession",
        "location",
        "scrollX",
        (Math.random() * 4000 + 1000).toFixed(4),
        (0, node_crypto_1.randomUUID)(),
        "",
        12,
        1700000000000,
    ];
    return "gAAAAAC" + Buffer.from(JSON.stringify(config)).toString("base64");
}
function solveProofToken(seed, difficulty) {
    const cores = [8, 12, 16, 24];
    const screens = [3000, 4000, 6000];
    const core = cores[(0, node_crypto_1.randomInt)(0, cores.length)];
    const screen = screens[(0, node_crypto_1.randomInt)(0, screens.length)];
    const now = new Date(Date.now() - 8 * 3600 * 1000);
    const parseTime = now.toUTCString().replace("GMT", "GMT+0100 (Central European Time)");
    const config = [core + screen, parseTime, 4294705152, 0, (0, session_js_1.getUA)()];
    const diffLen = difficulty.length;
    for (let i = 0; i < 200000; i++) {
        config[3] = i;
        const base = Buffer.from(JSON.stringify(config)).toString("base64");
        // Electron/BoringSSL không có createHash('sha3-512') → dùng impl thuần JS (xem sha3.ts).
        const hash = (0, sha3_js_1.sha3_512Hex)(seed + base);
        if (hash.substring(0, diffLen) <= difficulty) {
            return "gAAAAAB" + base;
        }
    }
    // Không giải được trong giới hạn → token fallback (thường bị từ chối, để backend báo lỗi rõ).
    const fb = Buffer.from(`"${seed}"`).toString("base64");
    return "gAAAAABwQ8Lk5FbGpA2NcR9dShT6gYjU7VxZ4D" + fb;
}
async function getChatRequirements(accessToken) {
    const resp = await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/sentinel/chat-requirements`, {
        method: "POST",
        headers: (0, session_js_1.baseHeaders)({ authorization: `Bearer ${accessToken}` }),
        body: JSON.stringify({ p: fakeSentinelToken() }),
        credentials: "include",
    });
    if (resp.status === 401 || resp.status === 403) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", `chat-requirements ${resp.status}`);
    }
    if (!resp.ok) {
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `chat-requirements HTTP ${resp.status}`);
    }
    const data = await resp.json().catch(() => ({}));
    if (!data || !data.token || !data.proofofwork) {
        throw new session_js_1.ChatGPTError("CHATGPT_BAD_RESPONSE", "Thiếu token/proofofwork");
    }
    const proof = solveProofToken(data.proofofwork.seed, data.proofofwork.difficulty);
    return { token: data.token, proof };
}
function conversationBody(prompt, model, conv, opts) {
    const body = {
        action: "next",
        messages: [
            {
                id: (0, node_crypto_1.randomUUID)(),
                author: { role: "user" },
                create_time: Date.now() / 1000,
                content: { content_type: "text", parts: [prompt] },
                metadata: {},
            },
        ],
        parent_message_id: conv?.parentMessageId || "client-created-root",
        model: model || "auto",
        timezone_offset_min: -420,
        suggestions: [],
        // Temporary Chat (history_and_training_disabled=true) KHÔNG cho tạo ảnh ("I can't generate images
        // in this chat environment"). Tạo ảnh phải là chat thường → truyền temporaryChat=false.
        history_and_training_disabled: opts?.temporaryChat ?? true,
        conversation_mode: { kind: "primary_assistant" },
        supports_buffering: true,
    };
    // Nối tiếp hội thoại cũ → kèm conversation_id (lượt đầu không có để server tạo mới).
    if (conv?.conversationId)
        body.conversation_id = conv.conversationId;
    return body;
}
/**
 * Parse SSE của /backend-api/conversation → text cuối cùng của assistant + định danh hội thoại
 * (conversation_id ở event + id message assistant gần nhất để làm parent cho lượt sau).
 */
function parseConversationSSE(raw) {
    let result = "";
    let conversationId = "";
    let parentMessageId = "";
    for (const line of raw.split("\n")) {
        if (!line.startsWith("data:"))
            continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]")
            continue;
        let json;
        try {
            json = JSON.parse(dataStr);
        }
        catch {
            continue;
        }
        if (typeof json.conversation_id === "string" && json.conversation_id) {
            conversationId = json.conversation_id;
        }
        if (json.message && json.message.content && Array.isArray(json.message.content.parts)) {
            const p = json.message.content.parts[0];
            if (typeof p === "string")
                result = p;
            // id message assistant → parent_message_id cho lượt kế tiếp.
            if (json.message.author && json.message.author.role === "assistant" &&
                typeof json.message.id === "string" && json.message.id) {
                parentMessageId = json.message.id;
            }
        }
        else if (json.o === "append" && json.p === "/message/content/parts/0") {
            result += json.v;
        }
        else if (Array.isArray(json.v)) {
            for (const op of json.v) {
                if (op.o === "append" && op.p === "/message/content/parts/0")
                    result += op.v;
            }
        }
        else if (json.v && typeof json.v === "string" && json.p === undefined && json.o === undefined) {
            // một số stream gửi delta thuần {v: "..."}
            result += json.v;
        }
    }
    const conversation = conversationId && parentMessageId ? { conversationId, parentMessageId } : null;
    return { text: result.trim(), conversation };
}
/**
 * Gửi 1 prompt tới ChatGPT (đăng nhập), trả về text + định danh hội thoại. Ném ChatGPTError khi lỗi.
 *
 * `conv` (tùy chọn): nối tiếp hội thoại trước để GIỮ NGỮ CẢNH (storyboard cắt nhiều batch trên cùng
 * phiên). Trả về `conversation` để lượt sau truyền lại.
 */
async function complete(prompt, model = "auto", conv) {
    // GIỮ ĐÚNG như bản gốc chạy được: kiểm tra đăng nhập rồi warmUp() (hâm nóng cửa sổ) TRƯỚC khi gửi
    // sentinel/conversation — bảo đảm cf_clearance sẵn sàng cho request. KHÔNG đổi luồng này nữa.
    const status = await (0, session_js_1.getStatus)();
    if (!status.connected || !status.accessToken) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", "Chưa đăng nhập ChatGPT");
    }
    await (0, session_js_1.warmUp)();
    const req = await getChatRequirements(status.accessToken);
    const resp = await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/conversation`, {
        method: "POST",
        headers: (0, session_js_1.baseHeaders)({
            authorization: `Bearer ${status.accessToken}`,
            accept: "text/event-stream",
            "openai-sentinel-chat-requirements-token": req.token,
            "openai-sentinel-proof-token": req.proof,
        }),
        body: JSON.stringify(conversationBody(prompt, model, conv)),
        credentials: "include",
    });
    if (resp.status === 401 || resp.status === 403) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", `conversation ${resp.status}`);
    }
    if (resp.status === 429) {
        throw new session_js_1.ChatGPTError("CHATGPT_RATE_LIMIT", "Hết hạn mức ChatGPT (429)");
    }
    if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `conversation HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
    }
    const raw = await resp.text();
    // Trả HTML (Cloudflare challenge / redirect login) thay vì SSE → coi như mất phiên.
    if (raw.trimStart().startsWith("<")) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", "ChatGPT trả HTML (phiên hết hạn / Cloudflare?)");
    }
    const parsed = parseConversationSSE(raw);
    if (!parsed.text) {
        // Dump raw để chẩn đoán + nhét snippet vào message hiện ngay trong Nhật ký app (giống Gemini).
        let dumpInfo = "";
        try {
            const dumpPath = node_path_1.default.join(electron_1.app.getPath("userData"), "chatgpt-bad-response.txt");
            node_fs_1.default.writeFileSync(dumpPath, raw, "utf8");
            dumpInfo = ` [đã ghi ${dumpPath}]`;
        }
        catch {
            /* ignore */
        }
        const snippet = raw.replace(/\s+/g, " ").trim().slice(0, 280);
        throw new session_js_1.ChatGPTError("CHATGPT_BAD_RESPONSE", `Không trích xuất được nội dung trả lời (prompt ${prompt.length} ký tự, raw ${raw.length}B)${dumpInfo}: ${snippet}`);
    }
    return parsed;
}
// ----------------- Tạo ảnh (GPT-Image / DALL·E qua phiên đăng nhập) -----------------
// ChatGPT KHÔNG tạo video, nhưng CÓ tạo ảnh bằng công cụ tạo ảnh (GPT-Image / 4o) trong tài khoản
// đăng nhập. Cơ chế: gửi 1 prompt tới /backend-api/conversation (GIỐNG complete) yêu cầu tạo ảnh;
// model tự dùng tool tạo ảnh và trả về "image_asset_pointer" trong SSE. Ta trích các pointer đó, gọi
// /backend-api/files/{id}/download lấy download_url, rồi tải ảnh về (trả dataURL base64).
//
// LƯU Ý: endpoint nội bộ KHÔNG chính thức — cấu trúc SSE có thể đổi. Parser cố ý "khoan dung" (quét
// MỌI asset_pointer trong raw) để bền hơn với thay đổi nhỏ. Tạo ảnh mất ~15–90s: request giữ mở tới
// khi ảnh xong (giống complete), backend đặt timeout rộng tay.
// Prefix ra lệnh cho model tạo ĐÚNG 1 ảnh, đúng khung hình, không chữ/watermark. {aspect} thay bằng
// 16:9 / 9:16 / 1:1. Chỉnh không cần build lại qua ENV.
const IMAGE_PREFIX = process.env.CHATGPT_IMAGE_PREFIX ??
    "Generate exactly ONE image with aspect ratio {aspect}. No text, no captions, no watermark, " +
        "photorealistic unless the description says otherwise. Reply with only the image. " +
        "Image description: ";
function imagePrompt(prompt, aspect) {
    const asp = aspect === "9:16" ? "9:16" : aspect === "1:1" ? "1:1" : "16:9";
    return IMAGE_PREFIX.replace("{aspect}", asp) + (prompt || "").trim();
}
/** Trích MỌI asset_pointer (ảnh model tạo) từ raw SSE, giữ thứ tự & bỏ trùng. */
function extractImagePointers(raw) {
    const out = [];
    const seen = new Set();
    const re = /"asset_pointer"\s*:\s*"([^"]+)"/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
        const p = m[1];
        // Chỉ lấy pointer trỏ file (ảnh model tạo / upload), bỏ mọi thứ lạ.
        if (p && p.includes("://") && !seen.has(p)) {
            seen.add(p);
            out.push(p);
        }
    }
    return out;
}
/** file-service://file-XXXX | sediment://file_XXXX → id = phần sau "://" (bỏ query). */
function fileIdFromPointer(pointer) {
    const idx = pointer.indexOf("://");
    const id = idx >= 0 ? pointer.slice(idx + 3) : pointer;
    return id.split("?")[0];
}
/** Tải 1 file ảnh model tạo về dạng dataURL. */
async function downloadImageFile(accessToken, fileId) {
    const metaResp = await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/files/${encodeURIComponent(fileId)}/download`, { method: "GET", headers: (0, session_js_1.baseHeaders)({ authorization: `Bearer ${accessToken}` }), credentials: "include" });
    if (metaResp.status === 401 || metaResp.status === 403) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", `files/download ${metaResp.status}`);
    }
    if (!metaResp.ok) {
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `files/download HTTP ${metaResp.status}`);
    }
    const meta = await metaResp.json().catch(() => ({}));
    const url = meta?.download_url || meta?.url;
    if (!url) {
        throw new session_js_1.ChatGPTError("CHATGPT_BAD_RESPONSE", `Thiếu download_url cho file ${fileId}`);
    }
    const binResp = await (0, session_js_1.sessionFetch)(url, { method: "GET", credentials: "include" });
    if (!binResp.ok) {
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `Tải ảnh HTTP ${binResp.status}`);
    }
    const buf = Buffer.from(await binResp.arrayBuffer());
    const contentType = binResp.headers.get("content-type") || "image/png";
    return `data:${contentType};base64,${buf.toString("base64")}`;
}
// Tạo ảnh GPT-4o thường BẤT ĐỒNG BỘ: response đầu chỉ báo "Processing image… this might take a bit"
// (chưa có asset_pointer). Ảnh xong SAU đó → phải POLL lại hội thoại tới khi có ảnh.
const IMAGE_POLL_INTERVAL_MS = 4000;
const IMAGE_POLL_TIMEOUT_MS = 220000; // < timeout backend (300s)
/** GET /backend-api/conversation/{id} → JSON đầy đủ (chứa message ảnh khi đã xong). */
async function fetchConversationRaw(accessToken, conversationId) {
    const resp = await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/conversation/${encodeURIComponent(conversationId)}`, { method: "GET", headers: (0, session_js_1.baseHeaders)({ authorization: `Bearer ${accessToken}` }), credentials: "include" });
    if (resp.status === 401 || resp.status === 403) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", `conversation GET ${resp.status}`);
    }
    if (!resp.ok)
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `conversation GET HTTP ${resp.status}`);
    return await resp.text();
}
/** Poll hội thoại tới khi thấy asset_pointer (ảnh async đã xong) hoặc hết giờ. */
async function pollConversationForImages(accessToken, conversationId) {
    const deadline = Date.now() + IMAGE_POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, IMAGE_POLL_INTERVAL_MS));
        let convRaw = "";
        try {
            convRaw = await fetchConversationRaw(accessToken, conversationId);
        }
        catch {
            continue; // lỗi mạng tạm — thử lại vòng sau
        }
        const pointers = extractImagePointers(convRaw);
        if (pointers.length)
            return pointers;
    }
    return [];
}
/** Tải 1 ảnh với vài lần thử lại (file có thể vừa xong, /download chưa sẵn ngay). */
async function downloadImageWithRetry(accessToken, fileId) {
    let lastErr = null;
    for (let i = 0; i < 3; i++) {
        try {
            return await downloadImageFile(accessToken, fileId);
        }
        catch (e) {
            lastErr = e;
            await new Promise((r) => setTimeout(r, 2000));
        }
    }
    throw lastErr instanceof session_js_1.ChatGPTError
        ? lastErr
        : new session_js_1.ChatGPTError("CHATGPT_NETWORK", `Tải ảnh lỗi: ${String(lastErr)}`);
}
/**
 * Gửi 1 body hội thoại (đã dựng sẵn) yêu cầu tạo ảnh, parse SSE, tải ảnh về. Dùng chung cho
 * generateImage (text→image) và generateImageWithReference (có ảnh tham chiếu).
 */
async function runImageConversation(body) {
    const status = await (0, session_js_1.getStatus)();
    if (!status.connected || !status.accessToken) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", "Chưa đăng nhập ChatGPT");
    }
    await (0, session_js_1.warmUp)();
    const req = await getChatRequirements(status.accessToken);
    const resp = await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/conversation`, {
        method: "POST",
        headers: (0, session_js_1.baseHeaders)({
            authorization: `Bearer ${status.accessToken}`,
            accept: "text/event-stream",
            "openai-sentinel-chat-requirements-token": req.token,
            "openai-sentinel-proof-token": req.proof,
        }),
        body: JSON.stringify(body),
        credentials: "include",
    });
    if (resp.status === 401 || resp.status === 403) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", `conversation ${resp.status}`);
    }
    if (resp.status === 429) {
        throw new session_js_1.ChatGPTError("CHATGPT_RATE_LIMIT", "Hết hạn mức tạo ảnh ChatGPT (429)");
    }
    if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `conversation HTTP ${resp.status}: ${errBody.slice(0, 200)}`);
    }
    const raw = await resp.text();
    if (raw.trimStart().startsWith("<")) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", "ChatGPT trả HTML (phiên hết hạn / Cloudflare?)");
    }
    // Tạo ảnh chạy CHAT THƯỜNG (có lưu lịch sử) → luôn tự XOÁ hội thoại sau khi xong (thành công hay
    // không) để không để lại vết trong tài khoản ChatGPT của user.
    const parsed = parseConversationSSE(raw);
    const convId = parsed.conversation?.conversationId || "";
    try {
        let pointers = extractImagePointers(raw);
        // BẤT ĐỒNG BỘ: response đầu chỉ báo "đang xử lý" (chưa có ảnh) → poll hội thoại tới khi ảnh xong.
        if (!pointers.length && convId) {
            pointers = await pollConversationForImages(status.accessToken, convId);
        }
        if (!pointers.length) {
            // Vẫn không có ảnh sau khi chờ → model từ chối / kiểm duyệt / hết giờ. Dump + trích text báo rõ.
            let dumpInfo = "";
            try {
                const dumpPath = node_path_1.default.join(electron_1.app.getPath("userData"), "chatgpt-image-bad.txt");
                node_fs_1.default.writeFileSync(dumpPath, raw, "utf8");
                dumpInfo = ` [đã ghi ${dumpPath}]`;
            }
            catch {
                /* ignore */
            }
            const snippet = (parsed.text || raw.replace(/\s+/g, " ").trim()).slice(0, 280);
            throw new session_js_1.ChatGPTError("CHATGPT_BAD_RESPONSE", `ChatGPT không trả ảnh (raw ${raw.length}B)${dumpInfo}: ${snippet}`);
        }
        const images = [];
        let lastErr = null;
        for (const p of pointers) {
            try {
                images.push(await downloadImageWithRetry(status.accessToken, fileIdFromPointer(p)));
            }
            catch (e) {
                lastErr = e;
            }
        }
        if (!images.length) {
            if (lastErr instanceof session_js_1.ChatGPTError)
                throw lastErr;
            throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `Không tải được ảnh ChatGPT: ${String(lastErr)}`);
        }
        // Đã xoá hội thoại (finally) → trả conversation=null (không dùng để nối tiếp nữa).
        return { images, conversation: null };
    }
    finally {
        if (convId)
            await deleteConversationWith(status.accessToken, convId);
    }
}
/**
 * Tạo ảnh TỪ MÔ TẢ VĂN BẢN bằng ChatGPT (GPT-Image / 4o).
 * @param prompt mô tả ảnh cần tạo (tiếng Anh khuyến nghị).
 * @param opts   aspect (16:9|9:16|1:1), model, nối tiếp hội thoại.
 */
async function generateImage(prompt, opts = {}) {
    const model = opts.model || process.env.CHATGPT_IMAGE_MODEL || "auto";
    // temporaryChat=false: tạo ảnh KHÔNG chạy được trong Temporary Chat.
    const body = conversationBody(imagePrompt(prompt, opts.aspect), model, opts.conversation, {
        temporaryChat: false,
    });
    return runImageConversation(body);
}
// ----------------- Xoá hội thoại (dọn lịch sử sau khi tạo nội dung/ảnh) -----------------
// ChatGPT: "xoá" hội thoại = PATCH /backend-api/conversation/{id} {is_visible:false} (giống nút Delete
// trên web). Dùng để tự dọn hội thoại sau khi tạo ảnh (chat thường có lưu) hoặc sau khi tạo nội dung.
async function deleteConversationWith(accessToken, conversationId) {
    if (!conversationId)
        return;
    try {
        await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/conversation/${encodeURIComponent(conversationId)}`, {
            method: "PATCH",
            headers: (0, session_js_1.baseHeaders)({ authorization: `Bearer ${accessToken}` }),
            body: JSON.stringify({ is_visible: false }),
            credentials: "include",
        });
    }
    catch {
        /* best-effort — dọn dẹp, không được làm hỏng luồng chính */
    }
}
/** Xoá 1 hội thoại ChatGPT theo conversationId (best-effort). */
async function deleteConversation(conversationId) {
    if (!conversationId)
        return;
    const status = await (0, session_js_1.getStatus)();
    if (!status.connected || !status.accessToken)
        return;
    await deleteConversationWith(status.accessToken, conversationId);
}
// ----------------- Upload ảnh tham chiếu (cho image-to-image) -----------------
function guessMime(name) {
    const ext = name.toLowerCase().split(".").pop() || "";
    if (ext === "jpg" || ext === "jpeg")
        return "image/jpeg";
    if (ext === "webp")
        return "image/webp";
    if (ext === "gif")
        return "image/gif";
    return "image/png";
}
/** Đọc byte + mime + tên của 1 ảnh tham chiếu (dataURL hoặc đường dẫn file). */
function readRefBytes(ref) {
    if (ref.startsWith("data:")) {
        const comma = ref.indexOf(",");
        const header = ref.slice(5, comma); // vd "image/png;base64"
        const mime = header.split(";")[0] || "image/png";
        const buf = Buffer.from(ref.slice(comma + 1), "base64");
        const ext = mime.split("/")[1] || "png";
        return { buf, mime, name: `ref-${(0, node_crypto_1.randomUUID)()}.${ext}` };
    }
    const buf = node_fs_1.default.readFileSync(ref);
    return { buf, mime: guessMime(ref), name: node_path_1.default.basename(ref) };
}
/** Kích thước ảnh (PNG/JPEG); không đọc được → 1024×1024 (đủ cho metadata attachment). */
function imageDimensions(buf) {
    try {
        // PNG: signature + IHDR width/height ở offset 16..24 (big-endian).
        if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
            return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        }
        // JPEG: quét các SOF marker để lấy width/height.
        if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
            let off = 2;
            while (off + 9 < buf.length) {
                if (buf[off] !== 0xff) {
                    off++;
                    continue;
                }
                const marker = buf[off + 1];
                const len = buf.readUInt16BE(off + 2);
                // SOF0..SOF15 (trừ DHT/DAC/RSTn) chứa kích thước.
                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
                }
                off += 2 + len;
            }
        }
    }
    catch {
        /* ignore */
    }
    return { width: 1024, height: 1024 };
}
/** Upload 1 ảnh tham chiếu vào tài khoản ChatGPT (multimodal) → trả file_id để đính vào tin nhắn. */
async function uploadReference(accessToken, ref) {
    const { buf, mime, name } = readRefBytes(ref);
    const { width, height } = imageDimensions(buf);
    // 1) Xin slot upload.
    const createResp = await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/files`, {
        method: "POST",
        headers: (0, session_js_1.baseHeaders)({ authorization: `Bearer ${accessToken}` }),
        body: JSON.stringify({
            file_name: name,
            file_size: buf.length,
            use_case: "multimodal",
            timezone_offset_min: -420,
            reset_rate_limits: false,
        }),
        credentials: "include",
    });
    if (!createResp.ok) {
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `files(create) HTTP ${createResp.status}`);
    }
    const created = await createResp.json().catch(() => ({}));
    const uploadUrl = created?.upload_url;
    const fileId = created?.file_id;
    if (!uploadUrl || !fileId) {
        throw new session_js_1.ChatGPTError("CHATGPT_BAD_RESPONSE", "files(create) thiếu upload_url/file_id");
    }
    // 2) PUT byte lên Azure blob.
    // Electron fetch chấp nhận Buffer/Uint8Array khi PUT nhị phân; kiểu BodyInit của lib DOM lại hẹp hơn
    // nên ép kiểu ở đây (runtime OK).
    const putInit = {
        method: "PUT",
        headers: { "x-ms-blob-type": "BlockBlob", "content-type": mime },
        body: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    };
    const putResp = await (0, session_js_1.sessionFetch)(uploadUrl, putInit);
    if (!putResp.ok) {
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `upload PUT HTTP ${putResp.status}`);
    }
    // 3) Xác nhận đã upload xong.
    const doneResp = await (0, session_js_1.sessionFetch)(`${session_js_1.ORIGIN}/backend-api/files/${encodeURIComponent(fileId)}/uploaded`, { method: "POST", headers: (0, session_js_1.baseHeaders)({ authorization: `Bearer ${accessToken}` }), body: "{}", credentials: "include" });
    if (!doneResp.ok) {
        throw new session_js_1.ChatGPTError("CHATGPT_NETWORK", `files(uploaded) HTTP ${doneResp.status}`);
    }
    return { fileId, mime, name, size: buf.length, width, height };
}
/** Dựng body hội thoại multimodal (ảnh tham chiếu + prompt). */
function imageRefBody(promptText, model, refs, conv) {
    const parts = refs.map((r) => ({
        content_type: "image_asset_pointer",
        asset_pointer: `file-service://${r.fileId}`,
        size_bytes: r.size,
        width: r.width,
        height: r.height,
    }));
    parts.push(promptText);
    const body = {
        action: "next",
        messages: [
            {
                id: (0, node_crypto_1.randomUUID)(),
                author: { role: "user" },
                create_time: Date.now() / 1000,
                content: { content_type: "multimodal_text", parts },
                metadata: {
                    attachments: refs.map((r) => ({
                        id: r.fileId,
                        name: r.name,
                        mimeType: r.mime,
                        width: r.width,
                        height: r.height,
                        size: r.size,
                    })),
                },
            },
        ],
        parent_message_id: conv?.parentMessageId || "client-created-root",
        model: model || "auto",
        timezone_offset_min: -420,
        suggestions: [],
        // Chat thường (KHÔNG Temporary Chat) để bật tạo ảnh.
        history_and_training_disabled: false,
        conversation_mode: { kind: "primary_assistant" },
        supports_buffering: true,
    };
    if (conv?.conversationId)
        body.conversation_id = conv.conversationId;
    return body;
}
/**
 * Tạo ảnh TỪ VĂN BẢN + (các) ẢNH THAM CHIẾU bằng ChatGPT (image-to-image / edit / giữ nhân vật).
 * @param prompt          mô tả thay đổi/ảnh mong muốn.
 * @param referenceImages danh sách ảnh tham chiếu (dataURL hoặc đường dẫn file).
 * @param opts            aspect / model / nối tiếp hội thoại.
 */
async function generateImageWithReference(prompt, referenceImages, opts = {}) {
    const status = await (0, session_js_1.getStatus)();
    if (!status.connected || !status.accessToken) {
        throw new session_js_1.ChatGPTError("CHATGPT_AUTH", "Chưa đăng nhập ChatGPT");
    }
    await (0, session_js_1.warmUp)();
    const refs = [];
    for (const ref of referenceImages || []) {
        if (!ref)
            continue;
        refs.push(await uploadReference(status.accessToken, ref));
    }
    const model = opts.model || process.env.CHATGPT_IMAGE_MODEL || "auto";
    const body = refs.length
        ? imageRefBody(imagePrompt(prompt, opts.aspect), model, refs, opts.conversation)
        : conversationBody(imagePrompt(prompt, opts.aspect), model, opts.conversation, { temporaryChat: false });
    return runImageConversation(body);
}
