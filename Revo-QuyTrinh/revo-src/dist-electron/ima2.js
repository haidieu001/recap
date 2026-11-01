"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startIma2 = startIma2;
exports.openIma2Auth = openIma2Auth;
exports.stopIma2 = stopIma2;
const node_child_process_1 = require("node:child_process");
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_http_1 = __importDefault(require("node:http"));
const electron_1 = require("electron");
const ports_js_1 = require("./ports.js");
let processRef = null;
function probe(url) {
    return new Promise((resolve) => {
        const req = node_http_1.default.get(`${url}/api/health`, { timeout: 1500 }, (res) => {
            res.resume();
            resolve((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300);
        });
        req.on("error", () => resolve(false));
        req.on("timeout", () => { req.destroy(); resolve(false); });
    });
}
function command() {
    const configured = process.env.REVO_IMA2_CMD;
    if (configured)
        return { cmd: configured, args: ["serve"] };
    const resourceRoot = electron_1.app.isPackaged ? process.resourcesPath : node_path_1.default.resolve(electron_1.app.getAppPath(), "../ima2");
    for (const name of ["ima2.exe", "ima2.cmd", "ima2"]) {
        const candidate = node_path_1.default.join(resourceRoot, name);
        if (node_fs_1.default.existsSync(candidate))
            return { cmd: candidate, args: ["serve"] };
    }
    // Official npm package fallback. This keeps first-run setup automatic on
    // machines with Node/npm, while still allowing a bundled executable later.
    return { cmd: process.platform === "win32" ? "npx.cmd" : "npx", args: ["--yes", "ima2-gen", "serve"] };
}
async function waitReady(url, timeoutMs = 60000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
        if (await probe(url))
            return true;
        if (!processRef)
            return false;
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return false;
}
async function startIma2() {
    const requested = Number(process.env.REVO_IMA2_PORT || 3333);
    const existing = `http://127.0.0.1:${requested}`;
    if (await probe(existing)) {
        console.log(`[Ima2] Reusing existing gateway at ${existing}`);
        return existing;
    }
    const port = await (0, ports_js_1.findFreePort)(requested);
    const url = `http://127.0.0.1:${port}`;
    const spec = command();
    const dataDir = electron_1.app.getPath("userData");
    node_fs_1.default.mkdirSync(dataDir, { recursive: true });
    // Keep ima2's provider config inside Revo and preselect OAuth. This avoids
    // the upstream interactive setup wizard and its dashboard entirely.
    const ima2ConfigDir = node_path_1.default.join(dataDir, "ima2");
    node_fs_1.default.mkdirSync(ima2ConfigDir, { recursive: true });
    const configFile = node_path_1.default.join(ima2ConfigDir, "config.json");
    if (!node_fs_1.default.existsSync(configFile)) {
        node_fs_1.default.writeFileSync(configFile, JSON.stringify({ provider: "oauth", oauth: { autoStart: true } }, null, 2), "utf8");
    }
    const log = node_fs_1.default.createWriteStream(node_path_1.default.join(dataDir, "ima2.log"), { flags: "a" });
    log.write(`\n--- ima2 start ${new Date().toISOString()} ${url} ---\n`);
    console.log(`[Ima2] Starting ${spec.cmd} ${spec.args.join(" ")} on ${url}`);
    processRef = (0, node_child_process_1.spawn)(spec.cmd, spec.args, {
        cwd: dataDir,
        env: { ...process.env, IMA2_PORT: String(port), PORT: String(port), IMA2_CONFIG_DIR: ima2ConfigDir },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        // Windows cannot spawn .cmd shims with shell=false (EINVAL). Use the
        // native command shell only for npm/npx/ima2.cmd; binaries remain direct.
        shell: process.platform === "win32" && /\.cmd$/i.test(spec.cmd),
    });
    processRef.stdout?.on("data", (d) => {
        const text = d.toString();
        console.log(`[Ima2] ${text.trim()}`);
        log.write(d);
    });
    processRef.stderr?.on("data", (d) => { console.error(`[Ima2] ${d.toString().trim()}`); log.write(`[ERR] ${d}`); });
    processRef.on("exit", (code) => { log.write(`--- ima2 exit ${code} ---\n`); log.end(); processRef = null; });
    if (!(await waitReady(url))) {
        processRef?.kill();
        processRef = null;
        throw new Error(`ima2-gen không khởi động được tại ${url}. Hãy cài Node.js hoặc ima2-gen.`);
    }
    return url;
}
async function openIma2Auth() {
    let authWindow = null;
    try {
        const url = await startIma2();
        const response = await fetch(`${url}/api/auth/switch`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ provider: "codex" }),
        });
        const body = await response.json();
        if (!response.ok || !body.sessionId || !body.verificationUrl) {
            throw new Error(body.error || `GPT OAuth không khởi động được (HTTP ${response.status})`);
        }
        authWindow = new electron_1.BrowserWindow({
            width: 560,
            height: 720,
            title: "Đăng nhập GPT Image",
            autoHideMenuBar: true,
            webPreferences: { contextIsolation: true, sandbox: true },
        });
        await authWindow.loadURL(body.verificationUrl);
        const deadline = Date.now() + 15 * 60 * 1000;
        while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            const status = await fetch(`${url}/api/auth/switch/${body.sessionId}`).then((r) => r.json());
            if (status.status === "complete") {
                if (authWindow && !authWindow.isDestroyed())
                    authWindow.close();
                return { ok: true, url };
            }
            if (status.status === "error" || status.status === "expired") {
                throw new Error(status.error || `GPT OAuth ${status.status}`);
            }
        }
        throw new Error("GPT OAuth hết thời gian chờ");
    }
    catch (e) {
        if (authWindow && !authWindow.isDestroyed())
            authWindow.close();
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
}
function stopIma2() {
    if (processRef && !processRef.killed) {
        try {
            processRef.kill();
        }
        catch { /* ignore */ }
    }
    processRef = null;
}
