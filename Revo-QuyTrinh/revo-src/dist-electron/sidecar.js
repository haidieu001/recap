"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startSidecar = startSidecar;
exports.stopSidecar = stopSidecar;
exports.stopSidecarAndWait = stopSidecarAndWait;
const node_child_process_1 = require("node:child_process");
const node_path_1 = __importDefault(require("node:path"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_http_1 = __importDefault(require("node:http"));
const electron_1 = require("electron");
const fingerprint_js_1 = require("./license/fingerprint.js");
const backendIntegrity_js_1 = require("./backendIntegrity.js");
let sidecarProcess = null;
let isStopping = false;
function getBackendPath() {
    const isDev = process.env.VS_DEV === "1" || !electron_1.app.isPackaged;
    const desktopPath = electron_1.app.getAppPath(); // Path to the desktop folder
    if (isDev) {
        const cwd = node_path_1.default.resolve(desktopPath, "../backend");
        let pythonCmd = "python";
        // Check virtualenv paths first
        const venvPythonWin = node_path_1.default.join(cwd, ".venv", "Scripts", "python.exe");
        const venvPythonUnix = node_path_1.default.join(cwd, ".venv", "bin", "python");
        if (node_fs_1.default.existsSync(venvPythonWin)) {
            pythonCmd = venvPythonWin;
        }
        else if (node_fs_1.default.existsSync(venvPythonUnix)) {
            pythonCmd = venvPythonUnix;
        }
        return {
            cmd: pythonCmd,
            args: ["-m", "app.main"],
            cwd,
        };
    }
    else {
        // Packaged application path
        const cwd = node_path_1.default.join(process.resourcesPath, "backend");
        const cmd = node_path_1.default.join(cwd, "backend.exe");
        return {
            cmd,
            args: [],
            cwd,
        };
    }
}
/**
 * Integrity gate (V4): trong bản đóng gói, băm SHA-256 backend.exe và so với hash nướng lúc build
 * (backendIntegrity.ts). Lệch → từ chối spawn: chặn cracker patch logic license trong PYZ (nhúng
 * trong backend.exe) hoặc thay hẳn bằng backend.exe tự build tắt enforce.
 *
 * No-op khi: chạy dev (không packaged), hoặc hash kỳ vọng = null (build không hardening).
 * Trả thông điệp lỗi nếu vi phạm, null nếu hợp lệ/bỏ qua.
 */
function checkBackendIntegrity(exePath) {
    if (!electron_1.app.isPackaged || !backendIntegrity_js_1.EXPECTED_BACKEND_SHA256)
        return null;
    let actual;
    try {
        actual = node_crypto_1.default.createHash("sha256").update(node_fs_1.default.readFileSync(exePath)).digest("hex");
    }
    catch (err) {
        return `Không đọc được backend.exe để kiểm tra toàn vẹn: ${err}`;
    }
    if (actual.toLowerCase() !== backendIntegrity_js_1.EXPECTED_BACKEND_SHA256.toLowerCase()) {
        return `backend.exe đã bị thay đổi (SHA-256 không khớp bản phát hành). ` +
            `Vì lý do an toàn, ứng dụng sẽ không khởi động backend. Hãy cài lại Revo Studio từ nguồn chính thức.`;
    }
    return null;
}
/**
 * Spawns the backend sidecar and polls its health endpoint until active.
 */
function startSidecar(port, token, chatgptBridgePort = 0, geminiBridgePort = 0, flowBridgePort = 0, metaBridgePort = 0, ima2Url = "") {
    return new Promise((resolve, reject) => {
        if (sidecarProcess) {
            resolve();
            return;
        }
        isStopping = false;
        const { cmd, args, cwd } = getBackendPath();
        // Integrity gate: fail-closed trước khi spawn (chỉ áp cho bản đóng gói có hash nướng sẵn).
        const integrityError = checkBackendIntegrity(cmd);
        if (integrityError) {
            console.error(`[Sidecar] Integrity check FAILED: ${integrityError}`);
            reject(new Error(integrityError));
            return;
        }
        const dataDir = electron_1.app.getPath("userData");
        // Ensure data directory exists
        if (!node_fs_1.default.existsSync(dataDir)) {
            node_fs_1.default.mkdirSync(dataDir, { recursive: true });
        }
        const finalArgs = [
            ...args,
            "--port", port.toString(),
            "--token", token,
            "--data-dir", dataDir,
            ...(chatgptBridgePort
                ? ["--chatgpt-bridge-url", `http://127.0.0.1:${chatgptBridgePort}`]
                : []),
            ...(geminiBridgePort
                ? ["--gemini-bridge-url", `http://127.0.0.1:${geminiBridgePort}`]
                : []),
            ...(flowBridgePort
                ? ["--flow-bridge-url", `http://127.0.0.1:${flowBridgePort}`]
                : []),
            ...(metaBridgePort
                ? ["--meta-bridge-url", `http://127.0.0.1:${metaBridgePort}`]
                : []),
            ...(ima2Url ? ["--ima2-url", ima2Url] : []),
        ];
        console.log(`[Sidecar] Spawning: ${cmd} ${finalArgs.join(" ")}`);
        console.log(`[Sidecar] Cwd: ${cwd}`);
        try {
            // License enforcement (PHẦN 7): ON by default in packaged builds, OFF in dev so the
            // app stays runnable without the control plane. An explicit env var always wins.
            const enforceLicense = process.env.REVO_LICENSE_ENFORCE ?? (electron_1.app.isPackaged ? "1" : "0");
            sidecarProcess = (0, node_child_process_1.spawn)(cmd, finalArgs, {
                cwd,
                env: {
                    ...process.env,
                    PYTHONIOENCODING: "utf-8",
                    PYTHONUTF8: "1",
                    REVO_LICENSE_ENFORCE: enforceLicense,
                    // Bind the backend's license enforcement to this machine (anti shared-blob injection).
                    VS_DEVICE_ID: (0, fingerprint_js_1.deviceIdHash)(),
                    IMA2_CONFIG_DIR: node_path_1.default.join(dataDir, "ima2"),
                },
                stdio: ["ignore", "pipe", "pipe"],
                // Không bật cửa sổ console khi spawn sidecar (tránh "nháy" cmd trên Windows).
                windowsHide: true,
            });
        }
        catch (err) {
            reject(new Error(`Failed to spawn sidecar executable: ${err}`));
            return;
        }
        // Logging to file
        const logFile = node_path_1.default.join(dataDir, "sidecar.log");
        const logStream = node_fs_1.default.createWriteStream(logFile, { flags: "a" });
        logStream.write(`\n--- Sidecar Start: ${new Date().toISOString()} ---\n`);
        sidecarProcess.stdout?.on("data", (data) => {
            const chunk = data.toString();
            console.log(`[Sidecar Out] ${chunk.trim()}`);
            logStream.write(chunk);
        });
        sidecarProcess.stderr?.on("data", (data) => {
            const chunk = data.toString();
            console.error(`[Sidecar Err] ${chunk.trim()}`);
            logStream.write(`[ERR] ${chunk}`);
        });
        sidecarProcess.on("exit", (code, signal) => {
            sidecarProcess = null;
            logStream.write(`--- Sidecar Exit: code=${code}, signal=${signal} ---\n`);
            logStream.end();
            console.log(`[Sidecar] Process exited with code ${code}, signal ${signal}`);
            if (!isStopping) {
                console.log("[Sidecar] Unexpected exit, restarting in 3 seconds...");
                setTimeout(() => {
                    if (!isStopping) {
                        startSidecar(port, token, chatgptBridgePort, geminiBridgePort, flowBridgePort, metaBridgePort, ima2Url).catch(console.error);
                    }
                }, 3000);
            }
        });
        // Poll health endpoint
        let attempts = 0;
        const maxAttempts = 30;
        const interval = 1000;
        const pollHealth = () => {
            if (isStopping)
                return;
            const req = node_http_1.default.get(`http://127.0.0.1:${port}/api/v1/system/health`, (res) => {
                if (res.statusCode === 200) {
                    console.log(`[Sidecar] Health check success at port ${port}`);
                    resolve();
                }
                else {
                    retry();
                }
            });
            req.on("error", () => {
                retry();
            });
            req.end();
        };
        const retry = () => {
            attempts++;
            if (attempts >= maxAttempts) {
                reject(new Error(`[Sidecar] Failed to start sidecar backend after ${maxAttempts} attempts.`));
            }
            else {
                setTimeout(pollHealth, interval);
            }
        };
        setTimeout(pollHealth, 500);
    });
}
/**
 * Kills the sidecar backend process.
 */
function stopSidecar() {
    isStopping = true;
    if (sidecarProcess) {
        console.log("[Sidecar] Killing sidecar process...");
        sidecarProcess.kill();
        sidecarProcess = null;
    }
}
/**
 * Dừng sidecar và ĐỢI tiến trình chết HẲN (kèm toàn bộ tiến trình con).
 *
 * DÙNG TRƯỚC KHI CẬP NHẬT (quitAndInstall): backend.exe nằm trong resources/backend/ của thư mục cài.
 * Nếu nó còn sống, NSIS installer KHÔNG ghi đè được file đang bị khoá → cài dở dang → app "mất file"
 * khi mở lại. `.kill()` (TerminateProcess) là bất đồng bộ và KHÔNG giết tiến trình con (uvicorn worker)
 * → trên Windows dùng `taskkill /T /F` để diệt cả cây rồi chờ event 'exit'.
 */
function stopSidecarAndWait(timeoutMs = 8000) {
    isStopping = true;
    const proc = sidecarProcess;
    if (!proc || proc.exitCode !== null || proc.pid == null) {
        sidecarProcess = null;
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done)
                return;
            done = true;
            sidecarProcess = null;
            resolve();
        };
        proc.once("exit", finish);
        const pid = proc.pid;
        try {
            if (process.platform === "win32" && pid != null) {
                // /T diệt cả cây tiến trình con, /F cưỡng bức — đảm bảo backend.exe nhả khoá file.
                (0, node_child_process_1.spawn)("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
            }
            else {
                proc.kill();
            }
        }
        catch {
            try {
                proc.kill("SIGKILL");
            }
            catch { /* ignore */ }
        }
        // Chốt chặn: nếu vì lý do nào đó không nhận được 'exit', vẫn tiếp tục sau timeout.
        setTimeout(finish, timeoutMs);
    });
}
