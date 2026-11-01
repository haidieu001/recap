"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.initUpdater = initUpdater;
const electron_1 = require("electron");
const cpUrl_js_1 = require("./cpUrl.js");
const sidecar_js_1 = require("./sidecar.js");
/**
 * Auto-update qua electron-updater (generic provider). Feed do control plane phục vụ:
 *   <REVO_CP_URL>/updates/<channel>/latest.yml  (+ file .exe cùng thư mục)
 * Admin upload bản mới ở trang "Bản phát hành" → app đã cài tự nhận update.
 *
 * KHÁC dialog OS: gửi trạng thái qua IPC (`update:state`) cho renderer hiện MODAL React
 * (list tính năng mới + nút "Cập nhật ngay"). Renderer gọi `update:install` để cài.
 * Chỉ chạy khi đã đóng gói (app.isPackaged); dev/chưa cài dep → bỏ qua êm.
 */
let started = false;
function broadcast(state) {
    for (const win of electron_1.BrowserWindow.getAllWindows())
        win.webContents.send("update:state", state);
}
// releaseNotes của electron-updater có thể là string hoặc mảng {version, note}. Chuẩn hoá về string.
function normalizeNotes(notes) {
    if (!notes)
        return undefined;
    if (typeof notes === "string")
        return notes;
    if (Array.isArray(notes))
        return notes.map((n) => (typeof n === "string" ? n : n?.note ?? "")).filter(Boolean).join("\n");
    return undefined;
}
function initUpdater() {
    if (started)
        return;
    started = true;
    if (!electron_1.app.isPackaged) {
        console.log("[Updater] Dev mode — bỏ qua auto-update.");
        return;
    }
    const feedBase = (0, cpUrl_js_1.controlPlaneBase)();
    const channel = "latest";
    void (async () => {
        try {
            // @ts-ignore — electron-updater nạp động (chỉ có ở bản đóng gói); typecheck không cần module này.
            const mod = await Promise.resolve().then(() => __importStar(require("electron-updater")));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const autoUpdater = mod.autoUpdater;
            autoUpdater.autoDownload = true; // tải nền ngay, modal hiện nút cài khi xong
            autoUpdater.autoInstallOnAppQuit = true;
            autoUpdater.setFeedURL({ provider: "generic", url: `${feedBase}/updates/${channel}` });
            autoUpdater.on("error", (e) => broadcast({ status: "error", message: e?.message ?? "update error" }));
            autoUpdater.on("update-available", (i) => broadcast({ status: "available", version: i?.version, releaseNotes: normalizeNotes(i?.releaseNotes) }));
            autoUpdater.on("download-progress", (p) => broadcast({ status: "progress", percent: Math.round(p?.percent ?? 0) }));
            autoUpdater.on("update-downloaded", (i) => broadcast({ status: "downloaded", version: i?.version, releaseNotes: normalizeNotes(i?.releaseNotes) }));
            // Renderer điều khiển: cài ngay / kiểm tra thủ công.
            // QUAN TRỌNG: phải tắt HẲN backend.exe trước khi cài, nếu không NSIS installer không ghi đè được
            // file đang bị khoá → cài dở → app "mất file" khi mở lại. quitAndInstall(true, true) = cài IM LẶNG
            // (installer đã cấu hình allowToChangeInstallationDirectory=false nên cài ĐÚNG chỗ cũ) rồi TỰ khởi
            // động lại app bản mới.
            let installing = false;
            electron_1.ipcMain.on("update:install", async () => {
                if (installing)
                    return;
                installing = true;
                try {
                    await (0, sidecar_js_1.stopSidecarAndWait)();
                }
                catch (e) {
                    console.warn("[Updater] stopSidecarAndWait:", e?.message);
                }
                try {
                    autoUpdater.quitAndInstall(true, true);
                }
                catch (e) {
                    installing = false;
                    console.warn("[Updater] quitAndInstall:", e?.message);
                }
            });
            electron_1.ipcMain.handle("update:check", async () => {
                try {
                    await autoUpdater.checkForUpdates();
                    return { ok: true };
                }
                catch (e) {
                    return { ok: false, error: e?.message };
                }
            });
            await autoUpdater.checkForUpdates();
            // Kiểm tra lại định kỳ mỗi 6 giờ (app chạy lâu).
            setInterval(() => autoUpdater.checkForUpdates().catch(() => { }), 6 * 60 * 60 * 1000);
        }
        catch (e) {
            console.warn("[Updater] electron-updater chưa sẵn sàng:", e?.message);
        }
    })();
}
