"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.launchPublishChrome = launchPublishChrome;
const electron_1 = require("electron");
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const chrome_import_js_1 = require("../flow/chrome_import.js");
function getProfileDir(chromeId) {
    const base = (0, node_path_1.join)(electron_1.app.getPath("userData"), "publish-chrome");
    if (!(0, node_fs_1.existsSync)(base)) {
        try {
            (0, node_fs_1.mkdirSync)(base, { recursive: true });
        }
        catch { /* ignore */ }
    }
    const cleanId = chromeId.replace(/[^a-zA-Z0-9_-]/g, "") || "profile_default";
    const dir = (0, node_path_1.join)(base, cleanId);
    if (!(0, node_fs_1.existsSync)(dir)) {
        try {
            (0, node_fs_1.mkdirSync)(dir, { recursive: true });
        }
        catch { /* ignore */ }
    }
    return dir;
}
/**
 * Mở cửa sổ Chrome thật sử dụng profile biệt lập để user đăng nhập cùng lúc 3 nền tảng.
 * Hỗ trợ cờ `--disable-blink-features=AutomationControlled` để chống quét automation.
 */
async function launchPublishChrome(chromeId) {
    const exe = (0, chrome_import_js_1.findBrowser)();
    if (!exe) {
        return { ok: false, error: "Không tìm thấy Google Chrome trên hệ thống. Vui lòng cài đặt Google Chrome." };
    }
    const profileDir = getProfileDir(chromeId);
    // Mở các link đăng nhập chính của 3 nền tảng trong 3 tabs song song
    const urls = [
        "https://studio.youtube.com/",
        "https://www.facebook.com/",
        "https://www.tiktok.com/creator-center"
    ];
    return new Promise((resolve) => {
        try {
            const child = (0, node_child_process_1.spawn)(exe, [
                `--user-data-dir=${profileDir}`,
                `--disable-blink-features=AutomationControlled`, // Flag quan trọng nhất để ẩn danh webdriver
                "--no-first-run",
                "--no-default-browser-check",
                "--new-window",
                ...urls
            ], { detached: true, stdio: "ignore" });
            child.on("error", (err) => {
                resolve({ ok: false, error: `Lỗi khi khởi chạy Chrome: ${err.message}` });
            });
            // Tự động resolve khi tiến trình được khởi tạo thành công (người dùng tự tương tác trên Chrome và tự đóng).
            // Chúng ta sử dụng detached: true để Chrome có thể chạy độc lập không bị khoá bởi ứng dụng chính.
            setTimeout(() => {
                resolve({ ok: true });
            }, 1000);
        }
        catch (err) {
            resolve({ ok: false, error: err.message || "Lỗi không xác định khi mở trình duyệt." });
        }
    });
}
