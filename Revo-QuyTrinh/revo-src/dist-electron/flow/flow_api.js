"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VIDEO_MODEL_KEYS = void 0;
exports.getAccessToken = getAccessToken;
exports.clearToken = clearToken;
exports.cachedEmail = cachedEmail;
exports.flowFetch = flowFetch;
exports.buildImageBodyDirect = buildImageBodyDirect;
exports.buildStreamChatBody = buildStreamChatBody;
exports.buildApprovalBody = buildApprovalBody;
exports.buildVideoStatusBody = buildVideoStatusBody;
exports.mapVideoAspect = mapVideoAspect;
exports.pickAbraModel = pickAbraModel;
exports.resolveVideoModelKey = resolveVideoModelKey;
exports.buildOmniVideoBody = buildOmniVideoBody;
exports.buildUploadImageBody = buildUploadImageBody;
exports.buildCreateEntityBody = buildCreateEntityBody;
exports.buildCreateProjectBody = buildCreateProjectBody;
exports.buildUpdateEntityBody = buildUpdateEntityBody;
exports.apiGenerateImage = apiGenerateImage;
exports.apiSubmitVideo = apiSubmitVideo;
exports.apiUploadImage = apiUploadImage;
exports.apiSubmitVideoOmni = apiSubmitVideoOmni;
exports.apiPollVideo = apiPollVideo;
exports.apiVideoUrl = apiVideoUrl;
exports.apiCreateProject = apiCreateProject;
exports.apiCreateEntity = apiCreateEntity;
exports.apiUpdateEntity = apiUpdateEntity;
exports.apiCredits = apiCredits;
exports.apiDownload = apiDownload;
exports.normName = normName;
exports.sha256B64 = sha256B64;
exports.recordImage = recordImage;
exports.findImageBySha = findImageBySha;
exports.recordEntity = recordEntity;
exports.findEntityByName = findEntityByName;
/**
 * Lõi gọi THẲNG API Google Flow (labs.google) bằng fetch-in-page — thay cho "học/replay recipe".
 *
 * Khác recipe cũ: KHÔNG còn học bodyTemplate từ network; dựng request HARDCODE từ payload thật (xem
 * docs/flow-api-reference.md). Token Bearer lấy SẠCH qua `GET /fx/api/auth/session` (không sniff),
 * cache theo `expires`. reCAPTCHA Enterprise vẫn bắt buộc cho endpoint TẠO (ảnh/video) → lấy tươi
 * in-page lúc gửi. Mọi fetch CHẠY TRONG TRANG labs.google (cookie phiên + grecaptcha chỉ có ở đó).
 *
 * Module này KHÔNG phụ thuộc chrome_flow (tránh vòng import): nó nhận `FlowApiCtx` — một adapter mỏng
 * bọc CDP (evalJs chạy JS in-page + loadResource tải asset không-CORS). chrome_flow tạo adapter này.
 */
const electron_1 = require("electron");
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const session_js_1 = require("./session.js");
const replay_js_1 = require("./replay.js");
const recipes_js_1 = require("./recipes.js");
const DEBUG = process.env.FLOW_DEBUG === "1" || process.env.FLOW_DEBUG === "true";
function dbg(...a) { if (DEBUG)
    console.log("[FlowApi]", ...a); }
const HOST_API = "https://aisandbox-pa.googleapis.com";
const HOST_TRPC = "https://labs.google/fx/api/trpc";
const SESSION_URL = "https://labs.google/fx/api/auth/session";
// API key công khai của web Flow (đứng trong URL credits) — không phải secret tài khoản.
const CREDITS_KEY = "AIzaSyBtrm0o5ab1c-Ec8ZuLcGt3oJAA5VWt3pY";
// siteKey reCAPTCHA Enterprise của web Flow (param `k` trong URL recaptcha/enterprise — công khai, KHÔNG
// phải secret). Fallback khi máy chưa "học" được siteKey (flow-recaptcha.json trống). Action vẫn truyền
// riêng theo endpoint (IMAGE_GENERATION / CHAT_GENERATION).
const DEFAULT_RECAPTCHA_SITE_KEY = "6LdsFiUsAAAAAIjVDZcuLhaHiDn5nnHVXVRQGeMV";
// ── Omni Flash (abra) — tạo video TRỰC TIẾP qua API async (KHÔNG qua agent chat). Port từ kodelyx/flow-agent.
// Đây là đường tạo video CHÍNH (engine "omni"): submit async → poll batchCheck → tải. Khác hẳn streamChat-agent
// (Veo) vốn mong manh (errorEvent rỗng). Cùng host/token/reCAPTCHA với phần ảnh nên dùng lại flowFetch nguyên.
const OMNI_T2V = `${HOST_API}/v1/video:batchAsyncGenerateVideoText`;
const OMNI_I2V = `${HOST_API}/v1/video:batchAsyncGenerateVideoStartImage`;
const OMNI_FL = `${HOST_API}/v1/video:batchAsyncGenerateVideoStartAndEndImage`;
const OMNI_R2V = `${HOST_API}/v1/video:batchAsyncGenerateVideoReferenceImages`;
const OMNI_EDIT = `${HOST_API}/v1/video:batchAsyncGenerateVideoEditVideo`;
const OMNI_UPLOAD = `${HOST_API}/v1/flow/uploadImage`;
// Action reCAPTCHA cho endpoint video async. Ảnh dùng IMAGE_GENERATION, agent dùng CHAT_GENERATION; các
// endpoint batchAsyncGenerateVideo* nhiều khả năng dùng VIDEO_GENERATION. ĐỂ DỄ SỬA: nếu chạy gặp 403/
// INVALID_RECAPTCHA → sniff action thật (JS_RECAPTCHA_HOOK) rồi đổi hằng số này.
const RECAPTCHA_ACTION_VIDEO = "VIDEO_GENERATION";
const ABRA_DURATIONS = [4, 6, 8, 10];
const tokenCache = new Map();
const JS_READ_SESSION = `(async()=>{try{
  const r=await fetch(${JSON.stringify(SESSION_URL)},{credentials:'include',headers:{'accept':'application/json'}});
  const t=await r.text(); let j={}; try{j=JSON.parse(t);}catch(e){}
  return {ok:r.ok,status:r.status,token:(j&&j.access_token)||'',expires:(j&&j.expires)||'',email:(j&&j.user&&j.user.email)||''};
}catch(e){return {ok:false,status:0,token:'',reason:String(e&&e.message||e)};}})()`;
/** Token Bearel tươi (cache theo `expires`, refresh khi còn <60s). Trả CHUỖI đã kèm "Bearer ". */
async function getAccessToken(ctx, force = false) {
    const hit = tokenCache.get(ctx.accountId);
    if (!force && hit && hit.token && Date.now() < hit.expMs - 60000)
        return `Bearer ${hit.token}`;
    const out = await ctx.evalJs(JS_READ_SESSION).catch((e) => ({ ok: false, reason: String(e) }));
    if (!out || !out.token) {
        dbg("auth/session chưa có token:", out?.status, out?.reason);
        throw new session_js_1.FlowError("FLOW_AUTH", "Chưa lấy được token Flow (mở/đăng nhập 1 project Flow rồi thử lại).");
    }
    const expMs = out.expires ? Date.parse(out.expires) : (Date.now() + 50 * 60000);
    tokenCache.set(ctx.accountId, { token: out.token, expMs: isNaN(expMs) ? Date.now() + 50 * 60000 : expMs, email: out.email });
    dbg("token lấy được, hết hạn", out.expires || "(?)", "email", out.email || "(?)");
    return `Bearer ${out.token}`;
}
function clearToken(accountId) { tokenCache.delete(accountId); }
function cachedEmail(accountId) { return tokenCache.get(accountId)?.email; }
/** JS in-page: (tuỳ chọn) lấy recaptcha tươi + bơm vào body, gắn Bearer, fetch, trả text. */
function jsFlowFetch(o) {
    const A = JSON.stringify;
    return `(async()=>{try{
  const url=${A(o.url)}, method=${A(o.method)}, ct=${A(o.contentType)}, auth=${A(o.auth)};
  const siteKey=${A(o.siteKey)}, action=${A(o.action)}, sse=${o.sse ? "true" : "false"};
  let body=${A(o.body)};
  if(!auth) return {ok:false,status:0,reason:'no-auth'};
  if(action){
    if(!siteKey) return {ok:false,status:0,reason:'no-recaptcha-cfg'};
    let token='';
    try{ await new Promise(r=>{try{window.grecaptcha.enterprise.ready(r);}catch(e){r();}});
      token=await window.grecaptcha.enterprise.execute(siteKey,{action:action}); }
    catch(e){ return {ok:false,status:0,reason:'recaptcha-failed: '+String(e&&e.message||e)}; }
    if(!token) return {ok:false,status:0,reason:'recaptcha-empty'};
    try{ const obj=JSON.parse(body||'{}');
      (function walk(x){ if(!x||typeof x!=='object') return;
        if(x.recaptchaContext&&typeof x.recaptchaContext==='object') x.recaptchaContext.token=token;
        for(const k in x) walk(x[k]); })(obj);
      body=JSON.stringify(obj);
    }catch(e){ /* body không phải JSON → bỏ qua */ }
  }
  const headers={'Authorization':auth};
  if(ct) headers['Content-Type']=ct;
  if(sse) headers['Accept']='text/event-stream';
  const init={method:method,headers:headers,credentials:'include'};
  if(method!=='GET'&&method!=='HEAD') init.body=body;
  const resp=await fetch(url,init);
  const text=await resp.text();
  return {ok:resp.ok,status:resp.status,text:(text||'')};
}catch(e){return {ok:false,status:0,reason:String(e&&e.message||e)};}})()`;
}
/** Gọi 1 endpoint Flow trong trang. Tự lấy token (cache); 401 → làm tươi token + thử lại 1 lần.
 *  429 → ném FLOW_QUOTA/FLOW_RATE_LIMIT. Trả {ok,status,text,json}. */
async function flowFetch(ctx, opts) {
    const method = opts.method || "POST";
    const contentType = method === "GET" ? "" : (opts.contentType || "application/json");
    const action = opts.action || "";
    // siteKey: ưu tiên cái đã "học" (flow-recaptcha.json), else fallback hardcode → luôn có cho endpoint TẠO.
    const siteKey = action ? ((0, recipes_js_1.getRecaptchaCfg)()?.siteKey || DEFAULT_RECAPTCHA_SITE_KEY) : "";
    const run = async (auth) => ctx.evalJs(jsFlowFetch({ url: opts.url, method, contentType, body: opts.body ?? "", auth, siteKey, action, sse: !!opts.sse }))
        .catch((e) => ({ ok: false, status: 0, reason: String(e) }));
    let auth = await getAccessToken(ctx);
    let out = await run(auth);
    if (out && out.status === 401) {
        dbg("401 → làm tươi token + thử lại");
        auth = await getAccessToken(ctx, true);
        out = await run(auth);
    }
    const text = out?.text || "";
    if (out?.status === 429 || /RESOURCE_EXHAUSTED|TOO_MANY_REQUESTS|"code"\s*:\s*429/i.test(text)) {
        if (/DAILY_QUOTA|PER_MODEL_DAILY/i.test(text))
            throw new session_js_1.FlowError("FLOW_QUOTA", "Hết quota Flow trong NGÀY.");
        throw new session_js_1.FlowError("FLOW_RATE_LIMIT", "Flow giới hạn tốc độ (429).");
    }
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    }
    catch { /* SSE/non-JSON */ }
    return { ok: !!out?.ok, status: out?.status || 0, text, json, reason: out?.reason };
}
// ───────────────────────────── Builder HARDCODE (payload thật) ─────────────────────────────
const RC_CTX = () => ({ token: "", applicationType: "RECAPTCHA_APPLICATION_TYPE_WEB" });
/** §1 batchGenerateImages — prompt thuần (nhân vật mô tả trong prompt, hoặc gắn entityId). */
function buildImageBodyDirect(o) {
    const sessionId = ";" + Date.now();
    const clientContext = { recaptchaContext: RC_CTX(), projectId: o.projectId, tool: "PINHOLE", sessionId };
    const mediaGenerationContext = { batchId: (0, node_crypto_1.randomUUID)() };
    if (o.entityId)
        mediaGenerationContext.entityContext = { entityId: o.entityId, characterSlot: { imageReferenceIndex: 0 } };
    return {
        clientContext,
        mediaGenerationContext,
        useNewMedia: true,
        requests: [{
                clientContext,
                imageModelName: "NARWHAL",
                imageAspectRatio: (0, replay_js_1.mapAspect)(o.aspect),
                structuredPrompt: { parts: [{ text: o.prompt }] },
                seed: o.seed ?? Math.floor(Math.random() * 1000000),
                imageInputs: [],
            }],
    };
}
/** §3 flowCreationAgent:streamChat — agent tự chọn tool theo parts (t2v / r2v / interpolation).
 *  agentSessionId/clientSessionId/turnNumber tuỳ chọn để gửi lượt 2 (duyệt chi phí) CÙNG phiên. */
function buildStreamChatBody(o) {
    const parts = [];
    const entityReferences = [];
    const seen = new Set();
    for (const er of o.entityRefs || []) {
        if (!er.entityId || seen.has(er.entityId))
            continue;
        seen.add(er.entityId);
        parts.push({ reference: { entity: { handle: er.handle || "", entityId: er.entityId } } });
        entityReferences.push({ entityId: er.entityId, handle: er.handle || "" });
    }
    const mediaReferences = [];
    for (const mr of o.mediaRefs || []) {
        if (!mr.mediaId)
            continue;
        const handle = mr.handle || "reference.png";
        parts.push({ reference: { media: { handle, mediaId: mr.mediaId } } });
        mediaReferences.push({ mediaId: mr.mediaId, handle });
    }
    // ⚠ flowCreationAgent là agent CHAT: phải có CÂU LỆNH mệnh lệnh đứng trước mô tả, nếu không agent
    // không hiểu ý định → từ chối ngay (errorEvent {} rỗng). Mọi capture chạy được đều có dạng này:
    //   r2v  → "tạo với nhân vật này <mô tả>"   (flow-video-debug.json)
    //   intr → "tạo video với ảnh sau <mô tả>"  (flow-video-capture.json)
    //   t2v  → "tạo video: <mô tả>"
    const instr = entityReferences.length ? "Tạo video với nhân vật này"
        : mediaReferences.length ? "Tạo video với các ảnh sau"
            : "Tạo video";
    parts.push({ text: `${instr}: ${o.prompt}` });
    const userMessage = { userPrompt: { parts } };
    if (mediaReferences.length)
        userMessage.mediaReferences = mediaReferences;
    if (entityReferences.length)
        userMessage.entityReferences = entityReferences;
    return {
        agentSessionId: o.agentSessionId || (0, node_crypto_1.randomUUID)(),
        agentClientContext: {
            projectId: `projects/${o.projectId}`,
            clientSessionId: o.clientSessionId || (";" + Date.now()),
            recaptchaContext: RC_CTX(),
            turnNumber: o.turnNumber ?? 1,
        },
        userMessage,
    };
}
/** Lượt 2: DUYỆT chi phí khi agent hỏi `ask_for_permission` → agent gọi generate_video* (mất credit).
 *  Khớp capture thật: field top-level `permissionAction:"PERMISSION_ACTION_APPROVED"` + text "Phê duyệt",
 *  CÙNG agentSessionId + clientSessionId với lượt 1. */
function buildApprovalBody(o) {
    return {
        agentSessionId: o.agentSessionId,
        agentClientContext: {
            projectId: `projects/${o.projectId}`,
            clientSessionId: o.clientSessionId,
            recaptchaContext: RC_CTX(),
        },
        permissionAction: "PERMISSION_ACTION_APPROVED",
        userMessage: { userPrompt: { parts: [{ text: "Phê duyệt" }] } },
    };
}
/** §4 batchCheckAsyncVideoGenerationStatus. */
function buildVideoStatusBody(o) {
    return { media: [{ name: o.mediaId, projectId: o.projectId }] };
}
// ───────────────────────────── Omni Flash (abra) — builder video async ─────────────────────────────
/** "16:9"/"9:16"/"landscape"/"portrait" → VIDEO_ASPECT_RATIO_*. Mặc định LANDSCAPE. */
function mapVideoAspect(aspect) {
    const a = (aspect || "").toLowerCase();
    if (a.includes("9:16") || a.includes("portrait") || a.includes("vertical") || a.includes("dọc")) {
        return "VIDEO_ASPECT_RATIO_PORTRAIT";
    }
    return "VIDEO_ASPECT_RATIO_LANDSCAPE";
}
/** durSec bất kỳ → model abra_t2v_{4,6,8,10}s (làm tròn về mốc gần nhất). */
function pickAbraModel(durSec) {
    const d = Number.isFinite(durSec) && durSec > 0 ? durSec : 8;
    let best = ABRA_DURATIONS[0];
    for (const v of ABRA_DURATIONS)
        if (Math.abs(v - d) < Math.abs(best - d))
            best = v;
    return `abra_t2v_${best}s`;
}
// ── Model video per-PROJECT (kênh) ────────────────────────────────────────────────────────
// id model (config kênh) → videoModelKey THẬT gửi lên API Omni. CHỈ nhận các model KHÔNG kèm aspect
// trong key (chạy đúng cả dọc/ngang) và KHÔNG kèm duration (Veo có độ dài cố định). Bắt thêm key mới
// qua scratch/capture_video_model_key.js rồi thêm vào bảng này (vd Fast Ultra cần key landscape riêng).
exports.VIDEO_MODEL_KEYS = {
    veo3_lite_low: "veo_3_1_t2v_lite_low_priority", // Veo 3 Lite Low (rẻ/ưu tiên thấp)
    veo3_lite: "veo_3_1_t2v_lite", // Veo 3 Lite
};
/** id model per-project → videoModelKey. "" = để pickAbraModel chọn Omni Flash (abra_t2v_{dur}). */
function resolveVideoModelKey(model) {
    if (!model || model === "omni")
        return "";
    return exports.VIDEO_MODEL_KEYS[model] || "";
}
/** clientContext cho endpoint video Omni (recaptchaContext rỗng → flowFetch tự bơm token theo action).
 *  KHÔNG gửi `tier` — server video trả 400 "Unknown name tier at client_context". Khớp định dạng ảnh. */
function omniClientContext(projectId) {
    return { recaptchaContext: RC_CTX(), projectId, tool: "PINHOLE", sessionId: ";" + Date.now() };
}
/** Dựng 1 request item Omni chung (T2V/I2V/FL/R2V) — gắn thêm field tuỳ kiểu. */
function omniRequestItem(prompt, opts) {
    const item = {
        aspectRatio: mapVideoAspect(opts.aspect || ""),
        textInput: { structuredPrompt: { parts: [{ text: prompt }] } },
        videoModelKey: opts.videoModelKey || pickAbraModel(opts.durSec ?? 8),
        seed: opts.seed ?? (Math.floor(Math.random() * 9999) + 1),
        metadata: {},
    };
    if (opts.startImageMediaId)
        item.startImage = { mediaId: opts.startImageMediaId };
    if (opts.endImageMediaId)
        item.endImage = { mediaId: opts.endImageMediaId };
    if (opts.refImageMediaIds && opts.refImageMediaIds.length) {
        item.referenceImages = opts.refImageMediaIds.map((id) => ({ mediaId: id }));
    }
    if (opts.editMediaId) {
        item.editVideo = { mediaId: opts.editMediaId };
        item.videoModelKey = "abra_edit";
    }
    return item;
}
/** Body chung cho mọi endpoint batchAsyncGenerateVideo* (chọn URL theo opts ở apiSubmitVideoOmni). */
function buildOmniVideoBody(o) {
    return {
        mediaGenerationContext: {},
        clientContext: omniClientContext(o.projectId),
        requests: [omniRequestItem(o.prompt, o)],
        useV2ModelConfig: true,
    };
}
/** Body upload ảnh local → mediaId (dùng cho I2V/FL/R2V khi ref chưa có trong Flow). */
function buildUploadImageBody(o) {
    return { clientContext: { tool: "PINHOLE", projectId: o.projectId }, imageBytes: o.base64 };
}
/** §2.1 flow.createEntity (tRPC superjson). */
function buildCreateEntityBody(o) {
    return { json: { projectId: o.projectId, collectionId: null }, meta: { values: { collectionId: ["undefined"] } } };
}
/** project.createProject (tRPC) — tạo Flow project mới. toolName "PINHOLE" (giống UI). */
function buildCreateProjectBody(o) {
    return { json: { projectTitle: o.title, toolName: "PINHOLE" } };
}
/** §2.3 PATCH /v1/flow/entities — đặt tên + gắn ảnh (workflowId) cho entity. */
function buildUpdateEntityBody(o) {
    return {
        entity: {
            projectId: o.projectId,
            entityId: o.entityId,
            entityInfo: {
                displayName: o.displayName,
                characterInfo: { imageReferences: [{ workflowId: o.workflowId }, {}] },
            },
        },
        updateMask: "entityInfo.displayName,entityInfo.characterInfo.imageReferences",
    };
}
/** ẢNH trực tiếp (đúng prompt). Trả {mediaId, fifeUrl, workflowId}. */
async function apiGenerateImage(ctx, projectId, prompt, aspect, opts = {}) {
    const url = `${HOST_API}/v1/projects/${projectId}/flowMedia:batchGenerateImages`;
    const body = JSON.stringify(buildImageBodyDirect({ projectId, prompt, aspect, entityId: opts.entityId }));
    const r = await flowFetch(ctx, { url, method: "POST", contentType: "text/plain;charset=UTF-8", body, action: "IMAGE_GENERATION" });
    if (!r.ok || !r.json) {
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Tạo ảnh Flow lỗi (status ${r.status}): ${r.reason || r.text.slice(0, 200)}`);
    }
    const m0 = (r.json.media || [])[0];
    const g = m0?.image?.generatedImage;
    const wf = (r.json.workflows || [])[0];
    const fifeUrl = g?.fifeUrl || "";
    const mediaId = g?.mediaId || m0?.name || "";
    const workflowId = wf?.name || m0?.workflowId || "";
    if (!fifeUrl)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Response tạo ảnh không có fifeUrl.");
    dbg("apiGenerateImage:", { mediaId, workflowId, fife: fifeUrl.slice(0, 60) });
    return { mediaId, fifeUrl, workflowId };
}
/** Dump text response ra userData để chẩn đoán (chỉ khi FLOW_DEBUG). */
function dumpDebug(name, text) {
    if (!DEBUG)
        return;
    try {
        (0, node_fs_1.writeFileSync)((0, node_path_1.join)(electron_1.app.getPath("userData"), name), text, "utf-8");
    }
    catch { /* ignore */ }
}
/** Moi LÝ DO agent từ chối/không tạo video từ SSE: errorEvent.message → quota → câu chat cuối của agent. */
function extractAgentReason(text) {
    const em = text.match(/"errorEvent"\s*:\s*\{[\s\S]{0,600}?"(?:message|reason|detail|errorMessage|description)"\s*:\s*"([^"]+)"/i);
    if (em)
        return em[1];
    if (/PER_MODEL_DAILY_QUOTA|RESOURCE_EXHAUSTED|insufficient|no credits|out of credits/i.test(text)) {
        return "tài khoản hết quota/credits video (Veo)";
    }
    // agent thường giải thích lý do trong response.text (chat) → lấy câu cuối.
    const texts = [...text.matchAll(/"text"\s*:\s*"((?:[^"\\]|\\.){8,})"/g)].map((x) => x[1]);
    if (texts.length) {
        try {
            return JSON.parse('"' + texts[texts.length - 1] + '"').slice(0, 240);
        }
        catch {
            return texts[texts.length - 1].slice(0, 240);
        }
    }
    // errorEvent RỖNG (không message, không text) = agent từ chối ngay — thường reCAPTCHA action sai /
    // prompt rỗng / phiên không hợp lệ. Xem flow-video-request.json để so với request manual chạy được.
    if (/"errorEvent"\s*:\s*\{\s*\}/.test(text))
        return "agent từ chối ngay (errorEvent rỗng) — prompt thiếu CÂU LỆNH 'tạo video' (agent chat không hiểu mô tả thuần)";
    return "không rõ (xem flow-video-response.json)";
}
/** Rút media_id (video async) từ SSE streamChat. */
function extractMediaId(text) {
    const am = text.match(/"media_id"\s*:\s*"([0-9a-fA-F-]{36})"/i);
    if (am)
        return am[1];
    const vm = text.match(/"mediaId"\s*:\s*"([0-9a-fA-F-]{36})"/i);
    return vm ? vm[1] : "";
}
/**
 * SUBMIT video (streamChat SSE) — HAI LƯỢT: agent Veo trả về `ask_for_permission` (hỏi duyệt chi phí)
 * ở lượt 1, CHƯA tạo video. Phải gửi lượt 2 (cùng agentSessionId, turnNumber:2) DUYỆT thì agent mới gọi
 * generate_video → trả media_id (queued). Trả media_id để poll. t2v khi không refs; r2v khi có entityRefs;
 * interpolation khi có 2 mediaRefs.
 */
async function apiSubmitVideo(ctx, projectId, prompt, _opts = {}) {
    const url = `${HOST_API}/v1/flowCreationAgent:streamChat?alt=sse`;
    const sessionId = (0, node_crypto_1.randomUUID)();
    const clientSessionId = ";" + Date.now(); // giữ CHUNG giữa lượt 1 & lượt 2 (khớp UI thật)
    const post = (body) => flowFetch(ctx, {
        url, method: "POST", contentType: "application/json", body: JSON.stringify(body), action: "CHAT_GENERATION", sse: true,
    });
    // Lượt 1: CHỈ gửi text (định dạng ĐÃ XÁC NHẬN chạy). Agent tự dùng media gần nhất trong project.
    const body1 = buildStreamChatBody({ projectId, prompt, agentSessionId: sessionId, clientSessionId, turnNumber: 1 });
    dumpDebug("flow-video-request.json", JSON.stringify(body1, null, 2)); // để so với request manual chạy được
    dbg("apiSubmitVideo: gửi lượt 1, promptLen", (prompt || "").length, "project", projectId);
    if (!(prompt || "").trim())
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Prompt video RỖNG (scene không có prompt).");
    let r = await post(body1);
    dumpDebug("flow-video-response.json", r.text);
    let mediaId = extractMediaId(r.text);
    if (mediaId) {
        dbg("apiSubmitVideo: queued media_id (lượt 1)=", mediaId);
        return mediaId;
    }
    // Lượt 2: agent hỏi duyệt chi phí (ask_for_permission) → tự duyệt rồi lấy media_id.
    if (/ask_for_permission/i.test(r.text)) {
        dbg("apiSubmitVideo: agent hỏi duyệt chi phí → gửi DUYỆT (lượt 2)");
        r = await post(buildApprovalBody({ projectId, agentSessionId: sessionId, clientSessionId }));
        dumpDebug("flow-video-approve-response.json", r.text);
        mediaId = extractMediaId(r.text);
        if (mediaId) {
            dbg("apiSubmitVideo: queued media_id (lượt 2)=", mediaId);
            return mediaId;
        }
    }
    // Vẫn không có media_id → moi lý do thật (quota? prompt? duyệt sai định dạng?).
    const reason = extractAgentReason(r.text);
    const code = /quota|credits|RESOURCE_EXHAUSTED|PER_MODEL_DAILY/i.test(r.text) ? "FLOW_QUOTA" : "FLOW_BAD_RESPONSE";
    dbg("apiSubmitVideo KHÔNG có media_id; lý do:", reason, "| status", r.status);
    throw new session_js_1.FlowError(code, `Flow không tạo được video: ${reason}`);
}
// ───────────────────────────── Omni Flash (abra) — API cấp cao ─────────────────────────────
/** Rút mediaId video async từ response batchAsyncGenerateVideo* (operations[]/media[].name + regex fallback). */
function extractOmniMediaId(json, text) {
    const cand = (s) => {
        if (!s)
            return "";
        const m = s.match(/[0-9a-fA-F-]{36}/);
        return m ? m[0] : "";
    };
    const ops = json?.operations || json?.operation || [];
    if (Array.isArray(ops)) {
        for (const op of ops) {
            const id = cand(op?.name) || cand(op?.operation?.name) || cand(op?.media?.name) || cand(op?.mediaId);
            if (id)
                return id;
        }
    }
    const media = json?.media || [];
    if (Array.isArray(media)) {
        for (const m of media) {
            const id = cand(m?.name) || cand(m?.mediaId);
            if (id)
                return id;
        }
    }
    // fallback: bắt media_id/mediaId/operation name bất kỳ trong text thô.
    return extractMediaId(text) || cand((text.match(/"(?:name|operationName)"\s*:\s*"([^"]+)"/) || [])[1]);
}
/** Upload 1 ảnh (base64) lên Flow → trả mediaId (cho I2V/FL/R2V khi ref là file local). */
async function apiUploadImage(ctx, projectId, base64) {
    const body = JSON.stringify(buildUploadImageBody({ projectId, base64 }));
    // uploadImage thường KHÔNG cần reCAPTCHA (không phải endpoint sinh tính phí). Nếu chạy lỗi 403 → thêm
    // action: RECAPTCHA_ACTION_VIDEO ở đây.
    const r = await flowFetch(ctx, { url: OMNI_UPLOAD, method: "POST", contentType: "application/json", body });
    if (!r.ok)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Upload ảnh Flow lỗi (status ${r.status}): ${r.reason || r.text.slice(0, 160)}`);
    const j = r.json || {};
    const id = j.mediaId || j.name || j.media?.name || j.media?.mediaId
        || (r.text.match(/"mediaId"\s*:\s*"([^"]+)"/) || [])[1] || (r.text.match(/"name"\s*:\s*"([^"]+)"/) || [])[1] || "";
    if (!id)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Upload ảnh Flow không trả mediaId.");
    dbg("apiUploadImage: mediaId", id);
    return id;
}
/**
 * SUBMIT video Omni Flash (abra) — gọi async TRỰC TIẾP, KHÔNG agent/approve. Chọn endpoint theo opts:
 *   editMediaId → V2V | endImageMediaId → FL | refImageMediaIds → R2V | startImageMediaId → I2V | else → T2V.
 * Trả mediaId để backend POLL (apiPollVideo dùng chung). Render ASYNC.
 */
async function apiSubmitVideoOmni(ctx, projectId, prompt, opts = {}) {
    if (!(prompt || "").trim())
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", "Prompt video RỖNG (scene không có prompt).");
    let url = OMNI_T2V;
    if (opts.editMediaId)
        url = OMNI_EDIT;
    else if (opts.endImageMediaId)
        url = OMNI_FL;
    else if (opts.refImageMediaIds && opts.refImageMediaIds.length)
        url = OMNI_R2V;
    else if (opts.startImageMediaId)
        url = OMNI_I2V;
    const body = JSON.stringify(buildOmniVideoBody({ projectId, prompt, ...opts }));
    dumpDebug("flow-omni-request.json", body);
    dbg("apiSubmitVideoOmni:", { url: url.split("/v1/")[1], model: opts.videoModelKey || pickAbraModel(opts.durSec ?? 8), promptLen: prompt.length });
    const r = await flowFetch(ctx, { url, method: "POST", contentType: "application/json", body, action: RECAPTCHA_ACTION_VIDEO });
    dumpDebug("flow-omni-response.json", r.text);
    if (!r.ok) {
        const reason = r.reason || r.text.slice(0, 200);
        const code = /quota|credits|RESOURCE_EXHAUSTED|PER_MODEL_DAILY/i.test(r.text) ? "FLOW_QUOTA" : "FLOW_BAD_RESPONSE";
        throw new session_js_1.FlowError(code, `Omni Flash tạo video lỗi (status ${r.status}): ${reason}`);
    }
    const mediaId = extractOmniMediaId(r.json, r.text);
    if (!mediaId)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Omni Flash không trả mediaId (status ${r.status}): ${r.text.slice(0, 200)}`);
    dbg("apiSubmitVideoOmni: queued media_id=", mediaId);
    return mediaId;
}
/** POLL video theo media_id. */
async function apiPollVideo(ctx, projectId, mediaId) {
    const url = `${HOST_API}/v1/video:batchCheckAsyncVideoGenerationStatus`;
    const body = JSON.stringify(buildVideoStatusBody({ projectId, mediaId }));
    const r = await flowFetch(ctx, { url, method: "POST", contentType: "application/json", body });
    const gen = (r.text.match(/"mediaGenerationStatus"\s*:\s*"([A-Z_]+)"/) || [])[1] || "";
    if (/FAIL|ERROR|CANCEL/i.test(gen))
        return "failed";
    if (/SUCCESS/i.test(gen))
        return "successful";
    return "active";
}
/** URL tải video (tRPC redirect 307 → CDN). loadResource (CDP) tự follow + gửi cookie phiên. */
function apiVideoUrl(mediaId) {
    return `${HOST_TRPC}/media.getMediaUrlRedirect?name=${encodeURIComponent(mediaId)}`;
}
/** Tạo Flow project MỚI → trả projectId. (tRPC, cookie phiên + Bearer; KHÔNG reCAPTCHA.) */
async function apiCreateProject(ctx, title) {
    const url = `${HOST_TRPC}/project.createProject`;
    const body = JSON.stringify(buildCreateProjectBody({ title }));
    const r = await flowFetch(ctx, { url, method: "POST", contentType: "application/json", body });
    const pid = r.json?.result?.data?.json?.result?.projectId
        || (r.text.match(/"projectId"\s*:\s*"([0-9a-fA-F-]{36})"/) || [])[1] || "";
    if (!pid)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Tạo Flow project lỗi (status ${r.status}): ${r.text.slice(0, 200)}`);
    dbg("apiCreateProject:", pid, "title", title);
    return pid;
}
/** §2.1 tạo entity rỗng → trả entityId. */
async function apiCreateEntity(ctx, projectId) {
    const url = `${HOST_TRPC}/flow.createEntity`;
    const body = JSON.stringify(buildCreateEntityBody({ projectId }));
    const r = await flowFetch(ctx, { url, method: "POST", contentType: "application/json", body });
    const entityId = r.json?.result?.data?.json?.entityId
        || (r.text.match(/"entityId"\s*:\s*"([0-9a-fA-F-]{36})"/) || [])[1] || "";
    if (!entityId)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Tạo entity lỗi (status ${r.status}): ${r.text.slice(0, 200)}`);
    return entityId;
}
/** §2.3 đặt tên + gắn ảnh (workflowId) cho entity. */
async function apiUpdateEntity(ctx, projectId, entityId, displayName, workflowId) {
    const url = `${HOST_API}/v1/flow/entities`;
    const body = JSON.stringify(buildUpdateEntityBody({ projectId, entityId, displayName, workflowId }));
    const r = await flowFetch(ctx, { url, method: "PATCH", contentType: "application/json", body });
    if (!r.ok)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Cập nhật entity lỗi (status ${r.status}): ${r.text.slice(0, 200)}`);
}
/** Số dư credits còn lại (để check trước mẻ lớn / self-test). */
async function apiCredits(ctx) {
    const url = `${HOST_API}/v1/credits?key=${CREDITS_KEY}`;
    const r = await flowFetch(ctx, { url, method: "GET" });
    const credits = Number(r.json?.credits ?? r.json?.subscriptionCredits ?? NaN);
    return { credits: isNaN(credits) ? -1 : credits, tier: r.json?.userPaygateTier, raw: r.json };
}
/** Tải asset (ảnh fifeUrl / video redirect) qua CDP (không CORS, kèm cookie). */
async function apiDownload(ctx, url) {
    const r = await ctx.loadResource(url);
    if (!r || !r.base64)
        throw new session_js_1.FlowError("FLOW_BAD_RESPONSE", `Không tải được asset Flow: ${url.slice(0, 80)}`);
    return r;
}
function assetsFile() { return (0, node_path_1.join)(electron_1.app.getPath("userData"), "flow-assets.json"); }
function readAssets() {
    try {
        return JSON.parse((0, node_fs_1.readFileSync)(assetsFile(), "utf-8")) || {};
    }
    catch {
        return {};
    }
}
function writeAssets(a) {
    try {
        (0, node_fs_1.writeFileSync)(assetsFile(), JSON.stringify(a), "utf-8");
    }
    catch { /* ignore */ }
}
function projAssets(a, projectId) {
    if (!a[projectId])
        a[projectId] = { images: [], entities: [] };
    return a[projectId];
}
function normName(s) { return (s || "").trim().toLowerCase().replace(/\s+/g, " "); }
function sha256B64(b64) { return (0, node_crypto_1.createHash)("sha256").update(Buffer.from(b64, "base64")).digest("hex"); }
function recordImage(projectId, img) {
    const a = readAssets();
    const p = projAssets(a, projectId);
    // dedup theo mediaId
    if (!p.images.some((x) => x.mediaId === img.mediaId))
        p.images.push(img);
    else
        p.images = p.images.map((x) => (x.mediaId === img.mediaId ? { ...x, ...img } : x));
    writeAssets(a);
}
function findImageBySha(projectId, sha) {
    return readAssets()[projectId]?.images.find((x) => x.sha256 === sha) || null;
}
function recordEntity(projectId, ent) {
    const a = readAssets();
    const p = projAssets(a, projectId);
    if (!p.entities.some((x) => x.entityId === ent.entityId))
        p.entities.push(ent);
    else
        p.entities = p.entities.map((x) => (x.entityId === ent.entityId ? { ...x, ...ent } : x));
    writeAssets(a);
}
function findEntityByName(projectId, name) {
    const nn = normName(name);
    return readAssets()[projectId]?.entities.find((x) => x.normName === nn) || null;
}
