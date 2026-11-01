"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CpError = void 0;
exports.login = login;
exports.register = register;
exports.getEntitlements = getEntitlements;
exports.getEngines = getEngines;
exports.createUserEngine = createUserEngine;
exports.updateUserEngine = updateUserEngine;
exports.deleteUserEngine = deleteUserEngine;
exports.cloneEngine = cloneEngine;
exports.activate = activate;
exports.trialActivate = trialActivate;
exports.consume = consume;
exports.reportExport = reportExport;
exports.listPlans = listPlans;
exports.buyUrl = buyUrl;
exports.deviceResetUrl = deviceResetUrl;
exports.forgotPasswordUrl = forgotPasswordUrl;
exports.submitFeedback = submitFeedback;
const cpUrl_js_1 = require("../cpUrl.js");
// Thin HTTP client for the control plane's desktop API. Runs in the MAIN process so the
// renderer never sees the session token or talks to the control plane directly.
function cpBaseUrl() {
    return (0, cpUrl_js_1.controlPlaneBase)();
}
class CpError extends Error {
    constructor(code, status, body) {
        super(code);
        this.code = code;
        this.status = status;
        this.body = body;
        this.name = "CpError";
    }
}
exports.CpError = CpError;
async function cpFetch(pathname, opts = {}) {
    const headers = { ...(opts.headers ?? {}) };
    if (opts.body !== undefined)
        headers["Content-Type"] = "application/json";
    if (opts.token)
        headers["Authorization"] = `Bearer ${opts.token}`;
    let res;
    try {
        res = await fetch(`${cpBaseUrl()}${pathname}`, {
            method: opts.method ?? "GET",
            headers,
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        });
    }
    catch (err) {
        throw new CpError("NETWORK_ERROR", 0, String(err));
    }
    const text = await res.text();
    const json = text ? safeParse(text) : null;
    if (!res.ok) {
        const code = (json && typeof json === "object" && "error" in json ? String(json.error) : null) ?? `HTTP_${res.status}`;
        throw new CpError(code, res.status, json);
    }
    return json;
}
function safeParse(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return null;
    }
}
function login(input) {
    return cpFetch("/api/desktop/auth/login", { method: "POST", body: input });
}
function register(input) {
    return cpFetch("/api/desktop/auth/register", { method: "POST", body: input });
}
function getEntitlements(token, deviceIdHash, anomalyHeaders) {
    return cpFetch(`/api/desktop/entitlements?deviceIdHash=${encodeURIComponent(deviceIdHash)}`, { token, headers: anomalyHeaders });
}
function getEngines(token, deviceIdHash) {
    return cpFetch(`/api/desktop/engines?deviceIdHash=${encodeURIComponent(deviceIdHash)}`, { token });
}
function createUserEngine(token, input) {
    return cpFetch("/api/desktop/engines/me", { method: "POST", token, body: input });
}
function updateUserEngine(token, code, patch) {
    return cpFetch(`/api/desktop/engines/me/${encodeURIComponent(code)}`, { method: "PUT", token, body: patch });
}
function deleteUserEngine(token, code) {
    return cpFetch(`/api/desktop/engines/me/${encodeURIComponent(code)}`, { method: "DELETE", token });
}
function cloneEngine(token, deviceIdHash, code) {
    return cpFetch(`/api/desktop/engines/me/clone/${encodeURIComponent(code)}?deviceIdHash=${encodeURIComponent(deviceIdHash)}`, { method: "POST", token });
}
function activate(token, input) {
    return cpFetch("/api/desktop/license/activate", { method: "POST", token, body: input });
}
function trialActivate(token, fingerprintHash) {
    return cpFetch("/api/desktop/trial/activate", { method: "POST", token, body: { fingerprintHash } });
}
function consume(token, input) {
    return cpFetch("/api/desktop/usage/consume", { method: "POST", token, body: input });
}
/** Báo control plane một video ĐÃ XUẤT THÀNH CÔNG (thống kê quản trị). Idempotent theo sourceVideoId. */
function reportExport(token, input) {
    return cpFetch("/api/desktop/usage/export-complete", { method: "POST", token, body: input });
}
function listPlans() {
    return cpFetch("/api/desktop/plans");
}
function buyUrl() {
    return `${cpBaseUrl()}/pricing`;
}
/** Trang khách tự gỡ thiết bị (khi gặp DEVICE_CONFLICT lúc đăng nhập máy mới). */
function deviceResetUrl() {
    return `${cpBaseUrl()}/licenses`;
}
/** Trang xin liên kết đặt lại mật khẩu (quên mật khẩu). Việc đổi mật khẩu diễn ra trên web. */
function forgotPasswordUrl() {
    return `${cpBaseUrl()}/forgot-password`;
}
/** Gửi phản hồi người dùng lên control plane (admin xem ở /admin/feedback). */
function submitFeedback(token, input) {
    return cpFetch("/api/desktop/feedback", { method: "POST", token, body: input });
}
