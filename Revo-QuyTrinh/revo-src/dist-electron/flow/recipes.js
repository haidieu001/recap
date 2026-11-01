"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.promptToken = promptToken;
exports.recaptchaToken = recaptchaToken;
exports.getRecipe = getRecipe;
exports.getRecaptchaCfg = getRecaptchaCfg;
exports.saveRecaptchaCfg = saveRecaptchaCfg;
exports.saveRecipe = saveRecipe;
exports.clearRecipe = clearRecipe;
exports.fillBody = fillBody;
/**
 * Lưu/đọc "công thức" (recipe) gọi backend Flow mà app TỰ HỌC được từ network của trang.
 *
 * Mỗi recipe ghi lại đúng request tạo ảnh/video (URL + method + headers + body template) + cách đọc
 * kết quả, để các lần sau REPLAY thẳng (nhanh, headless) thay vì điều khiển giao diện. Khi Google đổi
 * backend → replay lỗi → app rơi về heuristic DOM rồi TỰ HỌC LẠI (ghi đè recipe). Không hardcode gì.
 *
 * Lưu ở userData/flow-recipes.json (sống qua các phiên). Đây là dữ liệu học máy-cục-bộ, không phải
 * secret cứng; token động vẫn đọc lại từ phiên mỗi lần gọi.
 */
const electron_1 = require("electron");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const PROMPT_TOKEN = "__REVO_PROMPT_TOKEN__";
const RECAPTCHA_TOKEN = "__REVO_RECAPTCHA__";
function promptToken() { return PROMPT_TOKEN; }
function recaptchaToken() { return RECAPTCHA_TOKEN; }
function file() { return (0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-recipes.json"); }
function readAll() {
    try {
        if (!(0, node_fs_1.existsSync)(file()))
            return {};
        return JSON.parse((0, node_fs_1.readFileSync)(file(), "utf-8")) || {};
    }
    catch {
        return {};
    }
}
function writeAll(map) {
    try {
        (0, node_fs_1.writeFileSync)(file(), JSON.stringify(map, null, 2), "utf-8");
    }
    catch { /* ignore */ }
}
function getRecipe(kind) {
    return readAll()[kind] || null;
}
function rcFile() { return (0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-recaptcha.json"); }
function getRecaptchaCfg() {
    try {
        if (!(0, node_fs_1.existsSync)(rcFile()))
            return null;
        const o = JSON.parse((0, node_fs_1.readFileSync)(rcFile(), "utf-8"));
        return o && o.siteKey ? o : null;
    }
    catch {
        return null;
    }
}
function saveRecaptchaCfg(cfg) {
    try {
        (0, node_fs_1.writeFileSync)(rcFile(), JSON.stringify(cfg, null, 2), "utf-8");
    }
    catch { /* ignore */ }
}
function saveRecipe(r) {
    const map = readAll();
    map[r.kind] = r;
    writeAll(map);
}
function clearRecipe(kind) {
    if (!kind) {
        writeAll({});
        return;
    }
    const map = readAll();
    delete map[kind];
    writeAll(map);
}
/** Thay prompt thật vào bodyTemplate (đảo ngược việc templatize lúc học). */
function fillBody(r, prompt) {
    if (r.bodyTemplate == null)
        return null;
    // prompt có thể chứa ký tự đặc biệt JSON — chèn dạng đã JSON-escape (bỏ cặp ngoặc kép bao ngoài).
    const jsonSafe = JSON.stringify(prompt).slice(1, -1);
    return r.bodyTemplate.split(r.promptToken).join(jsonSafe);
}
