"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
// Retrieve security token and backend base URL from main process
const config = electron_1.ipcRenderer.sendSync("get-sidecar-config") || { baseUrl: "", token: "" };
electron_1.contextBridge.exposeInMainWorld("studio", {
    baseUrl: config.baseUrl,
    token: config.token,
    selectDirectory: (options) => electron_1.ipcRenderer.invoke("dialog:select-directory", options),
    selectFile: (options) => electron_1.ipcRenderer.invoke("dialog:select-file", options),
    // Thư mục đầu ra mặc định an toàn theo máy (Videos/Documents/... — KHÔNG hardcode ổ D:).
    defaultOutputDir: () => electron_1.ipcRenderer.invoke("app:default-output-dir"),
    openPath: (targetPath) => electron_1.ipcRenderer.invoke("shell:open-path", targetPath),
    encrypt: (plainText) => electron_1.ipcRenderer.invoke("secure:encrypt", plainText),
    decrypt: (encryptedText) => electron_1.ipcRenderer.invoke("secure:decrypt", encryptedText),
    showNotification: (title, body) => electron_1.ipcRenderer.send("notification:show", { title, body }),
    // Licensing / account (đăng nhập + kích hoạt gói + quota). Token + giao tiếp control plane
    // nằm hẳn ở main process; renderer chỉ nhận snapshot trạng thái (advisory cho UX).
    license: {
        login: (email, password) => electron_1.ipcRenderer.invoke("license:login", email, password),
        register: (email, password, name) => electron_1.ipcRenderer.invoke("license:register", email, password, name),
        listLicenses: () => electron_1.ipcRenderer.invoke("license:list"),
        activate: (licenseId) => electron_1.ipcRenderer.invoke("license:activate", licenseId),
        trial: () => electron_1.ipcRenderer.invoke("license:trial"),
        consume: (kind, sourceVideoId) => electron_1.ipcRenderer.invoke("license:consume", kind, sourceVideoId),
        reportExport: (sourceVideoId) => electron_1.ipcRenderer.invoke("license:report-export", sourceVideoId),
        status: () => electron_1.ipcRenderer.invoke("license:status"),
        logout: () => electron_1.ipcRenderer.invoke("license:logout"),
        // Phiên bị chấm dứt ngoài ý muốn (reset giấy phép / máy khác chiếm tài khoản) — main process đẩy
        // xuống để renderer "đá" người dùng về màn hình đăng nhập ngay. Trả hàm huỷ đăng ký.
        onForcedLogout: (cb) => {
            const handler = () => cb();
            electron_1.ipcRenderer.on("license:forced-logout", handler);
            return () => electron_1.ipcRenderer.removeListener("license:forced-logout", handler);
        },
        openBuy: () => electron_1.ipcRenderer.invoke("license:open-buy"),
        openDeviceReset: () => electron_1.ipcRenderer.invoke("license:open-device-reset"),
        openForgotPassword: () => electron_1.ipcRenderer.invoke("license:open-forgot-password"),
    },
    // Channel engine USER (tự tạo "kiểu video/chủ đề kênh", đồng bộ theo tài khoản). CRUD qua control
    // plane ở main process; sau mỗi thao tác overlay được refresh để engine hiện ngay trong AI Studio.
    engines: {
        create: (input) => electron_1.ipcRenderer.invoke("engines:create", input),
        update: (code, patch) => electron_1.ipcRenderer.invoke("engines:update", code, patch),
        delete: (code) => electron_1.ipcRenderer.invoke("engines:delete", code),
        clone: (code) => electron_1.ipcRenderer.invoke("engines:clone", code),
    },
    // Phản hồi người dùng (báo lỗi / góp ý) → gửi thẳng lên control plane (token ở main process).
    feedback: {
        submit: (input) => electron_1.ipcRenderer.invoke("feedback:submit", input),
    },
    getSystemMetrics: () => electron_1.ipcRenderer.invoke("system:get-metrics"),
    // ChatGPT account (đăng nhập để dùng dịch/SEO không cần API key)
    chatgpt: {
        status: () => electron_1.ipcRenderer.invoke("chatgpt:status"),
        login: () => electron_1.ipcRenderer.invoke("chatgpt:login"),
        loginExternal: () => electron_1.ipcRenderer.invoke("chatgpt:login-external"),
        logout: () => electron_1.ipcRenderer.invoke("chatgpt:logout"),
        importToken: (token) => electron_1.ipcRenderer.invoke("chatgpt:import-token", token),
    },
    // Gemini account (đăng nhập Google để dùng dịch/SEO không cần API key)
    gemini: {
        status: () => electron_1.ipcRenderer.invoke("gemini:status"),
        loginExternal: () => electron_1.ipcRenderer.invoke("gemini:login-external"),
        logout: () => electron_1.ipcRenderer.invoke("gemini:logout"),
    },
    // Google Flow account (đăng nhập Google để tạo ảnh/video AI Studio không cần API key)
    // accountId (tùy chọn) cho đa-tài-khoản: mỗi tài khoản = 1 partition Electron. Thiếu → "default".
    flow: {
        status: (accountId) => electron_1.ipcRenderer.invoke("flow:status", accountId),
        loginExternal: (accountId) => electron_1.ipcRenderer.invoke("flow:login-external", accountId),
        loginChrome: (accountId, keepVisible) => electron_1.ipcRenderer.invoke("flow:login-chrome", accountId, keepVisible),
        logout: (accountId) => electron_1.ipcRenderer.invoke("flow:logout", accountId),
        learn: (kind, accountId) => electron_1.ipcRenderer.invoke("flow:learn", kind, accountId),
        learnManual: (kind, accountId) => electron_1.ipcRenderer.invoke("flow:learn-manual", kind, accountId),
        recipeStatus: () => electron_1.ipcRenderer.invoke("flow:recipe-status"),
        forgetRecipes: () => electron_1.ipcRenderer.invoke("flow:forget-recipes"),
    },
    // Meta AI account (đăng nhập Meta/Facebook để tạo ảnh/video AI Studio không cần API key)
    // Provider thứ 2, TÁCH HẲN khỏi Flow. accountId (tùy chọn) cho đa-tài-khoản. Thiếu → "default".
    meta: {
        status: (accountId) => electron_1.ipcRenderer.invoke("meta:status", accountId),
        loginExternal: (accountId) => electron_1.ipcRenderer.invoke("meta:login-external", accountId),
        logout: (accountId) => electron_1.ipcRenderer.invoke("meta:logout", accountId),
    },
    ima2: {
        login: () => electron_1.ipcRenderer.invoke("ima2:login"),
    },
    // Direct publishing scheduler profiles
    publish: {
        loginChrome: (chromeId) => electron_1.ipcRenderer.invoke("publish:login-chrome", chromeId),
    },
    // Telegram relay (bot chính chủ @RevoStudioBot): liên kết tài khoản qua deep link, xem/gỡ trạng thái.
    // Lệnh từ bot được định tuyến xuống máy này qua control plane (token ở main process).
    telegram: {
        link: () => electron_1.ipcRenderer.invoke("telegram:link"),
        status: () => electron_1.ipcRenderer.invoke("telegram:status"),
        unlink: () => electron_1.ipcRenderer.invoke("telegram:unlink"),
    },
    // Auto-update: nhận trạng thái (available/progress/downloaded/error) từ main → renderer hiện modal
    // changelog + nút "Cập nhật ngay". onState trả hàm huỷ đăng ký.
    updater: {
        onState: (cb) => {
            const handler = (_e, state) => cb(state);
            electron_1.ipcRenderer.on("update:state", handler);
            return () => electron_1.ipcRenderer.removeListener("update:state", handler);
        },
        install: () => electron_1.ipcRenderer.send("update:install"),
        check: () => electron_1.ipcRenderer.invoke("update:check"),
    },
});
