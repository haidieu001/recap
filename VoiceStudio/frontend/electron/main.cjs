const { app, BrowserWindow, ipcMain, dialog, shell } = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const net = require("net");
const path = require("path");
const http = require("http");
const fs = require("fs");

// Cổng ưa thích; sẽ đổi sang cổng trống khác nếu 8765 bận (app khác chiếm).
let PORT = 8765;
const IS_DEV = process.env.VS_DEV === "1";
// Token bí mật mỗi phiên: bảo vệ backend localhost khỏi trang web độc đọc trộm
// /api/media, /api/config… (tiêm cho Python qua env, cho UI qua preload arg).
const TOKEN = crypto.randomBytes(24).toString("hex");
let backend = null;
let appIsQuitting = false;
let win = null;

// Thư mục backend Python (chứa server.py, core, .venv):
//  - dev      : ../.. so với electron/
//  - đóng gói : resources/backend (extraResources)
function projectDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "backend")
    : path.join(__dirname, "..", "..");
}

function pickPython() {
  const venv = path.join(projectDir(), ".venv", "Scripts", "python.exe");
  if (fs.existsSync(venv)) return venv;
  return process.env.VOICESTUDIO_PYTHON || "python";
}

// Thư mục model GHI ĐƯỢC. Bản đóng gói KHÔNG kèm model.pth (1.8GB) nên tự tải về
// đây (thư mục người dùng, ghi được — khác resources read-only).
function modelsDir() {
  return app.isPackaged
    ? path.join(app.getPath("home"), "VoiceStudio", "models")
    : path.join(projectDir(), "models");
}

// Đóng gói: venv 'home' trỏ tới Python hệ thống (không có ở máy khác) → viết lại
// pyvenv.cfg trỏ tới base Python ĐÓNG KÈM (resources/backend/python-base) để venv
// chạy được trên máy chưa cài Python.
function fixVenvHome() {
  if (!app.isPackaged) return;
  try {
    const cfg = path.join(projectDir(), ".venv", "pyvenv.cfg");
    const base = path.join(projectDir(), "python-base");
    if (fs.existsSync(cfg) && fs.existsSync(base)) {
      fs.writeFileSync(cfg,
        `home = ${base}\ninclude-system-site-packages = false\nversion = 3.10.11\n`,
        "utf-8");
    }
  } catch (e) { console.error("fixVenvHome:", e); }
}

// Tìm cổng TRỐNG: ưu tiên cổng mong muốn; nếu bận (vd app khác cũng dùng 8765)
// thì để HĐH cấp 1 cổng trống ngẫu nhiên — KHÔNG giết tiến trình của app khác.
function findFreePort(preferred) {
  const tryListen = (port) => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(port, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
  return tryListen(preferred).catch(() => tryListen(0));
}

function startBackend() {
  fixVenvHome();
  const py = pickPython();
  const dir = projectDir();
  const models = modelsDir();
  try { fs.mkdirSync(models, { recursive: true }); } catch (_) {}
  console.log("Backend Python:", py);
  backend = spawn(py, ["server.py"], {
    cwd: dir,
    env: { ...process.env, PYTHONUTF8: "1", VOICESTUDIO_PORT: String(PORT),
           VOICESTUDIO_TOKEN: TOKEN, VOICESTUDIO_MODELS: models,
           VOICESTUDIO_BUNDLED_MODELS: path.join(dir, "models") },
    stdio: "inherit",
  });
  backend.on("error", (e) => {
    console.error("Không chạy được backend:", e);
    showBackendError(e);
  });
  backend.on("exit", (code, signal) => {
    const unexpected = backend !== null && !appIsQuitting;
    backend = null;
    if (unexpected) {
      const msg = `Backend đã dừng (code=${code ?? "?"}, signal=${signal || "?"}).`;
      console.error(msg);
      if (win && !win.isDestroyed()) win.showErrorBox("VoiceStudio backend bị dừng", msg);
    }
  });
}

function killBackend() {
  if (!backend) return;
  const pid = backend.pid;
  backend = null;
  try {
    if (process.platform === "win32" && pid) {
      // Windows: backend.kill() chỉ TerminateProcess python.exe, để MỒ CÔI các
      // tiến trình con (ffmpeg/demucs/tts) — chúng vẫn chạy, giữ CPU & khoá file
      // output. taskkill /T /F giết CẢ CÂY tiến trình.
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else if (pid) {
      process.kill(pid, "SIGTERM");
    }
  } catch (e) {
    console.error("Không dừng được backend:", e);
  }
}

function waitForBackend(cb, tries = 0) {
  http
    .get(`http://127.0.0.1:${PORT}/api/health`, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        try {
          const ok = res.statusCode === 200 && JSON.parse(body).ok === true;
          if (ok) return cb(null);
        } catch (_) {}
        if (tries >= 60) return cb(new Error(`Backend health thất bại (HTTP ${res.statusCode})`));
        setTimeout(() => waitForBackend(cb, tries + 1), 500);
      });
    })
    .on("error", () => {
      if (tries >= 60) return cb(new Error("Không kết nối được backend sau 30 giây."));
      setTimeout(() => waitForBackend(cb, tries + 1), 500);
    });
}

function showBackendError(err) {
  console.error("Backend không sẵn sàng:", err);
  const w = liveWin();
  if (w) w.showErrorBox("VoiceStudio không khởi động được", String(err?.message || err));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: "#0b0d14",
    title: "VoiceStudio",
    icon: path.join(__dirname, "..", "build", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: ["--vs-token=" + TOKEN, "--vs-port=" + PORT], // token + cổng cho preload
      // cho phép .play() chạy mà không cần cử chỉ người dùng (nghe thử tạo async)
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  win.setMenuBarVisibility(false);
  // Chặn điều hướng trong cửa sổ (vd kéo-thả file video vào app sẽ nav sang file://
  // làm mất toàn bộ UI, menu ẩn nên không quay lại được) & chặn window.open.
  // Reload cùng URL (dev HMR) vẫn cho phép; link ngoài đi qua IPC shell.openExternal.
  const wc = win.webContents;
  wc.on("will-navigate", (e, url) => { if (url !== wc.getURL()) e.preventDefault(); });
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  win.on("closed", () => { win = null; });
  if (IS_DEV) {
    win.loadURL("http://localhost:5173");
  } else {
    win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

// ----- IPC: hộp thoại file native -----
// Cửa sổ chính còn sống (chưa đóng/destroy) — dùng cho dialog & second-instance.
const liveWin = () => (win && !win.isDestroyed() ? win : null);

ipcMain.handle("pick-open", async (_e, opts) => {
  const o = { properties: ["openFile"], filters: opts?.filters || [] };
  const w = liveWin();
  const r = await (w ? dialog.showOpenDialog(w, o) : dialog.showOpenDialog(o));
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle("pick-save", async (_e, opts) => {
  const o = { defaultPath: opts?.defaultPath, filters: opts?.filters || [] };
  const w = liveWin();
  const r = await (w ? dialog.showSaveDialog(w, o) : dialog.showSaveDialog(o));
  return r.canceled ? null : r.filePath;
});

ipcMain.handle("pick-folder", async () => {
  const o = { properties: ["openDirectory"] };
  const w = liveWin();
  const r = await (w ? dialog.showOpenDialog(w, o) : dialog.showOpenDialog(o));
  return r.canceled ? null : r.filePaths[0];
});

// ----- IPC: mở link ngoài bằng trình duyệt hệ thống -----
ipcMain.handle("open-external", async (_e, url) => {
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    await shell.openExternal(url);
    return true;
  }
  return false;
});

// ----- IPC: đăng nhập Google (Gemini) -> app tự đọc cookie 1PSID/1PSIDTS -----
// Mở cửa sổ đăng nhập với session riêng (persist:gemini) để lần sau vẫn nhớ.
// Người dùng đăng nhập tài khoản PHỤ; app tự lấy cookie, không cần dán tay.
ipcMain.handle("login-gemini", async () => {
  return new Promise((resolve) => {
    const authWin = new BrowserWindow({
      width: 520,
      height: 700,
      parent: win,
      title: "Đăng nhập Google cho Gemini",
      autoHideMenuBar: true,
      webPreferences: {
        partition: "persist:gemini",
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const ses = authWin.webContents.session;
    let done = false;
    let psidSeenAt = 0;

    const finish = (result) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      try { authWin.destroy(); } catch (_) {}
      resolve(result);
    };

    const readCookies = async () => {
      try {
        const cookies = await ses.cookies.get({ domain: ".google.com" });
        const val = (n) => {
          const c = cookies.find((c) => c.name === n);
          return c ? c.value : "";
        };
        const psid = val("__Secure-1PSID");
        const psidts = val("__Secure-1PSIDTS");
        if (psid && psidts) return finish({ ok: true, psid, psidts });
        if (psid) {
          if (!psidSeenAt) psidSeenAt = Date.now();
          // đã có 1PSID nhưng 1PSIDTS chưa xuất hiện -> chờ tối đa ~9s rồi chấp nhận
          if (Date.now() - psidSeenAt > 9000) return finish({ ok: true, psid, psidts });
        }
      } catch (_) {}
    };

    const timer = setInterval(readCookies, 1500);
    authWin.on("closed", () => {
      if (!done) {
        done = true;
        clearInterval(timer);
        resolve({ ok: false, cancelled: true });
      }
    });
    authWin.loadURL("https://gemini.google.com/app");
  });
});

// Đăng nhập YouTube trong session Electron riêng, sau đó xuất cookie Netscape
// để yt-dlp dùng cho tải trực tiếp, Recap dài và Hàng đợi.
ipcMain.handle("login-youtube", async () => {
  return new Promise((resolve) => {
    const authWin = new BrowserWindow({
      width: 760,
      height: 820,
      parent: win,
      title: "Đăng nhập YouTube — đăng nhập xong rồi ĐÓNG cửa sổ",
      autoHideMenuBar: true,
      webPreferences: {
        partition: "persist:youtube",
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const ses = authWin.webContents.session;
    let last = { ok: false, error: "Chưa đăng nhập YouTube." };
    let done = false;

    const snapshot = async () => {
      try {
        const cookies = await ses.cookies.get({});
        const rows = cookies.filter((c) => /youtube\.com|google\.com|googlevideo\.com/i.test(c.domain));
        if (!rows.length) return;
        const loggedIn = rows.some((c) => ["SAPISID", "SID", "__Secure-1PSID", "__Secure-3PSID", "LOGIN_INFO"].includes(c.name));
        const lines = ["# Netscape HTTP Cookie File", "# VoiceStudio - YouTube"];
        for (const c of rows) {
          let dom = c.domain.startsWith(".") ? c.domain : "." + c.domain;
          if (c.httpOnly) dom = "#HttpOnly_" + dom;
          const exp = c.expirationDate ? Math.floor(c.expirationDate) : 0;
          lines.push([dom, "TRUE", c.path || "/", c.secure ? "TRUE" : "FALSE",
                      exp, c.name, c.value].join("\t"));
        }
        const file = path.join(app.getPath("userData"), "youtube_cookies.txt");
        fs.writeFileSync(file, lines.join("\n") + "\n", { encoding: "utf-8", mode: 0o600 });
        try { fs.chmodSync(file, 0o600); } catch (_) {}
        last = loggedIn
          ? { ok: true, cookies_file: file, count: rows.length, logged_in: true }
          : { ok: false, error: "Cửa sổ YouTube chưa đăng nhập tài khoản." };
      } catch (e) {
        last = { ok: false, error: "Không xuất được cookie YouTube: " + e.message };
      }
    };

    const timer = setInterval(snapshot, 1500);
    authWin.on("closed", async () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      await snapshot();
      resolve(last);
    });
    authWin.loadURL("https://www.youtube.com/");
  });
});

// Đăng nhập / vào Douyin để app tự lấy cookie (Douyin nay bắt buộc cookie thật).
// Người dùng lướt/đăng nhập trong cửa sổ rồi ĐÓNG lại — app lưu cookie ra
// cookies.txt (Netscape) cho yt-dlp. Không cần đăng nhập cũng được: chỉ cần
// lướt vài giây để Douyin cấp ttwid hợp lệ.
ipcMain.handle("login-douyin", async () => {
  return new Promise((resolve) => {
    const authWin = new BrowserWindow({
      width: 640,
      height: 820,
      parent: win,
      title: "Vào Douyin để lấy cookie — lướt vài giây (hoặc đăng nhập) rồi ĐÓNG cửa sổ",
      autoHideMenuBar: true,
      webPreferences: {
        partition: "persist:douyin",
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const ses = authWin.webContents.session;
    let last = { ok: false, error: "Chưa vào Douyin." };
    let done = false;

    const snapshot = async () => {
      try {
        const cookies = await ses.cookies.get({});
        const rows = cookies.filter((c) => /douyin|iesdouyin|bytedance/i.test(c.domain));
        if (!rows.length) return;
        const lines = ["# Netscape HTTP Cookie File", "# VoiceStudio - Douyin"];
        for (const c of rows) {
          const dom = c.domain.startsWith(".") ? c.domain : "." + c.domain;
          const exp = c.expirationDate ? Math.floor(c.expirationDate) : 0;
          lines.push([dom, "TRUE", c.path || "/", c.secure ? "TRUE" : "FALSE",
                      exp, c.name, c.value].join("\t"));
        }
        const file = path.join(app.getPath("userData"), "douyin_cookies.txt");
        fs.writeFileSync(file, lines.join("\n") + "\n", { encoding: "utf-8", mode: 0o600 });
        try { fs.chmodSync(file, 0o600); } catch (_) {}
        const loggedIn = rows.some((c) => c.name === "sessionid" || c.name === "sessionid_ss");
        last = { ok: true, cookies_file: file, count: rows.length, logged_in: loggedIn };
      } catch (_) {}
    };

    const timer = setInterval(snapshot, 2000);
    authWin.on("closed", () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      resolve(last);   // đã snapshot cookie mới nhất trước khi đóng
    });
    authWin.loadURL("https://www.douyin.com/");
  });
});

// Chỉ cho phép MỘT VoiceStudio chạy: mở lần 2 sẽ focus cửa sổ cũ (tránh mở trùng).
if (!app.requestSingleInstanceLock()) {
  console.log("VoiceStudio đã đang chạy ở một cửa sổ khác. Đã chuyển tiêu điểm sang cửa sổ đó.");
  app.quit();
} else {
  app.on("second-instance", () => {
    const w = liveWin();
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); }
  });
  app.whenReady().then(async () => {
    PORT = await findFreePort(8765);   // né xung đột với app khác trên 8765
    if (PORT !== 8765) console.log("Cổng 8765 bận — VoiceStudio dùng cổng", PORT);
    startBackend();
    waitForBackend((err) => {
      if (err) return showBackendError(err);
      createWindow();
    });
    app.on("activate", () => {
      // macOS: đóng hết cửa sổ đã kill backend (window-all-closed) -> mở lại
      // phải chạy backend trước, không thì UI sống mà API chết.
      if (BrowserWindow.getAllWindows().length === 0) {
        if (!backend) {
          startBackend();
          waitForBackend((err) => {
            if (err) return showBackendError(err);
            createWindow();
          });
        }
        else createWindow();
      }
    });
  });
}

app.on("window-all-closed", () => {
  killBackend();
  if (process.platform !== "darwin") app.quit();
});
app.on("before-quit", () => {
  appIsQuitting = true;
  killBackend();
});
