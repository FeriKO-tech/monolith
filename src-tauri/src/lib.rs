use std::fs::{self, File};
use std::io::Write;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;

const PLACEHOLDER_DISCORD_CLIENT_ID: &str = "1312000000000000000";

const DISCORD_CLIENT_ID: &str = match option_env!("MONOLITH_DISCORD_CLIENT_ID") {
    Some(id) => {
        if id.is_empty() {
            PLACEHOLDER_DISCORD_CLIENT_ID
        } else {
            id
        }
    }
    None => PLACEHOLDER_DISCORD_CLIENT_ID,
};

fn has_valid_discord_client_id() -> bool {
    let trimmed = DISCORD_CLIENT_ID.trim();
    !trimmed.is_empty() && trimmed != PLACEHOLDER_DISCORD_CLIENT_ID
}

const ALLOWED_UPDATE_PREFIX: &str =
    "https://github.com/FeriKO-tech/monolith-releases/releases/download/";
const MONOLITH_WEB_URL: &str = "https://echolith.web.app";
const DISCORD_CONNECT_BACKOFF: Duration = Duration::from_secs(45);
const WEBVIEW2_GPU_ARGS: &str =
    "--use-angle=d3d11 --enable-gpu-rasterization --ignore-gpu-blocklist --enable-smooth-scrolling --disable-features=msExperimentalScrolling";

enum DiscordRpcCommand {
    Update {
        title: String,
        artist: String,
        album: Option<String>,
        subtitle: Option<String>,
        cover_url: Option<String>,
        track_url: Option<String>,
        jam_url: Option<String>,
        jam_label: Option<String>,
        track_label: Option<String>,
        duration_sec: Option<f64>,
        elapsed_sec: Option<f64>,
        is_playing: bool,
    },
    Clear,
}

fn normalize_rpc_text(raw: &str, fallback: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return fallback.to_string();
    }
    let mut clipped: String = trimmed.chars().take(max_chars).collect();
    if clipped.chars().count() < 2 {
        clipped.push_str(" -");
    }
    clipped
}

fn normalize_button_label(raw: Option<&str>, fallback: &str) -> String {
    let source = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback);

    let mut out = String::new();
    for ch in source.chars() {
        if out.len() + ch.len_utf8() > 32 {
            break;
        }
        out.push(ch);
    }

    let trimmed = out.trim().to_string();
    if trimmed.is_empty() {
        fallback.chars().take(32).collect()
    } else {
        trimmed
    }
}

fn is_valid_discord_cover_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("https://")
        && !lower.contains("localhost")
        && !lower.contains("127.0.0.1")
        && !lower.contains("/api/")
        && url.len() < 250
}

fn is_valid_discord_button_url(url: &str) -> bool {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("https://")
        && !lower.contains("localhost")
        && !lower.contains("127.0.0.1")
        && trimmed.len() <= 256
}

struct DiscordRpcState {
    tx: Mutex<Sender<DiscordRpcCommand>>,
}

struct MiniPlayerState {
    last_mini_state: Mutex<Option<serde_json::Value>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct SavedWindowState {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    maximized: bool,
}

struct MainWindowStateStore {
    snapshot: Mutex<Option<SavedWindowState>>,
    last_flushed: Mutex<Instant>,
}

const WINDOW_STATE_FILE_NAME: &str = "window-state.json";
const WINDOW_STATE_FLUSH_DEBOUNCE: Duration = Duration::from_millis(650);

fn window_state_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(WINDOW_STATE_FILE_NAME))
}

fn is_rect_visible_on_monitors(window: &WebviewWindow, x: i32, y: i32, width: u32, height: u32) -> bool {
    let monitors = match window.available_monitors() {
        Ok(list) if !list.is_empty() => list,
        _ => return false,
    };

    let win_left = i64::from(x);
    let win_top = i64::from(y);
    let win_right = win_left + i64::from(width);
    let win_titlebar_bottom = win_top + i64::from(height.min(48));

    for monitor in monitors {
        let pos = monitor.position();
        let size = monitor.size();
        let mon_left = i64::from(pos.x);
        let mon_top = i64::from(pos.y);
        let mon_right = mon_left + i64::from(size.width);
        let mon_bottom = mon_top + i64::from(size.height);

        let overlap_x = win_right.min(mon_right) - win_left.max(mon_left);
        let overlap_y = win_titlebar_bottom.min(mon_bottom) - win_top.max(mon_top);
        if overlap_x >= 120 && overlap_y >= 24 {
            return true;
        }
    }

    false
}

fn write_window_state_to_disk(app: &AppHandle, state: &SavedWindowState) {
    let Some(path) = window_state_file_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(state) {
        let _ = fs::write(&path, json);
    }
}

fn restore_main_window_state(app: &AppHandle, window: &WebviewWindow) {
    let Some(path) = window_state_file_path(app) else {
        return;
    };
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(saved) = serde_json::from_str::<SavedWindowState>(&raw) else {
        return;
    };

    if let Some(store) = app.try_state::<MainWindowStateStore>() {
        if let Ok(mut guard) = store.snapshot.lock() {
            *guard = Some(saved.clone());
        }
    }

    let valid_size =
        saved.width >= 960 && saved.width <= 7680 && saved.height >= 640 && saved.height <= 4320;
    if valid_size {
        let _ = window.set_size(Size::Physical(PhysicalSize::new(saved.width, saved.height)));
    }

    if valid_size && is_rect_visible_on_monitors(window, saved.x, saved.y, saved.width, saved.height)
    {
        let _ = window.set_position(Position::Physical(PhysicalPosition::new(saved.x, saved.y)));
    } else {
        let _ = window.center();
    }

    if saved.maximized {
        let _ = window.maximize();
    }
}

fn record_main_window_state(app: &AppHandle, window: &WebviewWindow, force_flush: bool) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }

    let is_maximized = window.is_maximized().unwrap_or(false);
    let Some(store) = app.try_state::<MainWindowStateStore>() else {
        return;
    };

    let updated = {
        let Ok(mut guard) = store.snapshot.lock() else {
            return;
        };

        if is_maximized {
            let mut next = guard.clone().unwrap_or(SavedWindowState {
                width: 1280,
                height: 820,
                x: 100,
                y: 100,
                maximized: true,
            });
            next.maximized = true;
            *guard = Some(next.clone());
            Some(next)
        } else {
            let size = window.inner_size().ok();
            let pos = window.outer_position().ok();
            match (size, pos) {
                (Some(s), Some(p)) if s.width >= 960 && s.height >= 640 => {
                    let next = SavedWindowState {
                        width: s.width,
                        height: s.height,
                        x: p.x,
                        y: p.y,
                        maximized: false,
                    };
                    *guard = Some(next.clone());
                    Some(next)
                }
                _ => guard.clone(),
            }
        }
    };

    let Some(snapshot) = updated else {
        return;
    };

    let should_write = if force_flush {
        true
    } else if let Ok(mut last) = store.last_flushed.lock() {
        if last.elapsed() >= WINDOW_STATE_FLUSH_DEBOUNCE {
            *last = Instant::now();
            true
        } else {
            false
        }
    } else {
        false
    };

    if should_write {
        if force_flush {
            if let Ok(mut last) = store.last_flushed.lock() {
                *last = Instant::now();
            }
        }
        write_window_state_to_disk(app, &snapshot);
    }
}

#[cfg(windows)]
fn configure_native_webview2(window: &WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Settings3, ICoreWebView2Settings6,
    };
    use windows_core::Interface;

    let _ = window.with_webview(|webview| unsafe {
        let controller = webview.controller();
        if let Ok(core_webview) = controller.CoreWebView2() {
            if let Ok(settings) = core_webview.Settings() {
                let _ = settings.SetIsStatusBarEnabled(false);
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
                let _ = settings.SetIsZoomControlEnabled(false);
                let _ = settings.SetAreDevToolsEnabled(cfg!(debug_assertions));

                if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                    let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
                }
                if let Ok(settings6) = settings.cast::<ICoreWebView2Settings6>() {
                    let _ = settings6.SetIsSwipeNavigationEnabled(false);
                }
            }
        }
    });
}

#[cfg(not(windows))]
fn configure_native_webview2(_window: &WebviewWindow) {}

#[derive(Clone, Serialize)]
struct UpdateProgressPayload {
    percent: u8,
    #[serde(rename = "downloadedBytes")]
    downloaded_bytes: u64,
    #[serde(rename = "totalBytes")]
    total_bytes: u64,
}

fn spawn_discord_rpc_worker() -> DiscordRpcState {
    let (tx, rx) = mpsc::channel::<DiscordRpcCommand>();

    thread::spawn(move || {
        let mut client: Option<DiscordIpcClient> = None;
        let mut connected = false;
        let mut last_connect_failed_at: Option<Instant> = None;

        let ensure_connected = |client_slot: &mut Option<DiscordIpcClient>,
                                is_conn: &mut bool,
                                last_failed_at: &mut Option<Instant>|
         -> bool {
            if !has_valid_discord_client_id() {
                *is_conn = false;
                return false;
            }
            if *is_conn && client_slot.is_some() {
                return true;
            }
            if let Some(failed_at) = *last_failed_at {
                if failed_at.elapsed() < DISCORD_CONNECT_BACKOFF {
                    return false;
                }
            }
            if client_slot.is_none() {
                match DiscordIpcClient::new(DISCORD_CLIENT_ID) {
                    Ok(c) => *client_slot = Some(c),
                    Err(_) => {
                        *last_failed_at = Some(Instant::now());
                        return false;
                    }
                }
            }
            if let Some(c) = client_slot.as_mut() {
                if c.connect().is_ok() {
                    *is_conn = true;
                    *last_failed_at = None;
                    return true;
                }
            }
            *is_conn = false;
            *last_failed_at = Some(Instant::now());
            false
        };

        while let Ok(mut cmd) = rx.recv() {
            // Coalesce burst updates so only the latest presence state is sent over Discord IPC
            while let Ok(newer) = rx.try_recv() {
                cmd = newer;
            }
            match cmd {
                DiscordRpcCommand::Clear => {
                    if connected {
                        if let Some(c) = client.as_mut() {
                            if c.clear_activity().is_err() {
                                connected = false;
                            }
                        }
                    }
                }
                DiscordRpcCommand::Update {
                    title,
                    artist,
                    album,
                    subtitle,
                    cover_url,
                    track_url,
                    jam_url,
                    jam_label,
                    track_label,
                    duration_sec,
                    elapsed_sec,
                    is_playing,
                } => {
                    if !is_playing {
                        if connected {
                            if let Some(c) = client.as_mut() {
                                if c.clear_activity().is_err() {
                                    connected = false;
                                }
                            }
                        }
                        continue;
                    }

                    if !ensure_connected(&mut client, &mut connected, &mut last_connect_failed_at) {
                        continue;
                    }

                    let details_text = normalize_rpc_text(&title, "ECHOLITH", 120);
                    let state_text = normalize_rpc_text(&artist, "ECHOLITH // Audio Lab", 120);

                    let large_image = match cover_url {
                        Some(ref u) if is_valid_discord_cover_url(u.trim()) => {
                            u.trim().to_string()
                        }
                        _ => "monolith_logo".to_string(),
                    };

                    let large_text = subtitle
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| s.chars().count() >= 2)
                        .or_else(|| {
                            album
                                .as_deref()
                                .map(str::trim)
                                .filter(|a| a.chars().count() >= 2)
                        })
                        .map(|text| normalize_rpc_text(text, "ECHOLITH // Audio Lab", 120))
                        .unwrap_or_else(|| "ECHOLITH // Audio Lab".to_string());

                    let resolved_track_url = track_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|u| is_valid_discord_button_url(*u))
                        .map(str::to_string)
                        .unwrap_or_else(|| MONOLITH_WEB_URL.to_string());

                    let resolved_jam_url = jam_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|u| is_valid_discord_button_url(*u))
                        .map(str::to_string);

                    let buttons = if let Some(valid_jam_url) = resolved_jam_url {
                        let primary_label =
                            normalize_button_label(jam_label.as_deref(), "Join Live Jam");
                        let secondary_label =
                            normalize_button_label(track_label.as_deref(), "Open Track");
                        serde_json::json!([
                            {
                                "label": primary_label,
                                "url": valid_jam_url
                            },
                            {
                                "label": secondary_label,
                                "url": resolved_track_url
                            }
                        ])
                    } else {
                        let primary_label =
                            normalize_button_label(track_label.as_deref(), "Listen in ECHOLITH");
                        serde_json::json!([
                            {
                                "label": primary_label,
                                "url": resolved_track_url
                            },
                            {
                                "label": "ECHOLITH Audio Lab",
                                "url": MONOLITH_WEB_URL
                            }
                        ])
                    };

                    let now_duration = SystemTime::now().duration_since(UNIX_EPOCH).ok();
                    let now_unix = now_duration.map(|d| d.as_secs() as i64).unwrap_or(0);
                    let nonce_ms = now_duration.map(|d| d.as_millis()).unwrap_or(0);

                    let mut activity_obj = serde_json::json!({
                        "type": 2,
                        "status_display_type": 0,
                        "details": details_text,
                        "state": state_text,
                        "assets": {
                            "large_image": large_image,
                            "large_text": large_text
                        },
                        "buttons": buttons
                    });

                    if let Some(dur) = duration_sec.filter(|d| d.is_finite() && *d > 1.0) {
                        let elapsed = elapsed_sec
                            .filter(|v| v.is_finite() && *v >= 0.0)
                            .unwrap_or(0.0)
                            .min(dur);
                        let start_ts = (now_unix - elapsed.round() as i64).max(0);
                        let end_ts = start_ts + dur.round() as i64;
                        if end_ts > start_ts {
                            activity_obj["timestamps"] = serde_json::json!({
                                "start": start_ts,
                                "end": end_ts
                            });
                        }
                    }

                    let pid = std::process::id();
                    let packet = serde_json::json!({
                        "cmd": "SET_ACTIVITY",
                        "args": {
                            "pid": pid,
                            "activity": activity_obj
                        },
                        "nonce": format!("monolith-{}-{}", pid, nonce_ms)
                    });

                    if let Some(c) = client.as_mut() {
                        if c.send(packet.clone(), 1).is_ok() {
                            let _ = c.recv();
                        } else {
                            // Try one silent reconnect before backing off for 45 seconds
                            connected = false;
                            if c.reconnect().is_ok() {
                                connected = true;
                                last_connect_failed_at = None;
                                if c.send(packet, 1).is_ok() {
                                    let _ = c.recv();
                                } else {
                                    connected = false;
                                    last_connect_failed_at = Some(Instant::now());
                                }
                            } else {
                                last_connect_failed_at = Some(Instant::now());
                            }
                        }
                    }
                }
            }
        }
    });

    DiscordRpcState { tx: Mutex::new(tx) }
}

#[tauri::command]
async fn update_discord_rpc(
    state: State<'_, DiscordRpcState>,
    title: String,
    artist: String,
    album: Option<String>,
    subtitle: Option<String>,
    cover_url: Option<String>,
    track_url: Option<String>,
    jam_url: Option<String>,
    jam_label: Option<String>,
    track_label: Option<String>,
    duration_sec: Option<f64>,
    elapsed_sec: Option<f64>,
    is_playing: bool,
) -> Result<(), String> {
    let cmd = DiscordRpcCommand::Update {
        title,
        artist,
        album,
        subtitle,
        cover_url,
        track_url,
        jam_url,
        jam_label,
        track_label,
        duration_sec,
        elapsed_sec,
        is_playing,
    };
    {
        if let Ok(sender) = state.tx.lock() {
            let _ = sender.send(cmd);
        }
    }
    Ok(())
}

#[tauri::command]
async fn clear_discord_rpc(state: State<'_, DiscordRpcState>) -> Result<(), String> {
    {
        if let Ok(sender) = state.tx.lock() {
            let _ = sender.send(DiscordRpcCommand::Clear);
        }
    }
    Ok(())
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
async fn download_and_install_update(
    app: AppHandle,
    rpc_state: State<'_, DiscordRpcState>,
    download_url: String,
) -> Result<(), String> {
    let trimmed = download_url.trim();
    if !trimmed.starts_with(ALLOWED_UPDATE_PREFIX)
        || !trimmed.to_ascii_lowercase().ends_with(".exe")
    {
        return Err("Blocked: update URL is outside the trusted ECHOLITH release host".to_string());
    }

    let client = reqwest::Client::builder()
        .user_agent("ECHOLITH-Desktop-Updater/2.3")
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {}", e))?;

    let response = client
        .get(trimmed)
        .header(reqwest::header::ACCEPT, "application/octet-stream")
        .send()
        .await
        .map_err(|e| format!("Failed to download update: {}", e))?;

    if !response.status().is_success() {
        return Err(format!("Update server returned HTTP {}", response.status()));
    }

    let total_bytes = response.content_length().unwrap_or(0);
    let update_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let part_path =
        std::env::temp_dir().join(format!("monolith-setup-update-{}.exe.part", update_ts));
    let file_path = std::env::temp_dir().join(format!("monolith-setup-update-{}.exe", update_ts));
    let mut file = File::create(&part_path)
        .map_err(|e| format!("Failed to create temporary installer file: {}", e))?;

    let mut downloaded_bytes: u64 = 0;
    let mut last_percent: u8 = 0;
    let mut last_emit = Instant::now();
    let mut stream = response.bytes_stream();

    let _ = app.emit(
        "monolith-update-progress",
        UpdateProgressPayload {
            percent: 0,
            downloaded_bytes: 0,
            total_bytes,
        },
    );

    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(file);
                let _ = fs::remove_file(&part_path);
                return Err(format!("Download interrupted: {}", e));
            }
        };
        if let Err(e) = file.write_all(&chunk) {
            drop(file);
            let _ = fs::remove_file(&part_path);
            return Err(format!("Failed to write update file: {}", e));
        }
        downloaded_bytes = downloaded_bytes.saturating_add(chunk.len() as u64);

        let percent = if total_bytes > 0 {
            ((downloaded_bytes.saturating_mul(100)) / total_bytes).min(100) as u8
        } else {
            0
        };

        if percent != last_percent || last_emit.elapsed().as_millis() >= 180 {
            last_percent = percent;
            last_emit = Instant::now();
            let _ = app.emit(
                "monolith-update-progress",
                UpdateProgressPayload {
                    percent,
                    downloaded_bytes,
                    total_bytes,
                },
            );
        }
    }

    if let Err(e) = file.flush() {
        drop(file);
        let _ = fs::remove_file(&part_path);
        return Err(format!("Failed to flush installer file: {}", e));
    }
    drop(file);

    let mut rename_err: Option<std::io::Error> = None;
    for attempt in 0..4 {
        match fs::rename(&part_path, &file_path) {
            Ok(()) => {
                rename_err = None;
                break;
            }
            Err(e) => {
                let is_sharing_violation = e.raw_os_error() == Some(32);
                if is_sharing_violation && attempt < 3 {
                    thread::sleep(Duration::from_millis(250));
                    rename_err = Some(e);
                } else {
                    rename_err = Some(e);
                    break;
                }
            }
        }
    }
    if let Some(e) = rename_err {
        let _ = fs::remove_file(&part_path);
        return Err(format!("Failed to finalize installer file: {}", e));
    }

    let _ = app.emit(
        "monolith-update-progress",
        UpdateProgressPayload {
            percent: 100,
            downloaded_bytes,
            total_bytes: total_bytes.max(downloaded_bytes),
        },
    );

    if let Ok(sender) = rpc_state.tx.lock() {
        let _ = sender.send(DiscordRpcCommand::Clear);
    }

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        let clean_path = file_path.to_string_lossy().replace('"', "");
        let cmd_line = format!(
            "\"ping 127.0.0.1 -n 3 >nul && start \"\" \"{}\"\"",
            clean_path
        );
        Command::new("cmd")
            .raw_arg("/C")
            .raw_arg(&cmd_line)
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .spawn()
            .map_err(|e| format!("Failed to launch installer: {}", e))?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        Command::new(&file_path)
            .spawn()
            .map_err(|e| format!("Failed to launch installer: {}", e))?;
    }

    let app_for_exit = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(150));
        thread::spawn(|| {
            thread::sleep(Duration::from_millis(500));
            std::process::exit(0);
        });
        app_for_exit.exit(0);
    });

    Ok(())
}

fn tray_labels(
    locale: &str,
) -> (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
) {
    match locale.trim().to_ascii_lowercase().as_str() {
        "ru" => (
            "Открыть ECHOLITH",
            "Мини-плеер",
            "Пауза / Воспроизведение",
            "Следующий трек",
            "Выход",
        ),
        "uk" => (
            "Відкрити ECHOLITH",
            "Міні-плеєр",
            "Пауза / Відтворення",
            "Наступний трек",
            "Вихід",
        ),
        _ => (
            "Open ECHOLITH",
            "Mini Player",
            "Play / Pause",
            "Next Track",
            "Quit",
        ),
    }
}

fn build_tray_menu(app: &AppHandle, locale: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let (open_lbl, mini_lbl, toggle_lbl, next_lbl, quit_lbl) = tray_labels(locale);
    let open_item = MenuItem::with_id(app, "open", open_lbl, true, None::<&str>)?;
    let mini_item = MenuItem::with_id(app, "mini-player", mini_lbl, true, None::<&str>)?;
    let toggle_play_item =
        MenuItem::with_id(app, "toggle-play", toggle_lbl, true, None::<&str>)?;
    let next_item = MenuItem::with_id(app, "next", next_lbl, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", quit_lbl, true, None::<&str>)?;
    Menu::with_items(
        app,
        &[
            &open_item,
            &mini_item,
            &toggle_play_item,
            &next_item,
            &separator,
            &quit_item,
        ],
    )
}

#[tauri::command]
async fn set_tray_locale(app: AppHandle, locale: String) -> Result<(), String> {
    if let Some(tray) = app.tray_by_id("monolith-tray") {
        let menu = build_tray_menu(&app, locale.as_str())
            .map_err(|e| format!("Failed to build tray menu: {}", e))?;
        tray.set_menu(Some(menu))
            .map_err(|e| format!("Failed to update tray menu: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn set_desktop_now_playing_title(
    app: AppHandle,
    window_title: String,
    tray_tooltip: String,
) -> Result<(), String> {
    let clean_title: String = {
        let trimmed = window_title.trim();
        if trimmed.is_empty() {
            "ECHOLITH".to_string()
        } else {
            trimmed.chars().take(120).collect()
        }
    };
    let clean_tooltip: String = {
        let trimmed = tray_tooltip.trim();
        if trimmed.is_empty() {
            "ECHOLITH".to_string()
        } else {
            trimmed.chars().take(120).collect()
        }
    };

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(&clean_title);
    }
    if let Some(tray) = app.tray_by_id("monolith-tray") {
        let _ = tray.set_tooltip(Some(&clean_tooltip));
    }
    Ok(())
}

#[tauri::command]
async fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("Blocked non-HTTP(S) external URL".to_string());
    }
    app.opener()
        .open_url(trimmed, None::<&str>)
        .map_err(|e| format!("Failed to open external URL: {}", e))
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn dispatch_tray_action(app: &AppHandle, action: &str) {
    let _ = app.emit_to("main", "monolith-tray-action", action);
}

fn emit_mini_visibility(app: &AppHandle, visible: bool) {
    let _ = app.emit_to("main", "monolith-mini-visibility", visible);
    if app.get_webview_window("mini").is_some() {
        let _ = app.emit_to("mini", "monolith-mini-visibility", visible);
    }
}

fn push_state_to_mini_window(app: &AppHandle, payload: &serde_json::Value) {
    if let Some(mini) = app.get_webview_window("mini") {
        if mini.is_visible().unwrap_or(false) {
            let _ = app.emit_to("mini", "monolith-mini-state", payload.clone());
        }
    }
}

fn push_cached_mini_state(app: &AppHandle) {
    let cached = app
        .try_state::<MiniPlayerState>()
        .and_then(|st| st.last_mini_state.lock().ok().and_then(|guard| guard.clone()));
    if let Some(payload) = cached {
        push_state_to_mini_window(app, &payload);
    }
}

fn toggle_mini_player_window(app: &AppHandle) -> Result<(), String> {
    if let Some(mini) = app.get_webview_window("mini") {
        if mini.is_visible().unwrap_or(false) {
            let _ = mini.hide();
            emit_mini_visibility(app, false);
        } else {
            let _ = mini.unminimize();
            let _ = mini.show();
            let _ = mini.set_focus();
            emit_mini_visibility(app, true);
            push_cached_mini_state(app);
            dispatch_tray_action(app, "request_state");
        }
        return Ok(());
    }

    let mini_url = WebviewUrl::External(
        "https://echolith.web.app/?mini=1"
            .parse()
            .map_err(|e| format!("Invalid mini-player URL: {}", e))?,
    );

    let mini = WebviewWindowBuilder::new(app, "mini", mini_url)
        .title("ECHOLITH Mini")
        .inner_size(368.0, 136.0)
        .background_color(tauri::window::Color(9, 9, 13, 255))
        .additional_browser_args(WEBVIEW2_GPU_ARGS)
        .decorations(false)
        .always_on_top(true)
        .resizable(false)
        .skip_taskbar(true)
        .visible(false)
        .focused(true)
        .build()
        .map_err(|e| format!("Failed to create mini-player window: {}", e))?;

    configure_native_webview2(&mini);

    let mini_handle = mini.clone();
    let app_handle = app.clone();
    mini.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = mini_handle.hide();
            emit_mini_visibility(&app_handle, false);
        }
    });

    let _ = mini.show();
    let _ = mini.set_focus();
    emit_mini_visibility(app, true);
    push_cached_mini_state(app);
    dispatch_tray_action(app, "request_state");
    Ok(())
}

#[tauri::command]
async fn toggle_mini_player(app: AppHandle) -> Result<(), String> {
    toggle_mini_player_window(&app)
}

#[tauri::command]
async fn broadcast_mini_state(
    app: AppHandle,
    mini_state: State<'_, MiniPlayerState>,
    payload: serde_json::Value,
) -> Result<(), String> {
    {
        if let Ok(mut guard) = mini_state.last_mini_state.lock() {
            *guard = Some(payload.clone());
        }
    }
    push_state_to_mini_window(&app, &payload);
    Ok(())
}

#[tauri::command]
async fn get_mini_state(
    mini_state: State<'_, MiniPlayerState>,
) -> Result<Option<serde_json::Value>, String> {
    let cached = {
        mini_state
            .last_mini_state
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
    };
    Ok(cached)
}

#[tauri::command]
async fn mini_player_action(app: AppHandle, action: String) -> Result<(), String> {
    match action.as_str() {
        "show_main" => {
            show_main_window(&app);
        }
        "close_mini" => {
            if let Some(mini) = app.get_webview_window("mini") {
                let _ = mini.hide();
            }
            emit_mini_visibility(&app, false);
        }
        "toggle_play" | "next" | "prev" | "toggle_like" | "request_state"
        | "request_mini_state" => {
            dispatch_tray_action(&app, action.as_str());
        }
        _ => {}
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .manage(spawn_discord_rpc_worker())
        .manage(MiniPlayerState {
            last_mini_state: Mutex::new(None),
        })
        .manage(MainWindowStateStore {
            snapshot: Mutex::new(None),
            last_flushed: Mutex::new(Instant::now()),
        });

    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }));

        let play_pause_sc = Shortcut::new(None, Code::MediaPlayPause);
        let next_sc = Shortcut::new(None, Code::MediaTrackNext);
        let prev_sc = Shortcut::new(None, Code::MediaTrackPrevious);
        let like_sc = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyL);

        builder = builder.plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if shortcut == &play_pause_sc {
                            dispatch_tray_action(app, "toggle_play");
                        } else if shortcut == &next_sc {
                            dispatch_tray_action(app, "next");
                        } else if shortcut == &prev_sc {
                            dispatch_tray_action(app, "prev");
                        } else if shortcut == &like_sc {
                            dispatch_tray_action(app, "toggle_like");
                        }
                    }
                })
                .build(),
        );
    }

    builder
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            update_discord_rpc,
            clear_discord_rpc,
            download_and_install_update,
            toggle_mini_player,
            broadcast_mini_state,
            get_mini_state,
            mini_player_action,
            set_tray_locale,
            set_desktop_now_playing_title,
            open_external_url
        ])
        .setup(|app| {
            if let Some(main_win) = app.get_webview_window("main") {
                configure_native_webview2(&main_win);
                restore_main_window_state(app.handle(), &main_win);
            }
            #[cfg(desktop)]
            {
                let _ = app
                    .global_shortcut()
                    .register(Shortcut::new(None, Code::MediaPlayPause));
                let _ = app
                    .global_shortcut()
                    .register(Shortcut::new(None, Code::MediaTrackNext));
                let _ = app
                    .global_shortcut()
                    .register(Shortcut::new(None, Code::MediaTrackPrevious));
                let _ = app.global_shortcut().register(Shortcut::new(
                    Some(Modifiers::CONTROL | Modifiers::ALT),
                    Code::KeyL,
                ));
            }

            let menu = build_tray_menu(app.handle(), "ru")?;

            let mut tray_builder = TrayIconBuilder::with_id("monolith-tray")
                .menu(&menu)
                .tooltip("ECHOLITH")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main_window(app),
                    "mini-player" => {
                        let app_handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = toggle_mini_player_window(&app_handle);
                        });
                    }
                    "toggle-play" => dispatch_tray_action(app, "toggle-play"),
                    "next" => dispatch_tray_action(app, "next"),
                    "quit" => {
                        if let Some(main_win) = app.get_webview_window("main") {
                            record_main_window_state(app, &main_win, true);
                        }
                        if let Some(rpc) = app.try_state::<DiscordRpcState>() {
                            if let Ok(sender) = rpc.tx.lock() {
                                let _ = sender.send(DiscordRpcCommand::Clear);
                            }
                        }
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if let Some(main_win) = window.app_handle().get_webview_window("main") {
                        record_main_window_state(window.app_handle(), &main_win, false);
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    if let Some(main_win) = window.app_handle().get_webview_window("main") {
                        record_main_window_state(window.app_handle(), &main_win, true);
                    }
                    api.prevent_close();
                    let _ = window.hide();
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
