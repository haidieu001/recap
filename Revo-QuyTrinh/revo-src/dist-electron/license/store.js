"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadState = loadState;
exports.saveState = saveState;
exports.clearState = clearState;
const electron_1 = require("electron");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const secure_store_js_1 = require("../secure-store.js");
const EMPTY = {
    token: null,
    user: null,
    deviceIdHash: null,
    activeLicenseId: null,
    licenses: [],
    entitlement: null,
    signature: null,
    pendingCharges: [],
    updatedAt: null,
};
function filePath() {
    return node_path_1.default.join(electron_1.app.getPath("userData"), "license.bin");
}
let cache = null;
function loadState() {
    if (cache)
        return cache;
    try {
        const raw = node_fs_1.default.readFileSync(filePath(), "utf8");
        const json = (0, secure_store_js_1.decryptValue)(raw);
        cache = json ? { ...EMPTY, ...JSON.parse(json) } : { ...EMPTY };
    }
    catch {
        cache = { ...EMPTY };
    }
    return cache;
}
function saveState(patch) {
    const merged = { ...loadState(), ...patch, updatedAt: new Date().toISOString() };
    cache = merged;
    try {
        node_fs_1.default.writeFileSync(filePath(), (0, secure_store_js_1.encryptValue)(JSON.stringify(merged)), "utf8");
    }
    catch (err) {
        console.error("[License] Failed to persist state:", err);
    }
    return merged;
}
function clearState() {
    cache = { ...EMPTY };
    try {
        node_fs_1.default.rmSync(filePath(), { force: true });
    }
    catch {
        /* ignore */
    }
}
