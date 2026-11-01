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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerIpcHandlers = registerIpcHandlers;
const electron_1 = require("electron");
const path_1 = __importDefault(require("path"));
const secure_store_js_1 = require("./secure-store.js");
const chatgpt = __importStar(require("./chatgpt/session.js"));
const gemini = __importStar(require("./gemini/session.js"));
const flow = __importStar(require("./flow/chrome_flow.js"));
const meta = __importStar(require("./meta/session.js"));
const credentials_js_1 = require("./meta/credentials.js");
const branding_js_1 = require("./branding.js");
const chrome_publish_js_1 = require("./publish/chrome_publish.js");
const os_1 = __importDefault(require("os"));
const fs_1 = __importDefault(require("fs"));
const child_process_1 = require("child_process");
const util_1 = require("util");
const ima2_js_1 = require("./ima2.js");
const execAsync = (0, util_1.promisify)(child_process_1.exec);
// System telemetry helpers
let lastCpuInfo = getCpuInfo();
function getCpuInfo() {
    const cpus = os_1.default.cpus();
    let user = 0;
    let nice = 0;
    let sys = 0;
    let idle = 0;
    let irq = 0;
    for (const cpu of cpus) {
        user += cpu.times.user;
        nice += cpu.times.nice;
        sys += cpu.times.sys;
        idle += cpu.times.idle;
        irq += cpu.times.irq;
    }
    const total = user + nice + sys + idle + irq;
    return { idle, total };
}
function calculateCpuUsage() {
    const currentCpuInfo = getCpuInfo();
    const idleDiff = currentCpuInfo.idle - lastCpuInfo.idle;
    const totalDiff = currentCpuInfo.total - lastCpuInfo.total;
    lastCpuInfo = currentCpuInfo;
    return totalDiff > 0 ? Math.round((1 - (idleDiff / totalDiff)) * 100) : 0;
}
function getRamUsage() {
    const totalMem = os_1.default.totalmem();
    const freeMem = os_1.default.freemem();
    const usedMem = totalMem - freeMem;
    return totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0;
}
async function getGpuUsage() {
    try {
        let cmd = "nvidia-smi";
        if (process.platform === "win32") {
            const fallbackPath = "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe";
            if (fs_1.default.existsSync(fallbackPath)) {
                cmd = `"${fallbackPath}"`;
            }
        }
        const { stdout } = await execAsync(`${cmd} --query-gpu=utilization.gpu --format=csv,noheader,nounits`, { timeout: 1500 });
        const usage = parseInt(stdout.trim(), 10);
        if (!isNaN(usage)) {
            return usage;
        }
    }
    catch {
        // Ignore
    }
    return null;
}
// Icon cho toast nạp 1 lần (tránh đọc file mỗi lần hiện thông báo).
let _notifIcon = null;
function notifIcon() {
    if (!_notifIcon) {
        try {
            _notifIcon = electron_1.nativeImage.createFromPath((0, branding_js_1.getAppIconPath)());
        }
        catch {
            _notifIcon = electron_1.nativeImage.createEmpty();
        }
    }
    return _notifIcon && !_notifIcon.isEmpty() ? _notifIcon : undefined;
}
// Chống thông báo trùng: cùng (title|body) bắn nhiều lần liên tiếp trong cửa sổ ngắn
// (vd reconnect WS / nhiều subscriber backend) chỉ hiển thị 1 lần.
const NOTIF_DEDUPE_MS = 4000;
const _lastNotif = new Map();
/**
 * Registers all IPC handlers for the main process.
 */
function registerIpcHandlers() {
    // ----- ChatGPT (đăng nhập tài khoản, dùng cho dịch/SEO không cần API key) -----
    electron_1.ipcMain.handle("chatgpt:status", async () => {
        const st = await chatgpt.getStatus();
        return { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null };
    });
    electron_1.ipcMain.handle("chatgpt:login", async () => {
        const st = await chatgpt.login();
        return { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null };
    });
    electron_1.ipcMain.handle("chatgpt:login-external", async () => {
        const st = await chatgpt.loginExternal();
        return {
            connected: st.connected,
            email: st.email ?? null,
            plan: st.plan ?? null,
            reason: st.reason ?? null,
        };
    });
    electron_1.ipcMain.handle("chatgpt:logout", async () => {
        await chatgpt.logout();
        return { ok: true };
    });
    electron_1.ipcMain.handle("chatgpt:import-token", async (_evt, token) => {
        const st = await chatgpt.importSessionToken(token);
        return { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null };
    });
    // GPT Image auth is explicit and on-demand; it does not start ima2 or open
    // a browser during normal app startup.
    electron_1.ipcMain.handle("ima2:login", async () => (0, ima2_js_1.openIma2Auth)());
    // ----- Gemini (đăng nhập tài khoản Google, dùng cho dịch/SEO không cần API key) -----
    electron_1.ipcMain.handle("gemini:status", async () => {
        const st = await gemini.getStatus();
        return { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null };
    });
    electron_1.ipcMain.handle("gemini:login-external", async () => {
        const st = await gemini.loginExternal();
        return {
            connected: st.connected,
            email: st.email ?? null,
            plan: st.plan ?? null,
            reason: st.reason ?? null,
        };
    });
    electron_1.ipcMain.handle("gemini:logout", async () => {
        await gemini.logout();
        return { ok: true };
    });
    // ----- Google Flow (đăng nhập tài khoản Google, tạo ảnh/video không cần API key) -----
    // accountId (đa-tài-khoản): mỗi tài khoản = 1 partition Electron. Thiếu → "default" (1-tài-khoản cũ).
    electron_1.ipcMain.handle("flow:status", async (_e, accountId) => {
        const st = await flow.getStatus(accountId || flow.DEFAULT_ACCOUNT);
        return { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null };
    });
    electron_1.ipcMain.handle("flow:login-external", async (_e, accountId) => {
        const st = await flow.loginExternal(accountId || flow.DEFAULT_ACCOUNT);
        return {
            connected: st.connected,
            email: st.email ?? null,
            plan: st.plan ?? null,
            reason: st.reason ?? null,
        };
    });
    electron_1.ipcMain.handle("flow:logout", async (_e, accountId) => {
        await flow.logout(accountId || flow.DEFAULT_ACCOUNT);
        return { ok: true };
    });
    // Đăng nhập bằng Chrome/Edge THẬT rồi rút cookie sang phiên Flow (vòng qua chặn webview của Google).
    // keepVisible=true (mặc định): Chrome KHÔNG thu nhỏ sau đăng nhập → user bật Labs Agent xong tự đóng.
    // keepVisible=false: thu nhỏ ngay (chế độ add-account).
    electron_1.ipcMain.handle("flow:login-chrome", async (_e, accountId, keepVisible) => {
        const st = await flow.loginViaChrome(accountId || flow.DEFAULT_ACCOUNT, keepVisible ?? true);
        return { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null, reason: st.reason ?? null };
    });
    // Auto-capture: học recipe gọi backend Flow (thao tác mẫu 1 lần) để lần sau replay nhanh.
    // Recipe dùng chung mọi tài khoản → học bằng accountId nào cũng được (mặc định "default").
    electron_1.ipcMain.handle("flow:learn", async (_e, kind, accountId) => {
        return flow.learnFlow(kind || "image", accountId || flow.DEFAULT_ACCOUNT);
    });
    // Học có hướng dẫn (an toàn): app chỉ nghe, user tự dán prompt mẫu + Generate.
    electron_1.ipcMain.handle("flow:learn-manual", async (_e, kind, accountId) => {
        return flow.learnFlowManual(kind || "image", accountId || flow.DEFAULT_ACCOUNT);
    });
    electron_1.ipcMain.handle("flow:recipe-status", async () => {
        return flow.flowRecipeStatus();
    });
    electron_1.ipcMain.handle("flow:forget-recipes", async () => {
        flow.forgetFlowRecipes();
        return { ok: true };
    });
    // ----- Meta AI (đăng nhập tài khoản Meta/Facebook, tạo ảnh/video không cần API key) -----
    // Provider thứ 2, TÁCH HẲN khỏi Flow. accountId (đa-tài-khoản): mỗi tài khoản = 1 partition. Thiếu → "default".
    electron_1.ipcMain.handle("meta:status", async (_e, accountId) => {
        const st = await meta.getStatus(accountId || meta.DEFAULT_ACCOUNT);
        return { connected: st.connected, email: st.email ?? null, plan: st.plan ?? null };
    });
    electron_1.ipcMain.handle("meta:login-external", async (_e, accountId) => {
        const st = await meta.loginExternal(accountId || meta.DEFAULT_ACCOUNT);
        return {
            connected: st.connected,
            email: st.email ?? null,
            plan: st.plan ?? null,
            reason: st.reason ?? null,
        };
    });
    electron_1.ipcMain.handle("meta:logout", async (_e, accountId) => {
        // Xoá cookie partition + credential đã handoff sang backend (tránh SDK dùng phiên cũ đã đăng xuất).
        await meta.logout(accountId || meta.DEFAULT_ACCOUNT);
        await (0, credentials_js_1.clearHandoffCredentials)(accountId || meta.DEFAULT_ACCOUNT);
        return { ok: true };
    });
    // ----- Direct publishing scheduler profiles -----
    electron_1.ipcMain.handle("publish:login-chrome", async (_e, chromeId) => {
        return (0, chrome_publish_js_1.launchPublishChrome)(chromeId);
    });
    // Open directory selection dialog
    electron_1.ipcMain.handle("dialog:select-directory", async (event, options) => {
        const webContents = event.sender;
        const win = electron_1.BrowserWindow.fromWebContents(webContents);
        if (!win)
            return null;
        const result = await electron_1.dialog.showOpenDialog(win, {
            title: options?.title || "Select Directory",
            defaultPath: options?.defaultPath,
            properties: ["openDirectory", "createDirectory"],
        });
        if (result.canceled) {
            return null;
        }
        return result.filePaths[0];
    });
    // Open file selection dialog (vd chọn nhạc nền)
    electron_1.ipcMain.handle("dialog:select-file", async (event, options) => {
        const win = electron_1.BrowserWindow.fromWebContents(event.sender);
        if (!win)
            return null;
        const result = await electron_1.dialog.showOpenDialog(win, {
            title: options?.title || "Chọn tệp",
            filters: options?.filters,
            properties: ["openFile"],
        });
        if (result.canceled || !result.filePaths.length)
            return null;
        return result.filePaths[0];
    });
    // Thư mục đầu ra MẶC ĐỊNH an toàn cho project mới. KHÔNG hardcode ổ đĩa (vd D:\Studio\out) — máy
    // user có thể chỉ có ổ C → mkdir ném lỗi → tạo project fail. Dùng thư mục Videos (luôn tồn tại trên
    // Windows), fallback Documents → home. Chỉ TRẢ đường dẫn, không tạo (backend tạo khi create_project).
    electron_1.ipcMain.handle("app:default-output-dir", async () => {
        let base = "";
        for (const key of ["videos", "documents", "home"]) {
            try {
                base = electron_1.app.getPath(key);
                if (base)
                    break;
            }
            catch { /* thử key kế */ }
        }
        if (!base)
            base = electron_1.app.getPath("userData");
        return path_1.default.join(base, "RevoStudio");
    });
    // Open a path in the system's default file manager (Explorer)
    electron_1.ipcMain.handle("shell:open-path", async (_, targetPath) => {
        if (!targetPath)
            return false;
        try {
            const err = await electron_1.shell.openPath(targetPath);
            if (err) {
                console.error(`[IPC] Failed to open path: ${err}`);
                return false;
            }
            return true;
        }
        catch (err) {
            console.error("[IPC] shell.openPath error:", err);
            return false;
        }
    });
    // Secure storage encryption
    electron_1.ipcMain.handle("secure:encrypt", (_, plainText) => {
        return (0, secure_store_js_1.encryptValue)(plainText);
    });
    // Secure storage decryption
    electron_1.ipcMain.handle("secure:decrypt", (_, encryptedText) => {
        return (0, secure_store_js_1.decryptValue)(encryptedText);
    });
    // Get system CPU, RAM, and GPU metrics
    electron_1.ipcMain.handle("system:get-metrics", async () => {
        const cpu = calculateCpuUsage();
        const ram = getRamUsage();
        const gpu = await getGpuUsage();
        const totalMem = os_1.default.totalmem();
        const freeMem = os_1.default.freemem();
        const usedMem = totalMem - freeMem;
        const ramText = `${Math.round(usedMem / 1024 ** 3)}GB / ${Math.round(totalMem / 1024 ** 3)}GB`;
        const cpus = os_1.default.cpus();
        const cpuSpeedText = cpus.length > 0 ? `${(cpus[0].speed / 1000).toFixed(1)} GHz` : "3.6 GHz";
        return { cpu, ram, gpu, ramText, cpuSpeedText };
    });
    // Desktop notification (Windows toast)
    electron_1.ipcMain.on("notification:show", (_, { title, body }) => {
        if (!title && !body)
            return;
        // Bỏ qua nếu cùng nội dung vừa hiện trong NOTIF_DEDUPE_MS (fix lỗi 1 thông báo hiện lặp).
        const now = Date.now();
        const key = `${title}|${body}`;
        const last = _lastNotif.get(key);
        if (last && now - last < NOTIF_DEDUPE_MS)
            return;
        _lastNotif.set(key, now);
        // Dọn entry cũ để Map không phình theo thời gian.
        for (const [k, t] of _lastNotif) {
            if (now - t >= NOTIF_DEDUPE_MS)
                _lastNotif.delete(k);
        }
        try {
            const notification = new electron_1.Notification({ title, body, silent: false, icon: notifIcon() });
            notification.on("click", () => {
                const wins = electron_1.BrowserWindow.getAllWindows();
                if (wins.length > 0) {
                    if (wins[0].isMinimized())
                        wins[0].restore();
                    wins[0].focus();
                }
            });
            notification.show();
        }
        catch (err) {
            console.error("[IPC] Notification error:", err);
        }
    });
}
