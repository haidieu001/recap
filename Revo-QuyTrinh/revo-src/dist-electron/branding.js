"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.APP_USER_MODEL_ID = exports.APP_NAME = void 0;
exports.getAppIconPath = getAppIconPath;
/**
 * Branding dùng chung cho main process (tên app, AppUserModelID, icon).
 *
 * - APP_NAME: tên hiển thị (cửa sổ, taskbar, thông báo).
 * - APP_USER_MODEL_ID: phải KHỚP với `build.appId` trong package.json để Windows
 *   gom nhóm taskbar và hiển thị đúng tên/logo trên toast (Action Center).
 * - getAppIconPath(): trả về đường dẫn logo.png được đóng gói cạnh main.js
 *   (xem script `build:electron` copy logo.png → dist-electron/logo.png). Hoạt động
 *   cả khi dev (chạy `electron .`) lẫn khi đã đóng gói (đọc được trong app.asar).
 */
const node_path_1 = __importDefault(require("node:path"));
exports.APP_NAME = "Revo Studio";
exports.APP_USER_MODEL_ID = "io.revostudio.app";
function getAppIconPath() {
    return node_path_1.default.join(__dirname, "logo.png");
}
