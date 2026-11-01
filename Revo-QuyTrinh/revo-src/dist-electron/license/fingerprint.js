"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.machineFingerprint = machineFingerprint;
exports.deviceIdHash = deviceIdHash;
exports.fingerprintHash = fingerprintHash;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_os_1 = __importDefault(require("node:os"));
// Stable machine fingerprint: a hash over hardware/OS signals that survives reinstalls
// (so trial-farming via "clear app data + re-register" doesn't get a fresh device — A4).
// It is intentionally derived, not a stored random id.
function primaryMac() {
    const ifaces = node_os_1.default.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
        for (const ni of ifaces[name] ?? []) {
            if (!ni.internal && ni.mac && ni.mac !== "00:00:00:00:00:00")
                return ni.mac;
        }
    }
    return "";
}
let cached = null;
/** Stable per-machine fingerprint (sha256 hex). Cached for the process lifetime. */
function machineFingerprint() {
    if (cached)
        return cached;
    const cpuModel = node_os_1.default.cpus()[0]?.model ?? "";
    const signal = [node_os_1.default.hostname(), node_os_1.default.platform(), node_os_1.default.arch(), cpuModel, String(node_os_1.default.totalmem()), primaryMac()].join("|");
    cached = node_crypto_1.default.createHash("sha256").update(signal).digest("hex");
    return cached;
}
// Device identity (device-lock) and trial fingerprint both key off the same stable hash.
// 64 hex chars satisfies the server's deviceIdHash(min16)/fingerprintHash(min8) checks.
function deviceIdHash() {
    return machineFingerprint();
}
function fingerprintHash() {
    return machineFingerprint();
}
