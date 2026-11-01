"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifyEd25519 = verifyEd25519;
const node_crypto_1 = __importDefault(require("node:crypto"));
const electron_1 = require("electron");
// Verifies Ed25519 signatures produced by the control plane (Appendix A2). The app embeds
// ONLY the public key — it cannot forge a "Max ∞" entitlement. The signed bytes are a
// canonical JSON encoding identical to the server's (admin/src/lib/entitlements/sign.ts)
// and the Python backend's, so all three agree byte-for-byte.
// Public key (base64-encoded PEM) nhúng sẵn — KHỚP cặp khóa ký của control plane (admin/.env
// LICENSE_SIGN_PRIVATE_KEY). Public key an toàn để commit; app KHÔNG thể tự ký entitlement.
// 2026-06: ĐỒNG BỘ về đúng public key của admin DEV_DEFAULTS + backend — trước đó 3 nơi nhúng 3
// key khác nhau nên entitlement admin ký bị từ chối (mọi tài khoản tụt về Free → lỗi "Thiếu giấy phép").
// 2026-07 (V3 hardening): bản ĐÓNG GÓI (app.isPackaged) CHỈ dùng key nhúng — env
// REVO_LICENSE_PUBLIC_KEY KHÔNG override được (nếu không, cracker trỏ env sang public key của họ rồi
// tự ký "Max ∞"). Chỉ dev (chạy từ source) mới cho override để xoay khóa khi test.
const DEV_PUBLIC_KEY_B64 = "LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUNvd0JRWURLMlZ3QXlFQVA2ZFVIVWVVRktsTzNhaUk2eW9Ba2NCUHBYb2IzVkZXTUFZRkVucmhHUDg9Ci0tLS0tRU5EIFBVQkxJQyBLRVktLS0tLQo=";
/** Deterministic JSON: recursively sorted keys, compact separators. */
function canonicalize(value) {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(canonicalize).join(",")}]`;
    const obj = value;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`).join(",")}}`;
}
let keyCache = null;
function publicKey() {
    if (!keyCache) {
        // Bản đóng gói: BỎ QUA env override — chỉ tin key nhúng (V3). Dev: cho override để xoay khóa.
        const b64 = electron_1.app.isPackaged
            ? DEV_PUBLIC_KEY_B64
            : process.env.REVO_LICENSE_PUBLIC_KEY || DEV_PUBLIC_KEY_B64;
        keyCache = node_crypto_1.default.createPublicKey(Buffer.from(b64, "base64").toString("utf8"));
    }
    return keyCache;
}
/** True iff `signature` (base64url) is a valid Ed25519 signature over `payload`. */
function verifyEd25519(payload, signature) {
    try {
        return node_crypto_1.default.verify(null, Buffer.from(canonicalize(payload), "utf8"), publicKey(), Buffer.from(signature, "base64url"));
    }
    catch {
        return false;
    }
}
