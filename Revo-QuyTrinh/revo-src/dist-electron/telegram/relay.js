"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.link = link;
exports.status = status;
exports.unlink = unlink;
exports.startTelegramRelay = startTelegramRelay;
exports.stopTelegramRelay = stopTelegramRelay;
// Telegram relay client (main process) — kết nối bot CHÍNH CHỦ qua admin control plane.
// Dùng lại danh tính license: bearer token (loadState) + deviceIdHash. Long-poll lệnh từ relay,
// gọi backend local (sidecar) thực thi, rồi đẩy kết quả (ảnh + nội dung) ngược về relay → Telegram.
// Xem docs/telegram-relay-plan.md. Best-effort: chưa đăng nhập / relay chưa cấu hình → idle.
const node_os_1 = __importDefault(require("node:os"));
const electron_1 = require("electron");
const store_js_1 = require("../license/store.js");
const fingerprint_js_1 = require("../license/fingerprint.js");
const manager_js_1 = require("../license/manager.js");
const cpUrl_js_1 = require("../cpUrl.js");
const CP_BASE = () => (0, cpUrl_js_1.controlPlaneBase)();
const SYNC_MS = 60000;
const IDLE_MS = 15000;
const BACKOFF_MS = 5000;
const IMAGE_WAIT_MS = 120000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const token = () => (0, store_js_1.loadState)().token ?? null;
let running = false;
// ───────────────────────── HTTP: control plane (Bearer) + sidecar (X-Studio-Token) ─────────────────────────
async function cpJson(path, init = {}) {
    const t = token();
    if (!t)
        return { status: 401, data: null };
    const headers = { Authorization: `Bearer ${t}` };
    if (init.body !== undefined)
        headers["Content-Type"] = "application/json";
    const res = await fetch(`${CP_BASE()}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    let data = null;
    try {
        data = (await res.json());
    }
    catch {
        /* 204 No Content */
    }
    return { status: res.status, data };
}
async function postResult(form) {
    const t = token();
    if (!t)
        return;
    await fetch(`${CP_BASE()}/api/desktop/telegram/result`, {
        method: "POST",
        headers: { Authorization: `Bearer ${t}` },
        body: form,
    });
}
async function sidecarFetch(path, init) {
    const sc = (0, manager_js_1.getSidecarInfo)();
    if (!sc)
        throw new Error("sidecar chưa sẵn sàng");
    const headers = new Headers(init?.headers);
    headers.set("X-Studio-Token", sc.token);
    if (init?.body)
        headers.set("Content-Type", "application/json");
    return fetch(`${sc.baseUrl}${path}`, { ...init, headers });
}
async function sidecarJson(path, init) {
    const res = await sidecarFetch(path, init);
    if (!res.ok)
        throw new Error(`sidecar ${path} → ${res.status}`);
    return (await res.json());
}
async function fetchImageBlob(path) {
    try {
        const res = await sidecarFetch(path);
        if (!res.ok)
            return null;
        const buf = await res.arrayBuffer();
        return new Blob([buf], { type: res.headers.get("content-type") || "image/png" });
    }
    catch {
        return null;
    }
}
// Ảnh (thumbnail/ảnh bìa) sinh bất đồng bộ → chờ tới khi có (200) hoặc hết giờ → gửi không-ảnh.
async function waitImageBlob(path) {
    const deadline = Date.now() + IMAGE_WAIT_MS;
    for (;;) {
        const b = await fetchImageBlob(path);
        if (b)
            return b;
        if (Date.now() > deadline)
            return null;
        await sleep(3000);
    }
}
// ───────────────────────── format text + keyboard (mirror self-mode telegram_service.py) ─────────────────────────
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmtLabel = (f) => (f === "doc" ? "dọc 9:16" : "ngang 16:9");
function ideaText(p, seq) {
    const title = esc(p.title || "(không tiêu đề)");
    const hook = esc(p.hook || "");
    const outline = Array.isArray(p.outline) ? esc(p.outline.join(" → ")) : "";
    const lines = [seq ? `💡 <b>#${seq} · ${title}</b>` : `💡 <b>${title}</b>`];
    if (hook)
        lines.push(`<i>${hook}</i>`);
    if (outline)
        lines.push(`📝 ${outline}`);
    lines.push("\nDuyệt để bắt đầu sản xuất, hoặc Bỏ qua.");
    return lines.join("\n");
}
function postText(p, seq) {
    const topic = esc(p.topic || "(bài viết)");
    const caption = esc(String(p.caption || "").slice(0, 3000));
    const tags = Array.isArray(p.hashtags) ? esc(p.hashtags.join(" ")) : "";
    const head = seq ? `📝 <b>#${seq} · ${topic}</b>` : `📝 <b>${topic}</b>`;
    const parts = [head, "", caption];
    if (tags)
        parts.push("", tags);
    return parts.join("\n");
}
const ideaKb = (id) => ({
    inline_keyboard: [[
            { text: "✅ Duyệt", callback_data: `ap:${id}` },
            { text: "❌ Bỏ", callback_data: `rj:${id}` },
        ]],
});
const postKb = (id) => ({
    inline_keyboard: [[
            { text: "✅ Duyệt", callback_data: `pa:${id}` },
            { text: "❌ Bỏ", callback_data: `pr:${id}` },
        ]],
});
// ───────────────────────── gửi kết quả ─────────────────────────
async function sendCard(chatId, kind, objId, payload, seq, commandId) {
    const imgPath = kind === "idea"
        ? `/api/v1/ai-studio/ideas/${objId}/thumbnail`
        : `/api/v1/ai-studio/posts/${objId}/image`;
    const blob = await waitImageBlob(imgPath);
    const form = new FormData();
    form.set("chatId", chatId);
    form.set("kind", "card");
    form.set("text", kind === "idea" ? ideaText(payload, seq) : postText(payload, seq));
    form.set("caption", kind === "idea" ? `💡 ${esc(payload.title)}` : `📝 ${esc(payload.topic)}`);
    form.set("keyboard", JSON.stringify(kind === "idea" ? ideaKb(objId) : postKb(objId)));
    if (blob)
        form.set("image", blob, "image.png");
    form.set("commandId", commandId);
    form.set("status", "done");
    await postResult(form);
}
async function sendEdit(chatId, msgId, text, commandId) {
    const form = new FormData();
    form.set("chatId", chatId);
    form.set("commandId", commandId);
    form.set("status", "done");
    if (msgId) {
        form.set("kind", "edit");
        form.set("replyMsgId", String(msgId));
    }
    else {
        form.set("kind", "text");
    }
    form.set("text", text);
    await postResult(form);
}
async function failCommand(cmd, msg) {
    const form = new FormData();
    form.set("chatId", cmd.telegramChatId);
    form.set("kind", "text");
    form.set("text", `⚠️ Lỗi xử lý lệnh: ${esc(msg)}`);
    form.set("commandId", cmd.id);
    form.set("status", "failed");
    try {
        await postResult(form);
    }
    catch {
        /* bỏ qua */
    }
}
async function dispatch(cmd) {
    const chatId = cmd.telegramChatId;
    const p = cmd.payload;
    switch (cmd.type) {
        case "idea": {
            const idea = await sidecarJson(`/api/v1/ai-studio/channels/${p.projectId}/ideas:generate`, {
                method: "POST",
                body: JSON.stringify({ format: p.format }),
            });
            await sendCard(chatId, "idea", idea.id, idea.payload, idea.seq, cmd.id);
            return;
        }
        case "video": {
            const idea = await sidecarJson(`/api/v1/ai-studio/channels/${p.projectId}/ideas:generate`, {
                method: "POST",
                body: JSON.stringify({ format: p.format }),
            });
            const appr = await sidecarJson(`/api/v1/ai-studio/ideas/${idea.id}/approve`, {
                method: "POST",
                body: JSON.stringify({ force_full: true }),
            });
            const title = esc(idea.payload.title);
            const vid = String(appr.video_id || "").slice(0, 8);
            await sendEdit(chatId, p.replyMsgId, `🎬 <b>${title}</b> (${fmtLabel(p.format)})\n✅ Đang sản xuất (video ${vid}). Báo lại khi xong.`, cmd.id);
            return;
        }
        case "post": {
            const post = await sidecarJson(`/api/v1/ai-studio/channels/${p.projectId}/posts:generate`, {
                method: "POST",
            });
            await sendCard(chatId, "post", post.id, post.payload, post.seq, cmd.id);
            return;
        }
        case "approve_idea": {
            const appr = await sidecarJson(`/api/v1/ai-studio/ideas/${p.objId}/approve`, { method: "POST" });
            const vid = String(appr.video_id || "").slice(0, 8);
            await sendEdit(chatId, p.replyMsgId, `✅ <b>Đã duyệt</b> — đang sản xuất (video ${vid}).`, cmd.id);
            return;
        }
        case "reject_idea": {
            await sidecarJson(`/api/v1/ai-studio/ideas/${p.objId}/reject`, { method: "POST" });
            await sendEdit(chatId, p.replyMsgId, "❌ <b>Đã bỏ ý tưởng.</b>", cmd.id);
            return;
        }
        case "approve_post": {
            await sidecarJson(`/api/v1/ai-studio/posts/${p.objId}/approve`, { method: "POST" });
            await sendEdit(chatId, p.replyMsgId, "✅ <b>Đã duyệt bài viết</b> — sẵn sàng đăng.", cmd.id);
            return;
        }
        case "reject_post": {
            await sidecarJson(`/api/v1/ai-studio/posts/${p.objId}/reject`, { method: "POST" });
            await sendEdit(chatId, p.replyMsgId, "❌ <b>Đã bỏ bài viết.</b>", cmd.id);
            return;
        }
        default:
            console.warn("[telegram-relay] lệnh không rõ:", cmd.type);
    }
}
// Idempotency: mỗi command id chỉ xử lý 1 lần trong phiên (phòng giao trùng do retry/đường truyền).
const seenCommands = new Set();
async function dispatchSafe(cmd) {
    if (seenCommands.has(cmd.id))
        return;
    seenCommands.add(cmd.id);
    if (seenCommands.size > 1000)
        seenCommands.clear(); // chặn phình bộ nhớ (id cũ đã 'done' phía server)
    try {
        await dispatch(cmd);
    }
    catch (e) {
        console.warn(`[telegram-relay] dispatch ${cmd.type} lỗi:`, String(e));
        await failCommand(cmd, String(e));
    }
}
// ───────────────────────── vòng đồng bộ kênh + pump lệnh ─────────────────────────
async function syncChannels() {
    if (!token())
        return;
    try {
        const data = await sidecarJson("/api/v1/ai-studio/channels");
        const channels = (data.channels ?? []).map((c) => ({ projectId: c.project_id, name: c.name, ready: c.ready }));
        await cpJson("/api/desktop/telegram/state", { method: "POST", body: { deviceIdHash: (0, fingerprint_js_1.deviceIdHash)(), channels } });
    }
    catch (e) {
        console.warn("[telegram-relay] syncChannels lỗi:", String(e));
    }
}
async function pull() {
    const t = token();
    if (!t)
        return [];
    const res = await fetch(`${CP_BASE()}/api/desktop/telegram/pull?deviceIdHash=${encodeURIComponent((0, fingerprint_js_1.deviceIdHash)())}`, {
        headers: { Authorization: `Bearer ${t}` },
    });
    if (res.status === 204)
        return [];
    if (!res.ok)
        throw new Error(`pull ${res.status}`);
    const data = (await res.json());
    return data.commands ?? [];
}
async function pumpLoop() {
    while (running) {
        if (!token()) {
            await sleep(IDLE_MS);
            continue;
        }
        try {
            const cmds = await pull();
            // Chạy song song (không chặn pull kế) — mỗi lệnh tự bắt lỗi.
            for (const c of cmds)
                void dispatchSafe(c);
        }
        catch (e) {
            console.warn("[telegram-relay] pull lỗi:", String(e));
            await sleep(BACKOFF_MS);
        }
    }
}
async function syncLoop() {
    while (running) {
        await syncChannels();
        await sleep(SYNC_MS);
    }
}
// ───────────────────────── API công khai (IPC) ─────────────────────────
async function link() {
    const r = await cpJson("/api/desktop/telegram/link-code", {
        method: "POST",
        body: { deviceIdHash: (0, fingerprint_js_1.deviceIdHash)(), deviceLabel: node_os_1.default.hostname() },
    });
    if (r.status === 401)
        return { ok: false, error: "AUTH_REQUIRED" };
    if (r.status === 503)
        return { ok: false, error: "RELAY_NOT_CONFIGURED" };
    if (!r.data?.deepLink)
        return { ok: false, error: "LINK_FAILED" };
    await electron_1.shell.openExternal(r.data.deepLink);
    void syncChannels(); // đẩy danh sách kênh ngay để bot có dữ liệu render nút
    return { ok: true, deepLink: r.data.deepLink };
}
async function status() {
    if (!token())
        return { loggedIn: false, linked: false, devices: 0 };
    const r = await cpJson("/api/desktop/telegram/links");
    const me = (0, fingerprint_js_1.deviceIdHash)();
    const links = r.data?.links ?? [];
    return { loggedIn: true, linked: links.some((l) => l.deviceIdHash === me), devices: links.length };
}
async function unlink() {
    const r = await cpJson("/api/desktop/telegram/unlink", { method: "POST", body: { deviceIdHash: (0, fingerprint_js_1.deviceIdHash)() } });
    return { ok: r.status === 200 };
}
function startTelegramRelay() {
    if (running)
        return;
    running = true;
    console.log("[telegram-relay] khởi động (long-poll lệnh + đồng bộ kênh).");
    void pumpLoop();
    void syncLoop();
}
function stopTelegramRelay() {
    running = false;
}
