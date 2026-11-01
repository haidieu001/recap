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
exports.registerLicenseIpc = registerLicenseIpc;
const electron_1 = require("electron");
const license = __importStar(require("./manager.js"));
// IPC surface for the renderer's licensing UI (AuthGate, Settings → Account). All control-
// plane traffic and the session token stay in the main process; the renderer only sees the
// advisory status snapshot, never the token.
function registerLicenseIpc() {
    electron_1.ipcMain.handle("license:login", (_e, email, password) => license.login(email, password));
    electron_1.ipcMain.handle("license:register", (_e, email, password, name) => license.register(email, password, name));
    electron_1.ipcMain.handle("license:list", () => license.listLicenses());
    electron_1.ipcMain.handle("license:activate", (_e, licenseId) => license.activate(licenseId));
    electron_1.ipcMain.handle("license:trial", () => license.trial());
    electron_1.ipcMain.handle("license:consume", (_e, kind, sourceVideoId) => license.consume(kind, sourceVideoId));
    // Báo video đã xuất thành công (thống kê quản trị) — fire-and-forget, không bao giờ ném.
    electron_1.ipcMain.handle("license:report-export", (_e, sourceVideoId) => license.reportExport(sourceVideoId));
    electron_1.ipcMain.handle("license:status", () => license.status());
    electron_1.ipcMain.handle("license:logout", () => {
        license.logout();
        return { ok: true };
    });
    electron_1.ipcMain.handle("license:open-buy", () => {
        void electron_1.shell.openExternal(license.openBuy());
        return { ok: true };
    });
    electron_1.ipcMain.handle("license:open-device-reset", () => {
        void electron_1.shell.openExternal(license.openDeviceReset());
        return { ok: true };
    });
    electron_1.ipcMain.handle("license:open-forgot-password", () => {
        void electron_1.shell.openExternal(license.openForgotPassword());
        return { ok: true };
    });
    // CRUD engine USER (đồng bộ theo tài khoản) — token/control-plane chỉ ở main process.
    electron_1.ipcMain.handle("engines:create", (_e, input) => license.createEngine(input));
    electron_1.ipcMain.handle("engines:update", (_e, code, patch) => license.updateEngine(code, patch));
    electron_1.ipcMain.handle("engines:delete", (_e, code) => license.deleteEngine(code));
    electron_1.ipcMain.handle("engines:clone", (_e, code) => license.cloneEngine(code));
    // Phản hồi người dùng (báo lỗi / góp ý) → control plane. Token chỉ ở main process.
    electron_1.ipcMain.handle("feedback:submit", (_e, input) => license.submitFeedback(input));
}
