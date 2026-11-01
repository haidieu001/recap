"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FlowCapture = void 0;
const recipes_js_1 = require("./recipes.js");
const MEDIA_RE = /(googleusercontent|lh3\.google|ggpht|\.png|\.jpe?g|\.webp|\.mp4|\.webm)/i;
// Headers KHÔNG nên gửi lại nguyên si khi replay (volatile / do net stack tự set; Authorization đọc tươi).
const SKIP_HEADERS = /^(content-length|host|connection|accept-encoding|cookie|authorization|:.*)$/i;
// Endpoint ANALYTICS/log — KHÔNG phải tạo media (capture hay bắt nhầm vì body chứa text gõ vào).
const DENY_URL = /(batchLogFrontendEvents|clearcut|play\.google|gen_204|jserror|\/log\b|analytics|csi\?|metric)/i;
/** Thay mọi recaptchaContext.token (dùng-1-lần, nhạy cảm) trong body bằng placeholder để bơm tươi. */
function sanitizeRecaptcha(body) {
    try {
        const obj = JSON.parse(body);
        const walk = (o) => {
            if (!o || typeof o !== "object")
                return;
            if (o.recaptchaContext && typeof o.recaptchaContext === "object") {
                o.recaptchaContext.token = (0, recipes_js_1.recaptchaToken)();
            }
            for (const k of Object.keys(o))
                walk(o[k]);
        };
        walk(obj);
        return JSON.stringify(obj);
    }
    catch {
        // Body không phải JSON thuần → thay theo regex "token":"..." trong recaptchaContext (best-effort).
        return body.replace(/("recaptchaContext"\s*:\s*\{[^}]*?"token"\s*:\s*")([^"]+)(")/g, (_m, a, _t, c) => a + (0, recipes_js_1.recaptchaToken)() + c);
    }
}
class FlowCapture {
    constructor(wc) {
        this.attached = false;
        this.prompt = "";
        this.kind = "image";
        this.byId = new Map();
        this.finished = [];
        this.wc = wc;
    }
    /** Bật ghi; `prompt` là chuỗi sẽ xuất hiện trong body request tạo (mỏ neo để nhận diện). */
    arm(kind, prompt) {
        this.kind = kind;
        this.prompt = prompt || "";
        this.byId.clear();
        this.finished = [];
        try {
            if (!this.wc.debugger.isAttached())
                this.wc.debugger.attach("1.3");
            this.attached = true;
        }
        catch {
            this.attached = false;
            return false;
        }
        this.onMsg = (_e, method, params) => this.handle(method, params);
        this.wc.debugger.on("message", this.onMsg);
        try {
            this.wc.debugger.sendCommand("Network.enable");
        }
        catch { /* ignore */ }
        return true;
    }
    handle(method, params) {
        try {
            if (method === "Network.requestWillBeSent") {
                const r = params.request || {};
                this.byId.set(params.requestId, {
                    url: r.url || "", method: r.method || "GET", headers: r.headers || {},
                    postData: r.postData,
                });
            }
            else if (method === "Network.responseReceived") {
                const rec = this.byId.get(params.requestId);
                if (rec) {
                    rec.mimeType = params.response?.mimeType;
                    rec.status = params.response?.status;
                }
            }
            else if (method === "Network.loadingFinished") {
                if (this.byId.has(params.requestId))
                    this.finished.push(params.requestId);
            }
        }
        catch { /* ignore */ }
    }
    /** Các biến thể mã hoá của prompt có thể xuất hiện trong body request. */
    variants() {
        const p = this.prompt;
        const out = [p, JSON.stringify(p).slice(1, -1), encodeURIComponent(p)];
        try {
            out.push(p.replace(/ /g, "+"));
        }
        catch { /* ignore */ }
        return [...new Set(out.filter(Boolean))];
    }
    async fullPostData(requestId, rec) {
        const vs = this.variants();
        if (rec.postData && vs.some((v) => rec.postData.includes(v)))
            return rec.postData;
        try {
            const res = await this.wc.debugger.sendCommand("Network.getRequestPostData", { requestId });
            if (res?.postData)
                return res.postData;
        }
        catch { /* ignore */ }
        return rec.postData || "";
    }
    async responseBody(requestId) {
        try {
            const res = await this.wc.debugger.sendCommand("Network.getResponseBody", { requestId });
            if (!res)
                return "";
            return res.base64Encoded ? Buffer.from(res.body, "base64").toString("utf-8") : (res.body || "");
        }
        catch {
            return "";
        }
    }
    /** Tìm request khớp prompt → dựng recipe. Trả null nếu không thấy. */
    async harvest() {
        if (!this.attached || !this.prompt)
            return null;
        const token = (0, recipes_js_1.promptToken)();
        const vs = this.variants();
        // ưu tiên request đã loadingFinished, POST, body chứa prompt (mọi biến thể mã hoá)
        const ids = [...this.byId.keys()];
        ids.sort((a, b) => (this.finished.indexOf(b) - this.finished.indexOf(a)));
        for (const id of ids) {
            const rec = this.byId.get(id);
            if ((rec.method || "GET").toUpperCase() !== "POST")
                continue;
            if (DENY_URL.test(rec.url || ""))
                continue; // bỏ endpoint analytics/log (bắt nhầm)
            const body = await this.fullPostData(id, rec);
            if (!body)
                continue;
            const hit = vs.find((v) => body.includes(v));
            if (!hit)
                continue; // không phải request tạo
            let bodyTemplate = body.split(hit).join(token);
            // BẢO MẬT: xoá mọi reCAPTCHA token đã capture (dùng-1-lần) → đặt placeholder để bơm token tươi.
            bodyTemplate = sanitizeRecaptcha(bodyTemplate);
            // headers tĩnh để gửi lại (bỏ volatile + cookie + Authorization — đọc tươi khi replay)
            const headers = {};
            for (const [k, v] of Object.entries(rec.headers || {})) {
                if (!SKIP_HEADERS.test(k))
                    headers[k] = String(v);
            }
            // đọc response để biết kết quả là operation hay media URL trực tiếp
            const respBody = await this.responseBody(id);
            let resultKind = "unknown";
            let mediaUrlHint;
            const m = respBody.match(/https?:\/\/[^"'\\\s]*?(googleusercontent|lh3\.google|\.png|\.jpe?g|\.webp|\.mp4|\.webm)[^"'\\\s]*/i);
            if (m) {
                resultKind = "media";
                mediaUrlHint = m[0].slice(0, 60);
            }
            else if (/operation|"name"\s*:|"id"\s*:|workflowId|mediaGenerationId/i.test(respBody))
                resultKind = "operation";
            return {
                kind: this.kind, method: "POST", url: rec.url.split("?")[0], headers,
                bodyTemplate, promptToken: token, resultKind, mediaUrlHint,
                learnedAt: Date.now(),
                sample: { status: rec.status || 0, bodyHead: respBody.slice(0, 400) },
            };
        }
        return null;
    }
    detach() {
        try {
            if (this.onMsg)
                this.wc.debugger.off("message", this.onMsg);
        }
        catch { /* ignore */ }
        try {
            if (this.attached && this.wc.debugger.isAttached())
                this.wc.debugger.detach();
        }
        catch { /* ignore */ }
        this.attached = false;
        this.byId.clear();
        this.finished = [];
    }
    /** Tìm URL media trong 1 response JSON bất kỳ (dùng khi replay). */
    static extractMediaUrl(body) {
        const m = (body || "").match(/https?:\/\/[^"'\\\s]*?(googleusercontent|lh3\.google|\.png|\.jpe?g|\.webp|\.mp4|\.webm)[^"'\\\s]*/i);
        return m ? m[0].replace(/\\u003d/g, "=").replace(/\\u0026/g, "&") : null;
    }
    static hasMediaUrl(body) { return MEDIA_RE.test(body || ""); }
}
exports.FlowCapture = FlowCapture;
