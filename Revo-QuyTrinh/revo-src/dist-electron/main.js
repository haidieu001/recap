"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const node_path_1 = __importDefault(require("node:path"));
const ports_js_1 = require("./ports.js");
const sidecar_js_1 = require("./sidecar.js");
const ipc_js_1 = require("./ipc.js");
const ipc_js_2 = require("./license/ipc.js");
const manager_js_1 = require("./license/manager.js");
const ipc_js_3 = require("./telegram/ipc.js");
const relay_js_1 = require("./telegram/relay.js");
const updater_js_1 = require("./updater.js");
const bridge_js_1 = require("./chatgpt/bridge.js");
const session_js_1 = require("./chatgpt/session.js");
const bridge_js_2 = require("./gemini/bridge.js");
const session_js_2 = require("./gemini/session.js");
const bridge_js_3 = require("./flow/bridge.js");
const chrome_flow_js_1 = require("./flow/chrome_flow.js");
const session_js_3 = require("./meta/session.js");
const credentials_js_1 = require("./meta/credentials.js");
const branding_js_1 = require("./branding.js");
// Tên + AppUserModelID phải set sớm để Windows hiển thị đúng tên/logo trên toast (Action Center).
electron_1.app.setName(branding_js_1.APP_NAME);
electron_1.app.setAppUserModelId(branding_js_1.APP_USER_MODEL_ID);
// Tắt chế độ tiết lưu/tạm dừng của Chromium đối với các cửa sổ chạy ngầm/ẩn (Flow/Meta AI/Gemini)
electron_1.app.commandLine.appendSwitch("disable-renderer-backgrounding");
electron_1.app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
let mainWindow = null;
let sidecarPort = 8123;
let sidecarToken = "";
let chatgptBridgePort = 0;
let geminiBridgePort = 0;
let flowBridgePort = 0;
// Single instance lock
const gotTheLock = electron_1.app.requestSingleInstanceLock();
if (!gotTheLock) {
    electron_1.app.quit();
}
else {
    electron_1.app.on("second-instance", () => {
        if (mainWindow) {
            if (mainWindow.isMinimized())
                mainWindow.restore();
            mainWindow.focus();
        }
    });
}
// Bắt lỗi không xử lý ở main process → LOG thay vì để chết âm thầm (giúp gỡ lỗi cửa sổ Flow/login).
process.on("uncaughtException", (err) => { console.error("[Main] uncaughtException:", err); });
process.on("unhandledRejection", (reason) => { console.error("[Main] unhandledRejection:", reason); });
// CHẨN ĐOÁN app tự tắt: crash của bất kỳ tiến trình con nào (renderer/GPU/utility) — kể cả cửa sổ
// tự động hoá ẩn (ChatGPT/Gemini/Meta/Flow) — được ghi rõ để biết thủ phạm thay vì tắt âm thầm.
electron_1.app.on("child-process-gone", (_e, details) => {
    console.error(`[Main] CHILD-PROCESS-GONE type=${details.type} reason=${details.reason} exitCode=${details.exitCode} name=${details.name ?? ""}`);
});
function createWindow() {
    mainWindow = new electron_1.BrowserWindow({
        width: 1440,
        height: 900,
        minWidth: 1024,
        minHeight: 720,
        title: branding_js_1.APP_NAME,
        icon: (0, branding_js_1.getAppIconPath)(),
        backgroundColor: "#020617", // bg-slate-950
        webPreferences: {
            preload: node_path_1.default.join(__dirname, "preload.js"),
            sandbox: false,
            contextIsolation: true,
            webSecurity: true,
        },
    });
    // Hide the default native menu bar (File, Edit, View, etc.)
    mainWindow.setMenu(null);
    // Reset giấy phép → "đá" phiên: heartbeat (main process) phát hiện 401 sẽ gọi notifier này để
    // đẩy sự kiện xuống renderer, giúp AuthGate nhảy về màn hình đăng nhập ngay (không chờ refresh).
    (0, manager_js_1.setForcedLogoutNotifier)(() => {
        if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.send("license:forced-logout");
    });
    // Quay lại app = kiểm tra ngay xem thiết bị có bị reset không (đăng xuất gần như tức thì thay vì
    // chờ nhịp 5 phút). Chống spam: chỉ chạy nếu lần trước cách > 20s.
    let lastFocusHeartbeat = 0;
    mainWindow.on("focus", () => {
        const now = Date.now();
        if (now - lastFocusHeartbeat < 20000)
            return;
        lastFocusHeartbeat = now;
        (0, manager_js_1.heartbeatNow)();
    });
    const isDev = process.env.VS_DEV === "1";
    if (isDev) {
        mainWindow.loadURL("http://127.0.0.1:5173");
        mainWindow.webContents.openDevTools();
    }
    else {
        // In production, Vite builds to desktop/dist/index.html
        const indexPath = node_path_1.default.resolve(__dirname, "../dist/index.html");
        mainWindow.loadFile(indexPath);
    }
    // Hardening (R3): cửa sổ CHÍNH chỉ chạy app nội bộ. Chặn mở popup/điều hướng ra ngoài —
    // link http(s) (nếu có) mở bằng trình duyệt hệ thống, KHÔNG nạp trong cửa sổ app.
    // (Cửa sổ tự động hoá Flow/Gemini/ChatGPT/Meta là BrowserWindow riêng, không bị ảnh hưởng.)
    const isInternalUrl = (u) => u.startsWith("file:") || u.startsWith("http://127.0.0.1:5173") || u.startsWith("http://localhost:5173");
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//i.test(url))
            void electron_1.shell.openExternal(url);
        return { action: "deny" };
    });
    mainWindow.webContents.on("will-navigate", (e, url) => {
        if (!isInternalUrl(url)) {
            e.preventDefault();
            if (/^https?:\/\//i.test(url))
                void electron_1.shell.openExternal(url);
        }
    });
    // Chặn nhúng <webview> (tăng bề mặt tấn công) trên cửa sổ chính.
    mainWindow.webContents.on("will-attach-webview", (e) => e.preventDefault());
    // CHẨN ĐOÁN: nếu app "tự tắt" khi thao tác, các handler dưới ghi RÕ lý do (renderer crash / treo)
    // thay vì tắt âm thầm. Xem log ngay trước khi cửa sổ đóng để biết thủ phạm.
    mainWindow.webContents.on("render-process-gone", (_e, details) => {
        console.error(`[Main] RENDER-PROCESS-GONE reason=${details.reason} exitCode=${details.exitCode}`);
    });
    mainWindow.webContents.on("unresponsive", () => {
        console.error("[Main] cửa sổ chính KHÔNG phản hồi (treo) — có thể do tác vụ nặng chạy ở main thread.");
    });
    mainWindow.webContents.on("did-fail-load", (_e, code, desc, url) => {
        console.error(`[Main] did-fail-load ${code} ${desc} url=${url}`);
    });
    mainWindow.on("closed", () => {
        console.error("[Main] mainWindow 'closed' — app sẽ thoát. (nếu KHÔNG do bạn bấm nút đóng thì đây là crash)");
        mainWindow = null;
        // Đóng cửa sổ CHÍNH = thoát app, kể cả khi còn cửa sổ tự động hoá (Flow/Gemini/ChatGPT) đang ẩn
        // (window-all-closed sẽ không tự kích hoạt nếu các cửa sổ ẩn đó còn sống).
        if (process.platform !== "darwin")
            electron_1.app.quit();
    });
}
// IPC handler to return sidecar config synchronously to preload
electron_1.ipcMain.on("get-sidecar-config", (event) => {
    event.returnValue = {
        baseUrl: `http://127.0.0.1:${sidecarPort}`,
        token: sidecarToken,
    };
});
electron_1.app.on("ready", async () => {
    try {
        // 1. Ports and token
        sidecarPort = await (0, ports_js_1.findFreePort)(8123);
        sidecarToken = (0, ports_js_1.generateToken)();
        console.log(`[Main] Selected port ${sidecarPort} for backend.`);
        // 2. Register IPC
        (0, ipc_js_1.registerIpcHandlers)();
        (0, ipc_js_2.registerLicenseIpc)();
        (0, ipc_js_3.registerTelegramIpc)();
        // 2b. Start ChatGPT bridge (cho backend gọi ChatGPT qua phiên đăng nhập). Dùng chung token sidecar.
        try {
            chatgptBridgePort = await (0, bridge_js_1.startChatGPTBridge)(sidecarToken);
        }
        catch (e) {
            console.error("[Main] ChatGPT bridge failed to start:", e);
        }
        // 2c. Start Gemini bridge (cho backend gọi Gemini qua phiên đăng nhập Google). Dùng chung token.
        try {
            geminiBridgePort = await (0, bridge_js_2.startGeminiBridge)(sidecarToken);
        }
        catch (e) {
            console.error("[Main] Gemini bridge failed to start:", e);
        }
        // 2d. Start Google Flow bridge (tạo ảnh/video qua phiên đăng nhập Google). Dùng chung token.
        try {
            flowBridgePort = await (0, bridge_js_3.startFlowBridge)(sidecarToken);
        }
        catch (e) {
            console.error("[Main] Flow bridge failed to start:", e);
        }
        // 2e. Meta AI (tạo ảnh/video qua phiên đăng nhập Meta/Facebook). KHÔNG còn bridge UI-automation:
        // backend nói chuyện trực tiếp với meta.ai bằng SDK Python in-process, dùng cookie do Electron
        // handoff sau khi đăng nhập. Chỉ cần cấu hình đích handoff (loopback backend + token sidecar).
        (0, credentials_js_1.configureCredentialHandoff)(`http://127.0.0.1:${sidecarPort}`, sidecarToken);
        // 3. Start sidecar
        await (0, sidecar_js_1.startSidecar)(sidecarPort, sidecarToken, chatgptBridgePort, geminiBridgePort, flowBridgePort);
        // 3b. Init licensing: replay cached entitlement to the sidecar + start heartbeat.
        await (0, manager_js_1.initLicense)({ baseUrl: `http://127.0.0.1:${sidecarPort}`, token: sidecarToken });
        // 3c. Telegram relay (bot chính chủ): long-poll lệnh từ control plane → thực thi local. Idle nếu chưa đăng nhập.
        (0, relay_js_1.startTelegramRelay)();
        // 4. Init updater
        (0, updater_js_1.initUpdater)();
        // 5. Create window
        createWindow();
    }
    catch (err) {
        console.error("[Main] Failed to start sidecar or launch app:", err);
        // Even if sidecar fails, we open the window so the UI can show the sidecar offline screen
        createWindow();
    }
});
electron_1.app.on("window-all-closed", () => {
    // CHỈ thoát khi cửa sổ CHÍNH đã đóng. Các cửa sổ tự động hoá (đăng nhập Google Flow/Gemini/ChatGPT)
    // đóng/ẩn KHÔNG được làm thoát app — nếu không, mở rồi đóng cửa sổ đăng nhập Flow sẽ tắt cả app.
    if (process.platform !== "darwin" && mainWindow === null) {
        electron_1.app.quit();
    }
});
electron_1.app.on("activate", () => {
    if (mainWindow === null) {
        createWindow();
    }
});
electron_1.app.on("will-quit", () => {
    (0, relay_js_1.stopTelegramRelay)();
    (0, manager_js_1.stopLicense)();
    (0, sidecar_js_1.stopSidecar)();
    (0, bridge_js_1.stopChatGPTBridge)();
    (0, session_js_1.disposeChatGPT)();
    (0, bridge_js_2.stopGeminiBridge)();
    (0, session_js_2.disposeGemini)();
    (0, bridge_js_3.stopFlowBridge)();
    (0, chrome_flow_js_1.disposeFlow)();
    (0, session_js_3.disposeMeta)();
});
