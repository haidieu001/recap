"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.encryptValue = encryptValue;
exports.decryptValue = decryptValue;
const electron_1 = require("electron");
/**
 * Encrypts a string using Electron's safeStorage. Falls back to Base64 in testing or if unavailable.
 */
function encryptValue(plainText) {
    if (!electron_1.safeStorage.isEncryptionAvailable()) {
        console.warn("[SecureStore] safeStorage is not available. Using Base64 fallback.");
        return Buffer.from(plainText, "utf8").toString("base64");
    }
    const buffer = electron_1.safeStorage.encryptString(plainText);
    return buffer.toString("base64");
}
/**
 * Decrypts a string using Electron's safeStorage. Falls back to Base64 in testing or if unavailable.
 */
function decryptValue(encryptedText) {
    if (!electron_1.safeStorage.isEncryptionAvailable()) {
        console.warn("[SecureStore] safeStorage is not available. Using Base64 fallback.");
        try {
            return Buffer.from(encryptedText, "base64").toString("utf8");
        }
        catch {
            return encryptedText;
        }
    }
    try {
        const buffer = Buffer.from(encryptedText, "base64");
        return electron_1.safeStorage.decryptString(buffer);
    }
    catch (err) {
        console.error("[SecureStore] Decryption failed:", err);
        // If decryption fails (e.g. keys changed), return empty
        return "";
    }
}
