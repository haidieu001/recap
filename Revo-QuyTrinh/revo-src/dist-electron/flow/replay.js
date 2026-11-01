"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MEDIA_URL_RE = exports.JS_READ_RC = exports.JS_RECAPTCHA_HOOK = exports.JS_READ_AGENT = exports.JS_READ_AUTH = exports.JS_AUTH_HOOK = void 0;
exports.mapAspect = mapAspect;
exports.mapVideoAspect = mapVideoAspect;
exports.isImageGenRecipe = isImageGenRecipe;
exports.buildImageBody = buildImageBody;
exports.isVideoGenRecipe = isVideoGenRecipe;
exports.buildVideoBody = buildVideoBody;
exports.jsInPagePost = jsInPagePost;
exports.jsInPageVideoPost = jsInPageVideoPost;
exports.jsInPageVideoStatus = jsInPageVideoStatus;
exports.syncRecaptchaCfg = syncRecaptchaCfg;
exports.replayImage = replayImage;
const node_crypto_1 = require("node:crypto");
const recipes_js_1 = require("./recipes.js");
function mapAspect(aspect) {
    const a = (aspect || "16:9").trim();
    if (a === "9:16")
        return "IMAGE_ASPECT_RATIO_PORTRAIT";
    if (a === "1:1")
        return "IMAGE_ASPECT_RATIO_SQUARE";
    if (a === "4:5" || a === "4:3")
        return "IMAGE_ASPECT_RATIO_PORTRAIT";
    return "IMAGE_ASPECT_RATIO_LANDSCAPE";
}
/** Map tỉ lệ cho VIDEO (Veo). Flow dùng enum VIDEO_ASPECT_RATIO_*; giữ best-effort, build sẽ thay cả
 *  imageAspectRatio (nếu body video còn dùng) lẫn videoAspectRatio. */
function mapVideoAspect(aspect) {
    const a = (aspect || "16:9").trim();
    if (a === "9:16")
        return "VIDEO_ASPECT_RATIO_PORTRAIT";
    if (a === "1:1")
        return "VIDEO_ASPECT_RATIO_SQUARE";
    return "VIDEO_ASPECT_RATIO_LANDSCAPE";
}
/** Hook fetch/XHR của trang để lưu Authorization + projectId tươi vào window.__revoAuth/__revoProject. */
exports.JS_AUTH_HOOK = `(function(){try{
  if(window.__revoHooked) return true; window.__revoHooked=true;
  const grab=(url,headers)=>{try{
    let auth=''; if(headers){ if(headers instanceof Headers) auth=headers.get('authorization'); else auth=headers.Authorization||headers.authorization; }
    if(auth) window.__revoAuth=auth;
    const m=(url||'').match(/\\/projects\\/([0-9a-fA-F-]{36})/); if(m) window.__revoProject=m[1];
  }catch(e){}};
  const grabAgent=(u,init)=>{try{ if(/flowCreationAgent:streamChat/.test(u||'') && init && init.body){ const b=JSON.parse(typeof init.body==='string'?init.body:''); if(b&&b.agentSessionId){ const t=(b.agentClientContext&&b.agentClientContext.turnNumber)||0; const prev=window.__revoAgent; if(!prev||t>=(prev.turn||0)) window.__revoAgent={sessionId:b.agentSessionId,turn:t}; } } }catch(e){}};
  const of=window.fetch; window.fetch=function(i,init){ try{ const u=(typeof i==='string')?i:(i&&i.url); grab(u,(init&&init.headers)); grabAgent(u,init); }catch(e){} return of.apply(this,arguments); };
  const ox=XMLHttpRequest.prototype.setRequestHeader; XMLHttpRequest.prototype.setRequestHeader=function(k,v){ try{ if(/authorization/i.test(k)&&v) window.__revoAuth=v; }catch(e){} return ox.apply(this,arguments); };
  const oo=XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open=function(m,u){ try{ const mm=(u||'').match(/\\/projects\\/([0-9a-fA-F-]{36})/); if(mm) window.__revoProject=mm[1]; }catch(e){} return oo.apply(this,arguments); };
  return true;
}catch(e){return false;}})()`;
exports.JS_READ_AUTH = `(()=>({auth:window.__revoAuth||'',project:window.__revoProject||''}))()`;
// agentSessionId + turnNumber THẬT mà UI Flow dùng cho chat (bắt từ streamChat của trang) — để replay
// video gửi đúng phiên (agent từ chối phiên bịa). null nếu trang chưa từng gọi streamChat.
exports.JS_READ_AGENT = `(()=>window.__revoAgent||null)()`;
/** Hook grecaptcha.enterprise.execute để bắt ĐÚNG siteKey+action mà Flow dùng (chống 403 action sai). */
exports.JS_RECAPTCHA_HOOK = `(function(){try{
  if(window.__revoRcHooked) return true;
  const tryPatch=()=>{try{
    const g=window.grecaptcha; if(!g) return false;
    const ent=g.enterprise||g; if(!ent||!ent.execute) return false;
    if(ent.__revoPatched){window.__revoRcHooked=true;return true;}
    const oe=ent.execute.bind(ent);
    ent.execute=function(siteKey,opts){ try{ if(siteKey) window.__revoRc={siteKey:siteKey,action:(opts&&opts.action)||''}; }catch(e){} return oe(siteKey,opts); };
    ent.__revoPatched=true; window.__revoRcHooked=true; return true;
  }catch(e){return false;}};
  if(!tryPatch()){ const iv=setInterval(()=>{ if(tryPatch()) clearInterval(iv); },800); setTimeout(()=>clearInterval(iv),120000); }
  return true;
}catch(e){return false;}})()`;
exports.JS_READ_RC = `(()=>window.__revoRc||null)()`;
/** Recipe có phải endpoint tạo ảnh thật (batchGenerateImages) không. */
function isImageGenRecipe(r) {
    return !!r && /batchGenerateImages|flowMedia/i.test(r.url || "");
}
/** Dựng body batchGenerateImages từ recipe đã học: thay prompt/aspect/seed/projectId, giữ placeholder reCAPTCHA. */
function buildImageBody(recipe, opts) {
    let obj;
    try {
        obj = JSON.parse(recipe.bodyTemplate || "{}");
    }
    catch {
        return "";
    }
    const seed = Math.floor(Math.random() * 1000000);
    const sessionId = ";" + Date.now();
    const ar = mapAspect(opts.aspect);
    const walk = (o) => {
        if (!o || typeof o !== "object")
            return;
        if (typeof o.imageAspectRatio === "string")
            o.imageAspectRatio = ar;
        if (typeof o.seed === "number")
            o.seed = seed;
        if (o.clientContext && typeof o.clientContext === "object") {
            if (opts.projectId)
                o.clientContext.projectId = opts.projectId;
            o.clientContext.sessionId = sessionId;
        }
        if (o.mediaGenerationContext && typeof o.mediaGenerationContext === "object") {
            o.mediaGenerationContext.batchId = (0, node_crypto_1.randomUUID)();
            // Ảnh CẢNH thường không gắn entity nhân vật → bỏ để tránh lỗi "entity không tồn tại".
            delete o.mediaGenerationContext.entityContext;
        }
        // structuredPrompt.parts[].text === promptToken → đặt prompt thật
        if (o.structuredPrompt && Array.isArray(o.structuredPrompt.parts)) {
            for (const p of o.structuredPrompt.parts)
                if (p && typeof p.text === "string")
                    p.text = opts.prompt;
        }
        for (const k of Object.keys(o))
            walk(o[k]);
    };
    walk(obj);
    return JSON.stringify(obj);
}
/** Recipe có phải endpoint tạo VIDEO (Veo qua agent chat) không. */
function isVideoGenRecipe(r) {
    return !!r && r.kind === "video" && /streamChat|flowCreationAgent|batchGenerateVideos|generateVideo|flowMedia/i.test(r.url || "");
}
/**
 * Dựng body tạo VIDEO từ recipe streamChat đã học. CẤU TRÚC THẬT (đã capture payload web CHẠY ĐƯỢC):
 *   { agentSessionId, agentClientContext:{projectId:"projects/<id>", clientSessionId:";<ts>",
 *       recaptchaContext:{token}, turnNumber}, userMessage:{ userPrompt:{ parts:[
 *         {reference:{entity:{handle,entityId}}}...,  // MỖI NHÂN VẬT 1 part entity, TRƯỚC text
 *         {text:"<prompt>"} ]},
 *       entityReferences:[{entityId,handle}...] } }
 * Agent → tool generate_video_with_references (reference_entity_ids) = Veo reference-to-video (veo_*_r2v).
 * Ta luôn mở phiên chat MỚI (agentSessionId mới, turnNumber=1) → request độc lập, không phụ thuộc lịch sử.
 */
function buildVideoBody(recipe, opts) {
    let obj;
    try {
        obj = JSON.parse(recipe.bodyTemplate || "{}");
    }
    catch {
        return "";
    }
    const refs = opts.refs || [];
    const entityRefs = opts.entityRefs || [];
    // ── streamChat (agent chat). Nhân vật trỏ bằng ENTITY (entityId+handle THẬT của project — sniff từ
    //    danh sách entity của project). Đây là cơ chế web CHẠY ĐƯỢC (reference-to-video). Có thể kèm
    //    mediaReference (ảnh đã sinh cùng project) nếu muốn. KHÔNG đính entityId/handle BỊA (project khác)
    //    = nguyên nhân errorEvent. Phiên MỚI (agentSessionId random, turnNumber=1) là HỢP LỆ. ──
    if (obj.agentClientContext || obj.userMessage) {
        obj.agentSessionId = (0, node_crypto_1.randomUUID)();
        const acc = (obj.agentClientContext = obj.agentClientContext || {});
        if (opts.projectId)
            acc.projectId = `projects/${opts.projectId}`;
        acc.clientSessionId = ";" + Date.now();
        acc.recaptchaContext = { token: (0, recipes_js_1.recaptchaToken)(), applicationType: "RECAPTCHA_APPLICATION_TYPE_WEB" };
        acc.turnNumber = 1;
        const parts = [];
        const mediaReferences = [];
        const entityReferences = [];
        // 1) ENTITY nhân vật (cơ chế chính) — mỗi nhân vật 1 part entity TRƯỚC text.
        const seenEnt = new Set();
        for (const er of entityRefs) {
            if (!er.entityId || seenEnt.has(er.entityId))
                continue;
            seenEnt.add(er.entityId);
            parts.push({ reference: { entity: { handle: er.handle || "", entityId: er.entityId } } });
            entityReferences.push({ entityId: er.entityId, handle: er.handle || "" });
        }
        // 2) (tuỳ chọn) ảnh ref có mediaId thật cùng project.
        for (const r of refs) {
            if (!r.mediaId)
                continue;
            const handleVal = r.handle || r.name || "reference.png";
            parts.push({ reference: { media: { handle: handleVal, mediaId: r.mediaId } } });
            mediaReferences.push({ mediaId: r.mediaId, handle: handleVal });
        }
        parts.push({ text: opts.prompt });
        obj.userMessage = { userPrompt: { parts } };
        if (mediaReferences.length)
            obj.userMessage.mediaReferences = mediaReferences;
        if (entityReferences.length)
            obj.userMessage.entityReferences = entityReferences;
        return JSON.stringify(obj);
    }
    // ── fallback: recipe lạ (vd batchGenerateVideos) → thay prompt theo token + làm tươi context ──
    const filled = recipe.bodyTemplate
        ? recipe.bodyTemplate.split(recipe.promptToken).join(JSON.stringify(opts.prompt).slice(1, -1))
        : "";
    try {
        obj = JSON.parse(filled || "{}");
    }
    catch {
        return "";
    }
    const seed = Math.floor(Math.random() * 1000000);
    const sessionId = ";" + Date.now();
    const walk = (o) => {
        if (!o || typeof o !== "object")
            return;
        if (typeof o.videoAspectRatio === "string")
            o.videoAspectRatio = mapVideoAspect(opts.aspect);
        if (typeof o.imageAspectRatio === "string")
            o.imageAspectRatio = mapAspect(opts.aspect);
        if (typeof o.seed === "number")
            o.seed = seed;
        if (opts.durationSec && typeof o.durationSeconds === "number")
            o.durationSeconds = opts.durationSec;
        if (o.clientContext && typeof o.clientContext === "object") {
            if (opts.projectId)
                o.clientContext.projectId = opts.projectId;
            o.clientContext.sessionId = sessionId;
        }
        if (o.recaptchaContext && typeof o.recaptchaContext === "object")
            o.recaptchaContext.token = (0, recipes_js_1.recaptchaToken)();
        for (const k of Object.keys(o))
            walk(o[k]);
    };
    walk(obj);
    return JSON.stringify(obj);
}
/** JS chạy trong trang: lấy reCAPTCHA token tươi (ĐÚNG siteKey+action), thay placeholder, POST, trả response. */
function jsInPagePost(url, bodyStr, placeholder, siteKey, action, authToken) {
    const U = JSON.stringify(url), B = JSON.stringify(bodyStr), PH = JSON.stringify(placeholder);
    const SK = JSON.stringify(siteKey), AC = JSON.stringify(action), AT = JSON.stringify(authToken);
    return `(async()=>{try{
  const url=${U}, ph=${PH}, siteKey=${SK}, action=${AC}; let body=${B};
  const auth=${AT}||window.__revoAuth||'';
  if(!auth) return {ok:false,reason:'no-auth (chưa bắt được token — thử lại sau khi trang gọi API)'};
  if(!siteKey) return {ok:false,reason:'no-recaptcha-cfg'};
  let token='';
  try{
    await new Promise(r=>{try{window.grecaptcha.enterprise.ready(r);}catch(e){r();}});
    token=await window.grecaptcha.enterprise.execute(siteKey,{action:action||'generate'});
  }catch(e){ return {ok:false,reason:'recaptcha-execute-failed: '+String(e&&e.message||e)}; }
  if(!token) return {ok:false,reason:'recaptcha-empty-token'};
  body=body.split(ph).join(token);
  const resp=await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8','Authorization':auth},body,credentials:'include'});
  const text=await resp.text();
  // URL ảnh: media[].image.generatedImage.fifeUrl (đồng bộ, có ngay trong response).
  // mediaId/handle: để dùng làm ảnh THAM CHIẾU cho video (streamChat trỏ ảnh bằng mediaId, không bytes).
  let mediaUrl='',mediaId='',handle='';
  try{ const j=JSON.parse(text); for(const it of ((j&&j.media)||[])){ const g=it&&it.image&&it.image.generatedImage; if(g&&g.fifeUrl){ mediaUrl=g.fifeUrl; mediaId=it.mediaId||(it.media&&it.media.mediaId)||(g.mediaId)||''; handle=it.handle||(it.media&&it.media.handle)||(g.handle)||''; break; } } }catch(e){}
  if(!mediaUrl){ const m=text.match(/"fifeUrl"\\s*:\\s*"([^"]+)"/); if(m) mediaUrl=m[1]; }
  if(!mediaId){ const mi=text.match(/"mediaId"\\s*:\\s*"([^"]+)"/); if(mi) mediaId=mi[1]; }
  if(!handle){ const hh=text.match(/"handle"\\s*:\\s*"([^"]+)"/); if(hh) handle=hh[1]; }
  return {ok:resp.ok,status:resp.status,action:action,mediaUrl:mediaUrl,mediaId:mediaId,handle:handle,respHead:(text||'').slice(0,4000),text:mediaUrl?'':(text||'').slice(0,1200)};
}catch(e){return {ok:false,reason:String(e&&e.message||e)};}})()`;
}
/**
 * JS trong trang: POST endpoint VIDEO (flowCreationAgent:streamChat) với reCAPTCHA + Authorization tươi.
 * streamChat trả về STREAM (đọc dần) và Veo render BẤT ĐỒNG BỘ ("scheduled in queue") → ta đọc hết
 * stream, cố rút URL clip nếu có ngay; nếu không, báo `queued` để backend chuyển sang poll (sniff
 * network bắt .mp4 xuất hiện sau). Cũng phát hiện 429/quota để backend xoay tài khoản.
 */
function jsInPageVideoPost(url, bodyStr, placeholder, siteKey, action, authToken) {
    const U = JSON.stringify(url), B = JSON.stringify(bodyStr), PH = JSON.stringify(placeholder);
    const SK = JSON.stringify(siteKey), AC = JSON.stringify(action), AT = JSON.stringify(authToken);
    return `(async()=>{try{
  const url=${U}, ph=${PH}, siteKey=${SK}, action=${AC}; let body=${B};
  const auth=${AT}||window.__revoAuth||'';
  if(!auth) return {ok:false,reason:'no-auth (chưa bắt được token — mở 1 project Flow rồi thử lại)'};
  if(!siteKey) return {ok:false,reason:'no-recaptcha-cfg'};
  let token='';
  try{
    await new Promise(r=>{try{window.grecaptcha.enterprise.ready(r);}catch(e){r();}});
    token=await window.grecaptcha.enterprise.execute(siteKey,{action:action||'CHAT_GENERATION'});
  }catch(e){ return {ok:false,reason:'recaptcha-execute-failed: '+String(e&&e.message||e)}; }
  if(!token) return {ok:false,reason:'recaptcha-empty-token'};
  body=body.split(ph).join(token);
  const resp=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Accept':'text/event-stream, text/event-stream','Authorization':auth},body,credentials:'include'});
  const text=await resp.text();
  // rút URL clip nếu stream đã chứa (.mp4/.webm hoặc fifeUrl video). Thường CHƯA có (async).
  let mediaUrl='';
  const mm=text.match(/https?:[^"'\\\\\\s]*?(\\.mp4|\\.webm)[^"'\\\\\\s]*/i); if(mm) mediaUrl=mm[0].replace(/\\\\u003d/g,'=').replace(/\\\\u0026/g,'&');
  // toolResult của agent (generate_video…): "media_id"/"workflow_id" (snake) = id video ASYNC để poll
  // batchCheckAsyncVideoGenerationStatus. Đây là nguồn TIN CẬY (so với regex mediaId chung).
  let videoMediaId='';
  const am=text.match(/"media_id"\\s*:\\s*"([0-9a-fA-F-]{36})"/i); if(am) videoMediaId=am[1];
  if(!videoMediaId){ const vm=text.match(/"video"\\s*:\\s*\\{[^}]*?"mediaId"\\s*:\\s*"([^"]+)"/i)||text.match(/"mediaId"\\s*:\\s*"([^"]+)"/i); if(vm) videoMediaId=vm[1]; }
  let workflowId=''; const wf=text.match(/"workflow_id"\\s*:\\s*"([0-9a-fA-F-]{36})"/i); if(wf) workflowId=wf[1];
  // operation/workflow để poll sau (async).
  let opName=''; const op=text.match(/"(?:operationName|workflowId|name)"\\s*:\\s*"([^"]+)"/i); if(op) opName=op[1];
  // agent từ chối → errorEvent (KHÔNG tạo video). Báo rõ để backend không chờ vô ích.
  const hasError=/"errorEvent"/.test(text) && !/"toolResult"/.test(text);
  const queued=/"status"\\s*:\\s*"queued"|scheduled|in queue|in_queue|QUEUED|PENDING|PROCESSING|RUNNING|operation|workflowId|mediaGenerationId|generating|inProgress/i.test(text);
  return {ok:resp.ok,status:resp.status,action:action,mediaUrl:mediaUrl,videoMediaId:videoMediaId,workflowId:workflowId,opName:opName,queued:queued,hasError:hasError,text:(text||'').slice(0,16000)};
}catch(e){return {ok:false,reason:String(e&&e.message||e)};}})()`;
}
/**
 * JS trong trang: POST `video:batchCheckAsyncVideoGenerationStatus` (authed, KHÔNG cần reCAPTCHA) hỏi
 * trạng thái video async theo media_id. Body: {media:[{name:<media_id>, projectId:<id>}]}.
 * Trả {genStatus: MEDIA_GENERATION_STATUS_*, url: link video nếu đã xong, text}.
 */
function jsInPageVideoStatus(url, bodyStr, authToken) {
    const U = JSON.stringify(url), B = JSON.stringify(bodyStr), AT = JSON.stringify(authToken);
    return `(async()=>{try{
  const auth=${AT}||window.__revoAuth||'';
  if(!auth) return {ok:false,reason:'no-auth'};
  const resp=await fetch(${U},{method:'POST',headers:{'Content-Type':'application/json','Authorization':auth},body:${B},credentials:'include'});
  const text=await resp.text();
  let genStatus=''; const sm=text.match(/"mediaGenerationStatus"\\s*:\\s*"([A-Z_]+)"/); if(sm) genStatus=sm[1];
  // URL video khi đã xong: ưu tiên fifeUrl (giống ảnh: flow-content.google/video/<id>), else .mp4/.webm.
  let url='';
  const fm=text.match(/"fifeUrl"\\s*:\\s*"([^"]+)"/); if(fm) url=fm[1];
  if(!url){ const gm=text.match(/https?:\\/\\/[^"'\\\\\\s]*flow-content\\.google\\/video\\/[^"'\\\\\\s]+/i); if(gm) url=gm[0]; }
  if(!url){ const vm=text.match(/https?:[^"'\\\\\\s]*?(\\.mp4|\\.webm)[^"'\\\\\\s]*/i); if(vm) url=vm[0]; }
  url=url.replace(/\\\\u003d/gi,'=').replace(/\\\\u0026/gi,'&');
  return {ok:resp.ok,status:resp.status,genStatus:genStatus,url:url,text:(text||'').slice(0,8000)};
}catch(e){return {ok:false,reason:String(e&&e.message||e)};}})()`;
}
exports.MEDIA_URL_RE = /https?:\/\/[^"'\\\s]*?(googleusercontent|lh3\.google|\.png|\.jpe?g|\.webp|\.mp4|\.webm)[^"'\\\s]*/i;
/** Gọi tạo ảnh trong trang Flow. Trả mediaUrl nếu response chứa URL ảnh; else trả raw để chẩn đoán. */
/** Cài hook + cập nhật/đọc cấu hình reCAPTCHA (siteKey+action) từ trang. */
async function syncRecaptchaCfg(win) {
    const wc = win.webContents;
    await wc.executeJavaScript(exports.JS_RECAPTCHA_HOOK, true).catch(() => undefined);
    const rc = await wc.executeJavaScript(exports.JS_READ_RC, true).catch(() => null);
    if (rc && rc.siteKey) {
        const cfg = { siteKey: rc.siteKey, action: rc.action || "" };
        (0, recipes_js_1.saveRecaptchaCfg)(cfg); // học được từ trang → lưu để tái dùng
        return cfg;
    }
    return (0, recipes_js_1.getRecaptchaCfg)(); // chưa bắt được → dùng cái đã lưu (nếu có)
}
async function replayImage(win, recipe, opts, auth, projectId) {
    const wc = win.webContents;
    await wc.executeJavaScript(exports.JS_AUTH_HOOK, true).catch(() => false); // backup nguồn auth in-page
    const cfg = await syncRecaptchaCfg(win); // chỉ cần siteKey (ổn định); action lấy theo recipe
    if (!cfg || !cfg.siteKey) {
        return { ok: false, reason: "no-recaptcha-cfg (hãy tạo THỦ CÔNG 1 ảnh trong Characters tab của Flow để app học reCAPTCHA, rồi thử lại)" };
    }
    // action ĐÚNG cho tạo ảnh = IMAGE_GENERATION (không lấy action chat đã lưu chung).
    const action = recipe.recaptchaAction || "IMAGE_GENERATION";
    // projectId: ưu tiên project hiện hành (bắt từ request); else giữ project trong recipe (vẫn hợp lệ).
    let url = recipe.url;
    if (projectId)
        url = url.replace(/\/projects\/[0-9a-fA-F-]{36}\//, `/projects/${projectId}/`);
    const body = buildImageBody(recipe, { prompt: opts.prompt, aspect: opts.aspect, projectId });
    if (!body)
        return { ok: false, reason: "recipe body không hợp lệ" };
    const res = await wc.executeJavaScript(jsInPagePost(url, body, (0, recipes_js_1.recaptchaToken)(), cfg.siteKey, action, auth || ""), true)
        .catch((e) => ({ ok: false, reason: String(e) }));
    if (!res || !res.ok)
        return { ok: false, status: res?.status, reason: res?.reason || `HTTP ${res?.status}`, raw: res?.text };
    const mediaUrl = res.mediaUrl || (res.text || "").match(exports.MEDIA_URL_RE)?.[0];
    return { ok: true, status: res.status, mediaUrl, raw: res.text };
}
