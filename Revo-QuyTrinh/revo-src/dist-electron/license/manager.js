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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.setForcedLogoutNotifier = setForcedLogoutNotifier;
exports.submitFeedback = submitFeedback;
exports.createEngine = createEngine;
exports.updateEngine = updateEngine;
exports.deleteEngine = deleteEngine;
exports.cloneEngine = cloneEngine;
exports.getSidecarInfo = getSidecarInfo;
exports.initLicense = initLicense;
exports.stopLicense = stopLicense;
exports.heartbeat = heartbeat;
exports.heartbeatNow = heartbeatNow;
exports.login = login;
exports.register = register;
exports.activate = activate;
exports.trial = trial;
exports.listLicenses = listLicenses;
exports.consume = consume;
exports.flushPendingCharges = flushPendingCharges;
exports.reportExport = reportExport;
exports.logout = logout;
exports.status = status;
exports.openBuy = openBuy;
exports.openDeviceReset = openDeviceReset;
exports.openForgotPassword = openForgotPassword;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_os_1 = __importDefault(require("node:os"));
const electron_1 = require("electron");
const cp = __importStar(require("./client.js"));
const verify_js_1 = require("./verify.js");
const fingerprint_js_1 = require("./fingerprint.js");
const store_js_1 = require("./store.js");
// Orchestrates the desktop licensing lifecycle in the main process: login → activate →
// heartbeat, verifying every signed entitlement with the embedded public key, caching it,
// and forwarding it to the Python sidecar (the real enforcement point, Phần 5).
// 5 phút: đủ nhanh để "đá" máy đã bị reset giấy phép mà không đè tải control plane. Kết hợp với
// heartbeat kích hoạt lúc cửa sổ được focus (main.ts) để đăng xuất gần như tức thì khi user quay lại.
const HEARTBEAT_MS = 5 * 60 * 1000; // 5 minutes
let sidecar = null;
let heartbeatTimer = null;
// Được main.ts gắn để BÁO renderer khi phiên bị chấm dứt ngoài ý muốn (reset giấy phép / máy khác
// chiếm tài khoản), giúp UI nhảy về màn hình đăng nhập ngay thay vì chờ refresh thủ công.
let forcedLogoutNotifier = null;
/** main.ts đăng ký hàm đẩy sự kiện "bị đăng xuất" xuống renderer (mirror updater.onState). */
function setForcedLogoutNotifier(fn) {
    forcedLogoutNotifier = fn;
}
/**
 * Self-reported integrity token for the licensing gate (A6). Pre-packaging this hashes
 * stable gate identity (embedded key fingerprint + app version); PKG hardening (PHẦN 7)
 * will hash the real signed binary. The control plane records it and flags changes.
 */
function integrityHash() {
    return node_crypto_1.default.createHash("sha256").update(`revo-license-gate-v1|${electron_1.app.getVersion()}`).digest("hex");
}
/** Verify + cache an entitlement, then push it (and engines) to the sidecar. False if invalid. */
async function acceptEntitlement(entitlement, signature) {
    if (entitlement?.kind !== "entitlement" || !(0, verify_js_1.verifyEd25519)(entitlement, signature)) {
        console.warn("[License] Rejected entitlement: signature/shape invalid");
        return false;
    }
    // Lệch vân tay thiết bị: CHỈ cảnh báo, KHÔNG từ chối — việc hạ-tier nhầm khi vân tay drift
    // (update Windows/đổi MAC) chính là nguyên nhân tài khoản Max thật bị chặn. Ràng buộc
    // "1 máy/tài khoản" được xử lý ở bước ĐĂNG NHẬP trên control plane (Phase B).
    if (entitlement.deviceIdHash && entitlement.deviceIdHash !== (0, fingerprint_js_1.deviceIdHash)()) {
        console.warn("[License] entitlement device mismatch — chấp nhận (chỉ cảnh báo)");
    }
    (0, store_js_1.saveState)({ entitlement, signature });
    await forwardToSidecar(entitlement, signature);
    // A5 + mở rộng: kéo channel engines theo TÀI KHOẢN (global gated theo min_tier + engine USER của họ).
    await syncEngines();
    return true;
}
/**
 * Fetch engines theo tài khoản và đẩy vào sidecar overlay. Luôn fetch khi đã đăng nhập (không còn
 * gate `advanced`) — vì user tier thấp vẫn có engine của CHÍNH HỌ + summary (body premium được server
 * gate theo min_tier). Chưa đăng nhập / logout → engines rỗng → overlay bị xoá (chỉ còn bundle).
 */
async function syncEngines() {
    const state = (0, store_js_1.loadState)();
    if (!sidecar)
        return;
    let engines = [];
    if (state.token) {
        try {
            const res = await cp.getEngines(state.token, (0, fingerprint_js_1.deviceIdHash)());
            engines = res.engines;
        }
        catch (err) {
            console.warn("[License] Fetch engines failed:", String(err));
            return; // keep whatever overlay the sidecar already has
        }
    }
    try {
        await fetch(`${sidecar.baseUrl}/internal/engines`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Studio-Token": sidecar.token },
            body: JSON.stringify({ engines }),
        });
    }
    catch (err) {
        console.warn("[License] Forward engines to sidecar failed:", String(err));
    }
}
function requireToken() {
    return (0, store_js_1.loadState)().token ?? null;
}
/** Gửi phản hồi (báo lỗi / góp ý) lên control plane. Tự đính kèm phiên bản app + nền tảng. */
async function submitFeedback(input) {
    const token = requireToken();
    if (!token)
        return { ok: false, error: "AUTH_REQUIRED" };
    const message = (input?.message ?? "").trim();
    if (!message)
        return { ok: false, error: "EMPTY_MESSAGE" };
    try {
        await cp.submitFeedback(token, {
            type: input.type,
            message: message.slice(0, 5000),
            appVersion: electron_1.app.getVersion(),
            platform: process.platform,
        });
        return { ok: true };
    }
    catch (err) {
        return { ok: false, error: err instanceof cp.CpError ? err.code : "FEEDBACK_FAILED" };
    }
}
async function createEngine(input) {
    const token = requireToken();
    if (!token)
        return { ok: false, error: "AUTH_REQUIRED" };
    try {
        const res = await cp.createUserEngine(token, input);
        await syncEngines(); // refresh overlay → engine mới hiện ngay
        return { ok: true, code: res.code };
    }
    catch (err) {
        return { ok: false, error: err instanceof cp.CpError ? err.code : "ENGINE_CREATE_FAILED" };
    }
}
async function updateEngine(code, patch) {
    const token = requireToken();
    if (!token)
        return { ok: false, error: "AUTH_REQUIRED" };
    try {
        const res = await cp.updateUserEngine(token, code, patch);
        await syncEngines();
        return { ok: true, code: res.code };
    }
    catch (err) {
        return { ok: false, error: err instanceof cp.CpError ? err.code : "ENGINE_UPDATE_FAILED" };
    }
}
async function deleteEngine(code) {
    const token = requireToken();
    if (!token)
        return { ok: false, error: "AUTH_REQUIRED" };
    try {
        await cp.deleteUserEngine(token, code);
        await syncEngines();
        return { ok: true };
    }
    catch (err) {
        return { ok: false, error: err instanceof cp.CpError ? err.code : "ENGINE_DELETE_FAILED" };
    }
}
async function cloneEngine(code) {
    const token = requireToken();
    if (!token)
        return { ok: false, error: "AUTH_REQUIRED" };
    try {
        const res = await cp.cloneEngine(token, (0, fingerprint_js_1.deviceIdHash)(), code);
        await syncEngines();
        return { ok: true, code: res.code };
    }
    catch (err) {
        return { ok: false, error: err instanceof cp.CpError ? err.code : "ENGINE_CLONE_FAILED" };
    }
}
async function forwardToSidecar(entitlement, signature) {
    if (!sidecar)
        return;
    try {
        await fetch(`${sidecar.baseUrl}/internal/entitlements`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Studio-Token": sidecar.token },
            body: JSON.stringify({ entitlement, signature }),
        });
    }
    catch (err) {
        // The sidecar may not be up yet, or may predate Phần 5 — non-fatal.
        console.warn("[License] Forward entitlement to sidecar failed:", String(err));
    }
}
/** Sidecar (baseUrl + X-Studio-Token) cho module khác gọi backend local (vd Telegram relay). */
function getSidecarInfo() {
    return sidecar;
}
/** Initialise after the sidecar is up: replay the cached entitlement and start heartbeat. */
async function initLicense(sidecarInfo) {
    sidecar = sidecarInfo;
    const state = (0, store_js_1.loadState)();
    if (state.entitlement && state.signature) {
        await forwardToSidecar(state.entitlement, state.signature);
    }
    if (state.token) {
        void heartbeat();
        startHeartbeat();
        void flushPendingCharges(); // đối soát lượt chờ (nếu lần trước export lúc offline)
    }
}
function startHeartbeat() {
    if (heartbeatTimer)
        return;
    heartbeatTimer = setInterval(() => void heartbeat(), HEARTBEAT_MS);
}
function stopLicense() {
    if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
    }
}
/**
 * Refresh the entitlement from the control plane. Offline → keep cache (grace).
 * Gọi thủ công (heartbeatNow) khi cửa sổ được focus để đá máy bị reset gần như tức thì.
 */
async function heartbeat() {
    const state = (0, store_js_1.loadState)();
    if (!state.token)
        return;
    try {
        const anomalyHeaders = {
            "X-Client-Now": String(Date.now()),
            "X-Fingerprint": (0, fingerprint_js_1.fingerprintHash)(),
            "X-Integrity": integrityHash(),
        };
        const { entitlement, signature } = await cp.getEntitlements(state.token, (0, fingerprint_js_1.deviceIdHash)(), anomalyHeaders);
        await acceptEntitlement(entitlement, signature);
        void flushPendingCharges(); // có mạng → đối soát lượt chờ (offline export trước đó)
    }
    catch (err) {
        if (err instanceof cp.CpError && err.status === 401) {
            // Token bị thu hồi / hết hạn HOẶC thiết bị bị reset giấy phép (DEVICE_RESET) / máy khác chiếm
            // tài khoản → đăng xuất NGAY và báo renderer để "đá" người dùng về màn hình đăng nhập.
            console.warn(`[License] Heartbeat unauthorized (${err.code}) — đăng xuất & đá phiên`);
            logout();
            forcedLogoutNotifier?.();
        }
        // Network errors: keep the cached entitlement (offline grace handled by status()).
    }
}
/** Chạy một nhịp heartbeat ngay (dùng khi cửa sổ focus). Không ném — nuốt mọi lỗi bên trong. */
function heartbeatNow() {
    void heartbeat();
}
async function login(email, password) {
    try {
        const res = await cp.login({ email, password, deviceIdHash: (0, fingerprint_js_1.deviceIdHash)() });
        (0, store_js_1.saveState)({ token: res.token, user: res.user, licenses: res.licenses });
        await acceptEntitlement(res.entitlement, res.signature);
        startHeartbeat();
        // Tự gắn license đang còn hiệu lực vào máy này NGAY sau đăng nhập — kể cả sau khi ĐỔI MÁY
        // (reset trên web đã deactivate thiết bị cũ nên license trở lại trạng thái chưa-gắn). Nhờ vậy máy
        // mới nhận đúng gói đang dùng mà KHÔNG cần vào Settings kích hoạt tay. Ưu tiên license khớp tier
        // của entitlement hiện tại (vd Pro); tier hiển thị vốn theo tài khoản nên luôn đúng dù bind cái nào.
        // Không đụng license đã gắn ở máy khác. Lỗi ở đây không nghiêm trọng: đăng nhập đã thành công.
        const unbound = res.licenses.filter((l) => !l.bound);
        if (unbound.length > 0) {
            const tier = res.entitlement?.tier;
            const pick = (tier && unbound.find((l) => l.planCode.startsWith(tier))) || unbound[0];
            try {
                await activate(pick.id);
            }
            catch (err) {
                console.warn("[License] Auto-activate after login failed:", String(err));
            }
        }
        return { ok: true };
    }
    catch (err) {
        if (err instanceof cp.CpError) {
            // DEVICE_CONFLICT: kèm số lượt đổi thiết bị còn lại + thời điểm gắn máy cũ để UI hiển thị đẹp.
            if (err.code === "DEVICE_CONFLICT") {
                const body = (err.body ?? {});
                return { ok: false, error: "DEVICE_CONFLICT", reset: body.reset, boundAt: body.boundAt ?? null };
            }
            return { ok: false, error: err.code };
        }
        return { ok: false, error: "LOGIN_FAILED" };
    }
}
async function register(email, password, name) {
    try {
        const res = await cp.register({ email, password, name });
        return { ok: true, devLink: res.devLink };
    }
    catch (err) {
        return { ok: false, error: err instanceof cp.CpError ? err.code : "REGISTER_FAILED" };
    }
}
async function activate(licenseId) {
    const state = (0, store_js_1.loadState)();
    if (!state.token)
        return { ok: false, error: "AUTH_REQUIRED" };
    try {
        const res = await cp.activate(state.token, {
            licenseId,
            deviceIdHash: (0, fingerprint_js_1.deviceIdHash)(),
            deviceFingerprintHash: (0, fingerprint_js_1.fingerprintHash)(),
            deviceLabel: node_os_1.default.hostname(),
            os: `${node_os_1.default.platform()} ${node_os_1.default.release()}`,
            appVersion: electron_1.app.getVersion(),
        });
        if (res.status === "DEVICE_LIMIT_REACHED")
            return { ok: false, error: "DEVICE_LIMIT_REACHED" };
        (0, store_js_1.saveState)({ activeLicenseId: res.licenseId });
        const accepted = await acceptEntitlement(res.entitlement, res.signature);
        if (!accepted) {
            console.error("[License] activate(): entitlement rejected — server key likely mismatches embedded public key.");
            return { ok: false, error: "ENTITLEMENT_REJECTED" };
        }
        return { ok: true };
    }
    catch (err) {
        return { ok: false, error: err instanceof cp.CpError ? err.code : "ACTIVATION_FAILED" };
    }
}
async function trial() {
    const state = (0, store_js_1.loadState)();
    if (!state.token)
        return { ok: false, error: "AUTH_REQUIRED" };
    try {
        const res = await cp.trialActivate(state.token, (0, fingerprint_js_1.fingerprintHash)());
        // Bind this device to the freshly granted Pro license so it's usable immediately.
        const activated = await activate(res.licenseId);
        if (!activated.ok)
            return activated;
        return { ok: true };
    }
    catch (err) {
        // Do NOT add any fallback for TRIAL_ALREADY_USED or TRIAL_FINGERPRINT_USED.
        // The server is the single source of truth for trial eligibility.
        // One trial per account AND per device fingerprint — no bypass allowed.
        return { ok: false, error: err instanceof cp.CpError ? err.code : "TRIAL_FAILED" };
    }
}
/** Licenses owned by the user (from the last login) for the activation picker. */
function listLicenses() {
    return (0, store_js_1.loadState)().licenses;
}
/**
 * Tính 1 lượt cho VIDEO NGUỒN (lúc Export). Idempotent theo `sourceVideoId`: export lại / xuất đa
 * ngôn ngữ (bản con dùng id gốc) KHÔNG bị tính thêm — server (control plane) là nguồn chân lý.
 *  - Hết trần ⇒ { ok:false, error:'QUOTA_EXCEEDED' } (caller chặn export TRƯỚC khi render).
 *  - Lỗi hạ tầng (offline / 5xx) ⇒ { ok:false } NHƯNG ghi "lượt chờ" để đối soát khi online
 *    (caller fail-open cho export). QUOTA_EXCEEDED / 401 là dứt khoát → không ghi chờ.
 */
async function consume(kind, sourceVideoId) {
    const state = (0, store_js_1.loadState)();
    if (!state.token)
        return { ok: false, error: "AUTH_REQUIRED" };
    try {
        const res = await cp.consume(state.token, { kind, deviceIdHash: (0, fingerprint_js_1.deviceIdHash)(), sourceVideoId });
        await acceptEntitlement(res.entitlement, res.signature);
        removePendingCharge(sourceVideoId); // nếu từng chờ, giờ đã tính xong
        return { ok: true, permit: res.permit, permitSignature: res.permitSignature };
    }
    catch (err) {
        const code = err instanceof cp.CpError ? err.code : "CONSUME_FAILED";
        const definitive = code === "QUOTA_EXCEEDED" || (err instanceof cp.CpError && err.status === 401);
        if (!definitive)
            addPendingCharge(kind, sourceVideoId); // offline/5xx → đối soát sau
        return { ok: false, error: code };
    }
}
// ── "Lượt chờ đối soát" (offline export) ──────────────────────────────────────────────────────
function addPendingCharge(kind, sourceVideoId) {
    const pending = (0, store_js_1.loadState)().pendingCharges ?? [];
    if (pending.some((p) => p.sourceVideoId === sourceVideoId))
        return; // dedupe theo video nguồn
    (0, store_js_1.saveState)({ pendingCharges: [...pending, { kind, sourceVideoId }] });
}
function removePendingCharge(sourceVideoId) {
    const pending = (0, store_js_1.loadState)().pendingCharges ?? [];
    const next = pending.filter((p) => p.sourceVideoId !== sourceVideoId);
    if (next.length !== pending.length)
        (0, store_js_1.saveState)({ pendingCharges: next });
}
/**
 * Đối soát các "lượt chờ" khi có mạng: gọi lại consume cho từng video nguồn (idempotency server đảm
 * bảo không tính trùng). Thành công/đã-tính → bỏ khỏi hàng chờ; QUOTA_EXCEEDED/401 → cũng bỏ (video
 * đã lỡ export do fail-open, không đòi lại được); lỗi hạ tầng → giữ lại thử lần sau.
 */
async function flushPendingCharges() {
    const state = (0, store_js_1.loadState)();
    const token = state.token;
    const pending = state.pendingCharges ?? [];
    if (!token || pending.length === 0)
        return;
    const remaining = [];
    for (const p of pending) {
        try {
            const res = await cp.consume(token, { kind: p.kind, deviceIdHash: (0, fingerprint_js_1.deviceIdHash)(), sourceVideoId: p.sourceVideoId });
            await acceptEntitlement(res.entitlement, res.signature);
        }
        catch (err) {
            const definitive = err instanceof cp.CpError && (err.code === "QUOTA_EXCEEDED" || err.status === 401);
            if (!definitive)
                remaining.push(p);
            else
                console.warn(`[License] Bỏ lượt chờ ${p.sourceVideoId} (${err instanceof cp.CpError ? err.code : String(err)}).`);
        }
    }
    (0, store_js_1.saveState)({ pendingCharges: remaining });
}
/**
 * Báo control plane một video ĐÃ XUẤT THÀNH CÔNG (để admin thống kê tổng số video mỗi user tạo).
 * Thuần thống kê — KHÔNG tính quota, KHÔNG chặn gì; mọi lỗi (offline/5xx/chưa đăng nhập) nuốt im lặng.
 * Server idempotent theo sourceVideoId nên gọi lại (re-export / fan-out) vô hại.
 */
async function reportExport(sourceVideoId) {
    const state = (0, store_js_1.loadState)();
    if (!state.token)
        return; // chưa đăng nhập (dev-bypass/free offline) → không có gì để thống kê
    try {
        await cp.reportExport(state.token, { sourceVideoId });
    }
    catch (err) {
        console.warn(`[License] report export ${sourceVideoId} thất bại (bỏ qua):`, err instanceof cp.CpError ? err.code : String(err));
    }
}
function logout() {
    (0, store_js_1.clearState)();
    stopLicense();
    // Tell the sidecar to fall back to Free + drop the server engine overlay.
    void forwardToSidecarFree();
    void syncEngines(); // token đã xoá → engines rỗng → clear overlay
}
async function forwardToSidecarFree() {
    if (!sidecar)
        return;
    try {
        await fetch(`${sidecar.baseUrl}/internal/entitlements`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Studio-Token": sidecar.token },
            body: JSON.stringify({ entitlement: null, signature: null }),
        });
    }
    catch {
        /* ignore */
    }
}
const FREE_LIMIT = { recap: 3, aiCreator: 3 };
/** Renderer-facing snapshot. Advisory for UX only — the backend permit is the real gate. */
function status() {
    const state = (0, store_js_1.loadState)();
    const ent = state.entitlement;
    const now = Date.now();
    let tier = "free";
    let advanced = false;
    let unlimited = false;
    let limit = { ...FREE_LIMIT };
    let usage = { recap: 0, aiCreator: 0 };
    let expiresAt = null;
    let offline = false;
    if (ent) {
        const fresh = now <= Date.parse(ent.validUntil);
        const inGrace = now <= Date.parse(ent.offlineGraceUntil);
        // Honour the cached entitlement while fresh, or — for Max only — within offline grace.
        if (fresh || (ent.unlimited && inGrace)) {
            tier = ent.tier;
            advanced = ent.advanced;
            unlimited = ent.unlimited;
            limit = ent.limit;
            expiresAt = ent.expiresAt;
            offline = !fresh;
        }
        usage = ent.usage;
    }
    return {
        loggedIn: !!state.token,
        user: state.user,
        tier,
        advanced,
        unlimited,
        limit,
        usage,
        expiresAt,
        activeLicenseId: state.activeLicenseId,
        deviceIdHash: (0, fingerprint_js_1.deviceIdHash)(),
        offline,
    };
}
function openBuy() {
    return cp.buyUrl();
}
/** URL trang web để gỡ thiết bị (xử lý DEVICE_CONFLICT khi đăng nhập máy mới). */
function openDeviceReset() {
    return cp.deviceResetUrl();
}
/** URL trang web "quên mật khẩu" — nhận liên kết đặt lại qua email. */
function openForgotPassword() {
    return cp.forgotPasswordUrl();
}
