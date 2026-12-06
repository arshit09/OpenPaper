//! OpenPaper.exe: a native window around the local OpenPaper editor.
//!
//! The window opens on a small splash page, makes sure the server is running (starting the bundled
//! `node\node.exe server\cli.js serve` when it isn't), then loads the editor from it. Closing the window
//! hides it to the tray so agents connected over MCP keep working; Quit in the tray stops everything.
//! It checks for a newer release at launch and every few hours (see update.rs).
//!
//! The window has no Windows title bar: the splash and the editor draw their own, with the window buttons and the
//! update button. An older editor (from a server that was already running) can't, so it gets the Windows one back.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod notify;
mod update;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, AtomicU8, Ordering};
use std::sync::Mutex;

use openpaper_common as common;
use tauri::ipc::CapabilityBuilder;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

const MAIN: &str = "main";

/// Port of the server the editor was loaded from; 0 until it's known.
static SERVER_PORT: AtomicU16 = AtomicU16::new(0);
static SHOWN: AtomicBool = AtomicBool::new(false);
/// The window is in the tray or minimized, and the editor was told it isn't on screen.
static BACKGROUND: AtomicBool = AtomicBool::new(false);
/// The editor draws the title bar (the window has no Windows one).
static CUSTOM_FRAME: AtomicBool = AtomicBool::new(true);
/// Last told to the editor, which shows Restore instead of Maximize then.
static MAXIMIZED: AtomicBool = AtomicBool::new(false);
/// The server port whose editor may use the title bar's commands.
static EDITOR_ALLOWED: AtomicU16 = AtomicU16::new(0);

/// Server start-up, which runs alongside the window opening rather than after it.
const STARTING: u8 = 1;
const READY: u8 = 2;
const FAILED: u8 = 3;
static PHASE: AtomicU8 = AtomicU8::new(0);
static FAILURE: Mutex<String> = Mutex::new(String::new());
static SPLASH_LOADS: AtomicU32 = AtomicU32::new(0);

/// Folder holding node\ and server\: next to the exe in an install, or OPENPAPER_DESKTOP_RUNTIME when developing.
fn runtime_dir() -> Option<PathBuf> {
    let dir = match std::env::var_os("OPENPAPER_DESKTOP_RUNTIME") {
        Some(dir) => PathBuf::from(dir),
        None => std::env::current_exe().ok()?.parent()?.to_path_buf(),
    };
    common::node_exe(&dir).exists().then_some(dir)
}

fn main() {
    tauri::Builder::default()
        // First, so a second launch hands its arguments to the running app and exits.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if args.iter().any(|a| a == "--quit") {
                quit(app);
            } else {
                show(app);
                update::check_soon();
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                // Whether there's a Windows title bar is for the editor to say, not the last session.
                .with_state_flags(StateFlags::all() & !StateFlags::VISIBLE & !StateFlags::DECORATIONS)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![download_update, restart_to_update])
        .setup(|app| {
            // `--quit` with nothing running to quit.
            if std::env::args().any(|a| a == "--quit") {
                app.handle().exit(0);
                return Ok(());
            }
            start_server(app.handle().clone());
            build_tray(app.handle())?;
            build_window(app.handle())?;
            update::spawn(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
                if let Some(webview) = window.app_handle().get_webview_window(MAIN) {
                    set_background(&webview, true);
                }
            }
            // Minimizing, maximizing and restoring all resize the window.
            WindowEvent::Resized(_) => {
                if let Some(webview) = window.app_handle().get_webview_window(MAIN) {
                    let hidden = webview.is_minimized().unwrap_or(false) || !webview.is_visible().unwrap_or(true);
                    set_background(&webview, hidden);
                    let maximized = webview.is_maximized().unwrap_or(false);
                    if !hidden && MAXIMIZED.swap(maximized, Ordering::SeqCst) != maximized {
                        tell_editor(&webview);
                    }
                }
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("OpenPaper failed to start");
}

fn build_window(app: &AppHandle) -> tauri::Result<()> {
    let background = if common::system_prefers_dark() { Color(17, 17, 17, 255) } else { Color(255, 255, 255, 255) };
    let opener = app.clone();
    let links = app.clone();
    let window = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("OpenPaper")
        .inner_size(1280.0, 820.0)
        .min_inner_size(960.0, 600.0)
        .center()
        .visible(false)
        // The pages draw the title bar. Windows still gives the window its shadow, edges to resize it by and,
        // on Windows 11, rounded corners.
        .decorations(false)
        .shadow(true)
        .background_color(background)
        // Before the editor's own scripts run, so its first frame already has the title bar. tell_editor fills
        // in the rest once the page has loaded.
        .initialization_script(format!(
            "window.__openpaperDesktop={};",
            serde_json::json!({ "version": update::CURRENT, "titleBar": true, "maximized": false, "update": null })
        ))
        // Let the editor receive dropped files and images itself.
        .disable_drag_drop_handler()
        .on_page_load(|window, payload| {
            if payload.event() != PageLoadEvent::Finished {
                return;
            }
            if !SHOWN.swap(true, Ordering::SeqCst) {
                let _ = window.show();
                let _ = window.set_focus();
            }
            if is_splash(payload.url()) {
                let first = SPLASH_LOADS.fetch_add(1, Ordering::SeqCst) == 0;
                match PHASE.load(Ordering::SeqCst) {
                    // The server was ready before the window was.
                    READY => open_editor(&window),
                    // The start failed before the page could show why.
                    FAILED if first => show_failure(&window),
                    // "Try again" reloaded the page.
                    FAILED => start_server(window.app_handle().clone()),
                    // Still starting: it opens the editor when done.
                    _ => {}
                }
            } else if is_editor(payload.url()) {
                tell_editor(&window);
            }
        })
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(if title.trim().is_empty() { "OpenPaper" } else { &title });
        })
        // The editor and this app's own pages stay in the window; everything else opens in the browser.
        .on_navigation(move |url| {
            // Editors from before the title bar ask for the update this way.
            if is_editor(url) && url.path() == update::UPDATE_PATH {
                update::install(&links);
                return false;
            }
            if is_splash(url) || is_editor(url) || matches!(url.scheme(), "about" | "blob" | "data") {
                return true;
            }
            open_external(&links, url);
            false
        })
        .on_new_window(move |url, _features| {
            open_external(&opener, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    tune_webview(&window);
    Ok(())
}

fn is_splash(url: &Url) -> bool {
    url.host_str() == Some("tauri.localhost") || url.scheme() == "tauri"
}

fn is_editor(url: &Url) -> bool {
    let port = SERVER_PORT.load(Ordering::SeqCst);
    port != 0 && matches!(url.host_str(), Some("127.0.0.1" | "localhost")) && url.port() == Some(port)
}

fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

/// Make the window behave like an app rather than a browser tab: no reload, find, print, zoom or
/// devtools keys, and no status bar. Editing keys (copy, paste, undo...) are unaffected.
fn tune_webview(window: &WebviewWindow) {
    #[cfg(windows)]
    let _ = window.with_webview(|webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        use windows_core::Interface;
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let Ok(settings) = core.Settings() else { return };
        let _ = settings.SetIsStatusBarEnabled(false);
        if let Ok(settings) = settings.cast::<ICoreWebView2Settings3>() {
            let _ = settings.SetAreBrowserAcceleratorKeysEnabled(false);
        }
    });
}

/// In the tray or minimized, the editor isn't on screen. WebView2 can't tell on its own (the window is
/// only hidden), so the editor would keep animating, laying out and holding its memory as if it were.
/// Marked invisible, the page reports itself hidden (animations, timers and the canvas go idle) and
/// WebView2 trims what it holds. Agents keep working: the editor stays connected.
fn set_background(window: &WebviewWindow, background: bool) {
    if BACKGROUND.swap(background, Ordering::SeqCst) == background {
        return;
    }
    #[cfg(windows)]
    let _ = window.with_webview(move |webview| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
        };
        use windows_core::Interface;
        let controller = webview.controller();
        let _ = controller.SetIsVisible(!background);
        let Ok(core) = controller.CoreWebView2() else { return };
        if let Ok(core) = core.cast::<ICoreWebView2_19>() {
            let level = if background { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
            let _ = core.SetMemoryUsageTargetLevel(level);
        }
    });
}

/// Find or start the server, then load the editor. Runs at launch, and again from the splash's "Try again".
fn start_server(app: AppHandle) {
    if PHASE.swap(STARTING, Ordering::SeqCst) == STARTING {
        return;
    }
    std::thread::spawn(move || {
        let result = match runtime_dir() {
            Some(dir) => common::ensure_server(&common::node_exe(&dir), &common::server_cli(&dir)),
            None => common::find_running()
                .map(|(port, _)| port)
                .ok_or_else(|| "OpenPaper's files are missing next to OpenPaper.exe. Reinstall OpenPaper.".to_string()),
        };
        match result {
            Ok(port) => {
                SERVER_PORT.store(port, Ordering::SeqCst);
                // Decided before READY: the splash opens the editor too, once it's set (open_editor applies it).
                let custom = common::health(port).is_some_and(|h| h.title_bar) && allow_editor(&app, port).is_ok();
                CUSTOM_FRAME.store(custom, Ordering::SeqCst);
                PHASE.store(READY, Ordering::SeqCst);
                if let Some(window) = app.get_webview_window(MAIN) {
                    open_editor(&window);
                }
            }
            Err(message) => {
                *FAILURE.lock().unwrap() = message;
                PHASE.store(FAILED, Ordering::SeqCst);
                // Before the splash has loaded, its first load shows the message instead.
                if SPLASH_LOADS.load(Ordering::SeqCst) > 0 {
                    if let Some(window) = app.get_webview_window(MAIN) {
                        show_failure(&window);
                    }
                }
            }
        }
    });
}

/// Let the editor served on `port` use its title bar: move, minimize, maximize and close the window, and update
/// OpenPaper. It gets nothing else: no other window command, and no other origin.
fn allow_editor(app: &AppHandle, port: u16) -> tauri::Result<()> {
    if EDITOR_ALLOWED.load(Ordering::SeqCst) == port {
        return Ok(());
    }
    app.add_capability(
        CapabilityBuilder::new(format!("editor-{port}"))
            .remote(format!("http://127.0.0.1:{port}"))
            .local(false)
            .window(MAIN)
            .permission("core:window:allow-start-dragging")
            .permission("core:window:allow-internal-toggle-maximize")
            .permission("core:window:allow-minimize")
            .permission("core:window:allow-toggle-maximize")
            .permission("core:window:allow-close")
            .permission("allow-download-update")
            .permission("allow-restart-to-update"),
    )?;
    EDITOR_ALLOWED.store(port, Ordering::SeqCst);
    Ok(())
}

/// Hand the editor what it shows in the title bar: this app's version, whether the window is maximized, and any
/// update. Runs on every editor load, and when any of them changes.
fn tell_editor(window: &WebviewWindow) {
    if !window.url().is_ok_and(|url| is_editor(&url)) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    MAXIMIZED.store(maximized, Ordering::SeqCst);
    let info = serde_json::json!({
        "version": update::CURRENT,
        "titleBar": CUSTOM_FRAME.load(Ordering::SeqCst),
        "maximized": maximized,
        "update": update::editor_info(),
    });
    let _ = window.eval(format!("window.__openpaperDesktop={info};window.dispatchEvent(new Event('openpaper-desktop'))"));
}

/// The title bar's Update button.
#[tauri::command]
fn download_update(app: AppHandle) {
    update::download(&app);
}

/// The title bar's Restart to update button.
#[tauri::command]
fn restart_to_update(app: AppHandle) {
    update::install(&app);
}

/// Load the editor, giving the window Windows' title bar back first when this editor doesn't draw its own. Here, not
/// in start_server: a server that was already running is found before the window exists.
fn open_editor(window: &WebviewWindow) {
    let _ = window.set_decorations(!CUSTOM_FRAME.load(Ordering::SeqCst));
    let port = SERVER_PORT.load(Ordering::SeqCst);
    if let Ok(url) = Url::parse(&format!("http://127.0.0.1:{port}/")) {
        let _ = window.navigate(url);
    }
}

fn show_failure(window: &WebviewWindow) {
    let message = serde_json::to_string(&*FAILURE.lock().unwrap()).unwrap_or_default();
    let _ = window.eval(format!("window.showError && window.showError({message})"));
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        set_background(&window, false);
        let _ = window.set_focus();
    }
}

/// Quit the app and stop the server it runs. A server from somewhere else (a git clone, say) keeps running.
fn quit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.hide();
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(dir) = runtime_dir() {
            common::request_stop_in(&dir);
        }
        app.exit(0);
    });
}

/// Open, then Update to version x (or how that's going) when there's a newer one, then Quit.
fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let open = MenuItem::with_id(app, "open", "Open OpenPaper", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit OpenPaper", true, None::<&str>)?;
    match update::tray_item() {
        Some((label, enabled)) => {
            let update_item = MenuItem::with_id(app, "update", label, enabled, None::<&str>)?;
            Menu::with_items(app, &[&open, &update_item, &separator, &quit_item])
        }
        None => Menu::with_items(app, &[&open, &separator, &quit_item]),
    }
}

fn tray_tooltip() -> String {
    match update::available_version() {
        Some(version) => format!("OpenPaper (version {version} is available)"),
        None => "OpenPaper".to_string(),
    }
}

fn refresh_tray(app: &AppHandle) {
    let Some(tray) = app.tray_by_id("main") else { return };
    if let Ok(menu) = tray_menu(app) {
        let _ = tray.set_menu(Some(menu));
    }
    let _ = tray.set_tooltip(Some(tray_tooltip()));
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip(tray_tooltip())
        .menu(&tray_menu(app)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            "update" => update::install(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}
