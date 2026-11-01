"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.controlPlaneBase = controlPlaneBase;
/**
 * Nguồn DUY NHẤT của URL control plane (admin/billing/license/updates/telegram).
 *
 * - Dev (chưa đóng gói): http://localhost:3010
 * - Bản đóng gói (beta/GA): CP production — vì user KHÔNG có biến môi trường REVO_CP_URL,
 *   nếu để mặc định localhost thì auto-update + license + telegram sẽ trỏ sai (localhost).
 * - Mọi lúc có thể override bằng env REVO_CP_URL (vd trỏ CP staging khi test).
 *
 * Đồng bộ với package.json > build.publish.url (feed electron-updater).
 */
const PROD_CP_URL = "https://app.revostudioai.com";
function controlPlaneBase() {
    const env = process.env.REVO_CP_URL;
    const base = env && env.trim() ? env : PROD_CP_URL;
    return base.replace(/\/+$/, "");
}
