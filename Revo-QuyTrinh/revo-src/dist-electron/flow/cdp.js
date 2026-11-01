"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CdpClient = void 0;
/**
 * Client Chrome DevTools Protocol (CDP) tối giản để LÁI Chrome/Edge THẬT từ Electron.
 *
 * Vì sao cần: Google chặn đăng nhập trong webview Electron, nên ta chạy Flow trong Chrome thật (mỗi
 * tài khoản 1 profile riêng) và điều khiển nó qua CDP. Electron 33 (Node 20) KHÔNG có WebSocket toàn
 * cục ở main process → ta mở WS bằng 1 BrowserWindow ẩn (Chromium có sẵn WebSocket) và chuyển tiếp
 * lệnh/CDP-event qua đó. Mỗi CdpClient giữ 1 cửa sổ ẩn + 1 WS tới đúng 1 page target của Chrome.
 */
const electron_1 = require("electron");
// Bộ điều khiển CHẠY TRONG cửa sổ ẩn: mở WS, map id↔promise, đệm event để main poll (drain).
const CONTROLLER = `(function(wsUrl){return new Promise((resolve)=>{try{
  let ws; try{ ws=new WebSocket(wsUrl); }catch(e){ return resolve(false); }
  let nextId=1; const pending={}; const events=[];
  ws.onopen=()=>{ window.__cdp={
    send:(method,params)=>new Promise((res,rej)=>{ const id=nextId++; pending[id]={res,rej};
      try{ ws.send(JSON.stringify({id:id,method:method,params:params||{}})); }catch(e){ rej(e); return; }
      setTimeout(()=>{ if(pending[id]){ rej(new Error('cdp-timeout:'+method)); delete pending[id]; } },120000); }),
    drain:()=>events.splice(0,events.length),
    closed:()=> ws.readyState>1,
  }; resolve(true); };
  ws.onmessage=(ev)=>{ try{ const m=JSON.parse(ev.data);
    if(m.id&&pending[m.id]){ if(m.error) pending[m.id].rej(new Error(m.error.message||('cdp-error '+m.id))); else pending[m.id].res(m.result); delete pending[m.id]; }
    else if(m.method){ events.push({method:m.method,params:m.params,ts:Date.now()}); if(events.length>4000) events.splice(0,events.length-4000); }
  }catch(e){} };
  ws.onerror=()=>resolve(false);
  ws.onclose=()=>{ try{ if(window.__cdp) window.__cdp._dead=true; }catch(e){} };
  setTimeout(()=>resolve(false),10000);
}catch(e){ resolve(false); }})})`;
class CdpClient {
    constructor() {
        this.win = null;
    }
    async connect(wsUrl) {
        this.close();
        this.win = new electron_1.BrowserWindow({
            show: false, width: 320, height: 200,
            webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
        });
        try {
            await this.win.loadURL("about:blank");
            const ok = await this.win.webContents.executeJavaScript(`(${CONTROLLER})(${JSON.stringify(wsUrl)})`, true);
            if (!ok) {
                this.close();
                return false;
            }
            return true;
        }
        catch {
            this.close();
            return false;
        }
    }
    get alive() { return !!this.win && !this.win.isDestroyed(); }
    /** Gửi 1 lệnh CDP thô, trả result. */
    async send(method, params = {}) {
        if (!this.win || this.win.isDestroyed())
            throw new Error("cdp-closed");
        return this.win.webContents.executeJavaScript(`window.__cdp ? window.__cdp.send(${JSON.stringify(method)}, ${JSON.stringify(params)}) : Promise.reject(new Error('no-cdp'))`, true);
    }
    /** Chạy JS trong TRANG Chrome (Runtime.evaluate, đợi promise, trả giá trị). */
    async evaluate(expression) {
        const r = await this.send("Runtime.evaluate", {
            expression, awaitPromise: true, returnByValue: true, userGesture: true,
        });
        if (r && r.exceptionDetails) {
            throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "eval-error");
        }
        return (r && r.result ? r.result.value : undefined);
    }
    /** Lấy & xoá các CDP event đã đệm (vd Network.responseReceived cho video). */
    async drain() {
        if (!this.win || this.win.isDestroyed())
            return [];
        try {
            return (await this.win.webContents.executeJavaScript(`window.__cdp ? window.__cdp.drain() : []`, true)) || [];
        }
        catch {
            return [];
        }
    }
    close() {
        if (this.win && !this.win.isDestroyed()) {
            try {
                this.win.destroy();
            }
            catch { /* ignore */ }
        }
        this.win = null;
    }
}
exports.CdpClient = CdpClient;
