use std::env;
use std::fs;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use rand::Rng;
use serde::{Deserialize, Serialize};
use tauri::{Manager, RunEvent, State};

// ─── Structs & State ─────────────────────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize)]
pub struct BackendInfo {
    pub api: String,
    pub token: String,
    pub port: u16,
}

pub struct AppState {
    pub backend_info: BackendInfo,
    pub child: Arc<Mutex<Option<Child>>>,
}

#[derive(Deserialize, Debug)]
pub struct FilterItem {
    pub name: String,
    pub extensions: Vec<String>,
}

// ─── Helper Functions ────────────────────────────────────────────────────────

fn get_project_root() -> PathBuf {
    // Khi dev: src-tauri nằm trong frontend/ -> root là ../..
    let current = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    if current.join("server.py").exists() {
        return current;
    }
    if let Some(parent) = current.parent() {
        if parent.join("server.py").exists() {
            return parent.to_path_buf();
        }
        if let Some(grandparent) = parent.parent() {
            if grandparent.join("server.py").exists() {
                return grandparent.to_path_buf();
            }
        }
    }
    // Bản đóng gói: cwd có thể là bất kỳ đâu — backend nằm cạnh file .exe
    // hoặc trong thư mục resources/ của bundle.
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("server.py").exists() {
                return dir.to_path_buf();
            }
            let res = dir.join("resources");
            if res.join("server.py").exists() {
                return res;
            }
        }
    }
    current
}

fn pick_python_executable(root: &Path) -> PathBuf {
    // 1. Ưu tiên .venv nội bộ
    let venv_py = root.join(".venv").join("Scripts").join("python.exe");
    if venv_py.exists() {
        return venv_py;
    }
    // 2. Python-base đóng gói
    let base_py = root.join("python-base").join("python.exe");
    if base_py.exists() {
        return base_py;
    }
    // 3. Biến môi trường
    if let Ok(py) = env::var("VOICESTUDIO_PYTHON") {
        let p = PathBuf::from(py);
        if p.exists() {
            return p;
        }
    }
    PathBuf::from("python")
}

fn find_free_port(preferred: u16) -> u16 {
    if let Ok(listener) = TcpListener::bind(("127.0.0.1", preferred)) {
        drop(listener);
        return preferred;
    }
    if let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    preferred
}

fn generate_token() -> String {
    let mut rng = rand::thread_rng();
    let bytes: [u8; 24] = rng.gen();
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn kill_child_process_tree(child_opt: &mut Option<Child>) {
    if let Some(child) = child_opt.take() {
        let pid = child.id();
        #[cfg(target_os = "windows")]
        {
            let _ = Command::new("taskkill")
                .args(["/pid", &pid.to_string(), "/T", "/F"])
                .output();
        }
        #[cfg(not(target_os = "windows"))]
        {
            let mut c = child;
            let _ = c.kill();
        }
    }
}

// ─── Tauri Commands ──────────────────────────────────────────────────────────

#[tauri::command]
fn get_backend_info(state: State<AppState>) -> BackendInfo {
    state.backend_info.clone()
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if url.starts_with("http://") || url.starts_with("https://") {
        open::that(&url).map_err(|e| e.to_string())
    } else {
        Err("URL không hợp lệ".into())
    }
}

#[tauri::command]
fn pick_open(filters: Option<Vec<FilterItem>>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(flts) = filters {
        for f in flts {
            let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
            dialog = dialog.add_filter(&f.name, &exts);
        }
    }
    dialog.pick_file().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn pick_save(filters: Option<Vec<FilterItem>>, default_path: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new();
    if let Some(flts) = filters {
        for f in flts {
            let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
            dialog = dialog.add_filter(&f.name, &exts);
        }
    }
    if let Some(def) = default_path {
        let p = PathBuf::from(def);
        if let Some(parent) = p.parent() {
            dialog = dialog.set_directory(parent);
        }
        if let Some(file_name) = p.file_name() {
            dialog = dialog.set_file_name(&*file_name.to_string_lossy());
        }
    }
    dialog.save_file().map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn pick_folder() -> Option<String> {
    rfd::FileDialog::new()
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string())
}

// ─── Entry Point ─────────────────────────────────────────────────────────────

pub fn run() {
    let root = get_project_root();
    let py_exec = pick_python_executable(&root);

    let models_dir = root.join("models");
    let _ = fs::create_dir_all(&models_dir);

    // Kiểm tra nếu đã có server chạy trên port 8765, dùng lại thay vì spawn thêm
    let preferred_port: u16 = 8765;
    let server_already_running = TcpListener::bind(("127.0.0.1", preferred_port)).is_err();
    let port = if server_already_running {
        eprintln!("Port {} đã có server chạy, dùng lại.", preferred_port);
        preferred_port
    } else {
        preferred_port
    };

    // Token bí mật: server.py chỉ nhận request kèm đúng token này (chặn trang
    // web ngoài đọc /api/config). Khi TÁI DÙNG server đã chạy sẵn của instance
    // trước thì phải đọc lại token CỦA NÓ từ file — sinh token mới sẽ bị 403.
    let token_path = root.join(".vs_token");
    let token = if server_already_running {
        fs::read_to_string(&token_path)
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    } else {
        let t = generate_token();
        let _ = fs::write(&token_path, &t);
        t
    };

    // Chỉ spawn server.py nếu port chưa bị chiếm
    let child = if server_already_running {
        eprintln!("Reusing existing server on port {}.", port);
        None
    } else {
        // Khởi động Python Backend
        let mut cmd = Command::new(&py_exec);
        cmd.arg("server.py")
            .current_dir(&root)
            .env("PYTHONUTF8", "1")
            .env("VOICESTUDIO_PORT", port.to_string())
            .env("VOICESTUDIO_TOKEN", &token)
            .env("VOICESTUDIO_MODELS", models_dir.to_string_lossy().to_string())
            .env(
                "VOICESTUDIO_BUNDLED_MODELS",
                models_dir.to_string_lossy().to_string(),
            );

        // NOTE: Không dùng CREATE_NO_WINDOW - cần desktop session cho Camoufox GUI.
        match cmd.spawn() {
            Ok(c) => Some(c),
            Err(e) => {
                eprintln!("Không thể khởi động Python backend: {}", e);
                None
            }
        }
    };

    let child_arc = Arc::new(Mutex::new(child));
    let child_arc_clone = child_arc.clone();

    // Chờ backend sẵn sàng qua /api/health
    let health_url = format!("http://127.0.0.1:{}/api/health", port);
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_millis(500))
        .build()
        .unwrap();

    thread::spawn(move || {
        for _ in 0..60 {
            thread::sleep(Duration::from_millis(400));
            if let Ok(resp) = client.get(&health_url).send() {
                if resp.status().is_success() {
                    break;
                }
            }
        }
    });

    let backend_info = BackendInfo {
        api: format!("http://127.0.0.1:{}", port),
        token,
        port,
    };

    let app_state = AppState {
        backend_info,
        child: child_arc,
    };

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_process::init())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            get_backend_info,
            open_external,
            pick_open,
            pick_save,
            pick_folder
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("Lỗi khi khởi tạo VoiceStudio Tauri");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            let mut lock = child_arc_clone.lock().unwrap();
            kill_child_process_tree(&mut *lock);
        }
    });
}
