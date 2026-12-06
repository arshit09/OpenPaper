//! Updates. At launch and every few hours, read the release manifest Setup installs from. When it names a newer
//! version than this app, say so in the editor's title bar and the tray menu, and, while the window is in the tray,
//! with a Windows notification (once per version).
//!
//! Updating takes two steps. Download fetches that release's Setup and its zip into %TEMP%, each checked against the
//! manifest, while OpenPaper keeps running. Restart runs that Setup with `--update --archive <zip>`: it closes this
//! app, swaps the files in and opens the new version. A finished download outlives the app, so the next launch offers
//! the restart straight away. The title bar takes the steps one at a time; the tray, the notification and the notice
//! in editors from before the title bar take both at once.
//!
//! The editor hears about an update through `window.__openpaperDesktop` (see main.rs) and asks for a step with the
//! `download_update` or `restart_to_update` command. Older editors navigate to UPDATE_PATH instead, which the window
//! cancels and hands to `install`.

use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use openpaper_common as common;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_opener::OpenerExt;

pub const CURRENT: &str = env!("CARGO_PKG_VERSION");
/// Editors from before the title bar navigate here to update; the window cancels that navigation.
pub const UPDATE_PATH: &str = "/desktop/update";

/// Give the server and the editor a moment to open before the first check.
const FIRST_CHECK: Duration = Duration::from_secs(10);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// After a failed check (offline, say), try again sooner.
const RETRY: Duration = Duration::from_secs(60 * 60);
/// Opening OpenPaper again while it runs checks too, unless the last check is this recent.
const RECENT: Duration = Duration::from_secs(60 * 60);
/// How often a download in progress tells the editor how far it got.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

const OFFLINE: &str = "Couldn't download the update. Check your internet connection and try again.";
const DAMAGED: &str = "The update was damaged on the way (its checksum doesn't match). Try again.";

#[derive(Deserialize)]
struct Manifest {
    version: String,
    /// The release's zip, which Setup unpacks.
    url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    sha256: String,
    /// That release's Setup, which performs the update. A manifest without one (0.4.0 and older) means the
    /// OpenPaper-Setup.exe next to it, unchecked.
    #[serde(default)]
    setup: Option<Download>,
}

#[derive(Deserialize, Clone, Default)]
struct Download {
    url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    sha256: String,
}

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Available,
    Downloading,
    /// Downloaded and checked: restarting applies it.
    Ready,
    /// Setup is running.
    Installing,
    Failed,
}

#[derive(Clone)]
struct Update {
    version: String,
    /// Its release notes.
    notes: String,
    phase: Phase,
    /// Bytes downloaded so far, of `setup.size + package.size`.
    done: u64,
    error: Option<String>,
    /// Run Setup as soon as the download is done.
    then_install: bool,
    setup: Download,
    package: Download,
}

impl Update {
    fn total(&self) -> u64 {
        self.setup.size + self.package.size
    }
}

static AVAILABLE: Mutex<Option<Update>> = Mutex::new(None);
static LAST_CHECK: Mutex<Option<SystemTime>> = Mutex::new(None);
static WAKE: OnceLock<Sender<()>> = OnceLock::new();

/// Check at launch, then every few hours while the app runs.
pub fn spawn(app: AppHandle) {
    let (wake, woken) = mpsc::channel();
    let _ = WAKE.set(wake);
    std::thread::spawn(move || run(app, woken));
}

/// OpenPaper was opened again: check now, unless a check ran in the last hour.
pub fn check_soon() {
    if let Some(wake) = WAKE.get() {
        let _ = wake.send(());
    }
}

fn run(app: AppHandle, woken: Receiver<()>) {
    let mut next = SystemTime::now() + FIRST_CHECK;
    loop {
        // Wall-clock time, looked at every few minutes, so the hours a PC spends asleep count toward the next check.
        let wait = next.duration_since(SystemTime::now()).unwrap_or_default();
        match woken.recv_timeout(wait.min(Duration::from_secs(300))) {
            Ok(()) => {
                let last = *LAST_CHECK.lock().unwrap();
                if last.and_then(|t| t.elapsed().ok()).is_some_and(|age| age < RECENT) {
                    continue;
                }
            }
            Err(RecvTimeoutError::Timeout) if SystemTime::now() < next => continue,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
        next = SystemTime::now() + if check(&app).is_ok() { EVERY } else { RETRY };
    }
}

/// No overall timeout: a 50 MB download on a slow line takes a while. A stalled one gives up after a minute.
fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("OpenPaper/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

fn get(url: &str) -> Result<Vec<u8>, String> {
    tauri::async_runtime::block_on(async {
        let res = client()?
            .get(url)
            .header("Cache-Control", "no-cache")
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !res.status().is_success() {
            return Err(format!("{url} answered {}", res.status()));
        }
        res.bytes().await.map(|b| b.to_vec()).map_err(|e| e.to_string())
    })
}

fn check(app: &AppHandle) -> Result<(), String> {
    let url = common::manifest_url();
    let base = Url::parse(&url).map_err(|e| e.to_string())?;
    let manifest: Manifest = serde_json::from_slice(&get(&url)?).map_err(|e| e.to_string())?;
    *LAST_CHECK.lock().unwrap() = Some(SystemTime::now());
    if !common::is_newer(&manifest.version, CURRENT) {
        // Up to date, maybe just updated: what was downloaded for it is done with.
        clear_downloads(None);
        return Ok(());
    }
    // It names a folder in %TEMP%.
    if !manifest.version.chars().all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c)) {
        return Err(format!("The release manifest names an odd version: {}", manifest.version));
    }
    if AVAILABLE.lock().unwrap().as_ref().is_some_and(|u| u.version == manifest.version || busy(u.phase)) {
        // Already known, or busy with it: nothing new to say.
        return Ok(());
    }
    let mut setup = manifest.setup.unwrap_or_else(|| Download { url: "OpenPaper-Setup.exe".into(), ..Default::default() });
    setup.url = base.join(&setup.url).map_err(|e| e.to_string())?.to_string();
    let package = Download { url: base.join(&manifest.url).map_err(|e| e.to_string())?.to_string(), size: manifest.size, sha256: manifest.sha256 };
    clear_downloads(Some(&manifest.version));
    let mut update = Update {
        notes: format!("{}/tag/v{}", common::RELEASES_URL, manifest.version),
        version: manifest.version,
        phase: Phase::Available,
        done: 0,
        error: None,
        then_install: false,
        setup,
        package,
    };
    // Downloaded before OpenPaper last closed: it only needs the restart.
    if downloaded(&update) {
        update.phase = Phase::Ready;
        update.done = update.total();
    }
    {
        let mut slot = AVAILABLE.lock().unwrap();
        if slot.as_ref().is_some_and(|u| busy(u.phase)) {
            return Ok(());
        }
        *slot = Some(update);
    }
    refresh(app);
    notify_if_away(app);
    Ok(())
}

fn busy(phase: Phase) -> bool {
    matches!(phase, Phase::Downloading | Phase::Installing)
}

/// What the editor is told about a newer version, if there is one.
pub fn editor_info() -> serde_json::Value {
    let slot = AVAILABLE.lock().unwrap();
    let Some(update) = slot.as_ref() else { return serde_json::Value::Null };
    let phase = match update.phase {
        Phase::Available => "available",
        Phase::Downloading => "downloading",
        Phase::Ready => "ready",
        Phase::Installing => "installing",
        Phase::Failed => "failed",
    };
    // All that editors from before the title bar understand: their Update button does both steps at once.
    let state = match update.phase {
        Phase::Downloading | Phase::Installing => "starting",
        Phase::Failed => "failed",
        Phase::Available | Phase::Ready => "available",
    };
    serde_json::json!({
        "version": update.version,
        "notes": update.notes,
        "state": state,
        "phase": phase,
        "done": update.done,
        "total": update.total(),
        "error": update.error,
    })
}

/// The tray's update item, when there's a newer version: its label and whether it can be clicked now.
pub fn tray_item() -> Option<(String, bool)> {
    let slot = AVAILABLE.lock().unwrap();
    let update = slot.as_ref()?;
    Some(match update.phase {
        Phase::Available | Phase::Failed => (format!("Update to version {}", update.version), true),
        Phase::Downloading => (format!("Downloading version {}…", update.version), false),
        Phase::Ready => ("Restart to update".to_string(), true),
        Phase::Installing => ("Updating…".to_string(), false),
    })
}

/// The newer version, for the tray's tooltip.
pub fn available_version() -> Option<String> {
    AVAILABLE.lock().unwrap().as_ref().map(|u| u.version.clone())
}

/// Bring the tray menu and the editor up to date.
fn refresh(app: &AppHandle) {
    crate::refresh_tray(app);
    if let Some(window) = app.get_webview_window(crate::MAIN) {
        crate::tell_editor(&window);
    }
}

/// In the tray or minimized, the title bar isn't on screen: show a Windows notification instead, once per version
/// (remembered across launches, so it doesn't come back every few hours).
fn notify_if_away(app: &AppHandle) {
    if !crate::BACKGROUND.load(Ordering::SeqCst) {
        return;
    }
    let Some(update) = AVAILABLE.lock().unwrap().clone() else { return };
    let Some(dir) = app.path().app_local_data_dir().ok() else { return };
    let seen = dir.join("update.json");
    let notified = fs::read_to_string(&seen)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|info| info.get("notified")?.as_str().map(str::to_string));
    if notified.as_deref() == Some(update.version.as_str()) {
        return;
    }
    #[cfg(windows)]
    if crate::notify::show(app, &dir, &update.version, &update.notes).is_ok() {
        let _ = fs::create_dir_all(&dir);
        let _ = fs::write(&seen, serde_json::json!({ "notified": update.version }).to_string());
    }
}

/// The install this app runs from, when Setup made it: the only kind Setup can update in place.
fn install_dir() -> Option<PathBuf> {
    if std::env::var_os("OPENPAPER_DESKTOP_RUNTIME").is_some() {
        return None;
    }
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let installed = common::node_exe(&dir).is_file() && common::server_cli(&dir).is_file() && dir.join(common::UNINSTALL_EXE).is_file();
    installed.then_some(dir)
}

/// The title bar's Update button: download the newer version in the background, then offer the restart.
pub fn download(app: &AppHandle) {
    begin(app, false);
}

/// Restart to update: run the downloaded Setup, downloading it first when that hasn't happened yet. The tray menu,
/// the notification and older editors' notice come here directly.
pub fn install(app: &AppHandle) {
    begin(app, true);
}

fn begin(app: &AppHandle, install: bool) {
    let Some(install_dir) = install_dir() else {
        // Not an install Setup can update (a development build, say): show the release instead.
        if let Some(update) = AVAILABLE.lock().unwrap().as_ref() {
            let _ = app.opener().open_url(&update.notes, None::<&str>);
        }
        return;
    };
    let update = {
        let mut slot = AVAILABLE.lock().unwrap();
        let Some(update) = slot.as_mut() else { return };
        match update.phase {
            Phase::Installing => return,
            Phase::Downloading => {
                update.then_install |= install;
                return;
            }
            Phase::Ready if !install => return,
            Phase::Ready => update.phase = Phase::Installing,
            Phase::Available | Phase::Failed => {
                update.phase = Phase::Downloading;
                update.then_install = install;
                update.done = 0;
                update.error = None;
            }
        }
        update.clone()
    };
    let app = app.clone();
    // Off this thread: it can be the window's, the tray's or the notification's.
    std::thread::spawn(move || {
        refresh(&app);
        if update.phase == Phase::Downloading {
            let outcome = fetch_all(&app, &update);
            let (install_now, failed_install) = {
                let mut slot = AVAILABLE.lock().unwrap();
                let Some(current) = slot.as_mut().filter(|u| u.version == update.version) else { return };
                match outcome {
                    Ok(()) => {
                        current.done = current.total();
                        current.phase = if current.then_install { Phase::Installing } else { Phase::Ready };
                    }
                    Err(error) => {
                        current.phase = Phase::Failed;
                        current.error = Some(error);
                    }
                }
                (current.phase == Phase::Installing, current.phase == Phase::Failed && current.then_install)
            };
            // Asked for from the tray or the notification, the window may be hidden: bring it up to show why.
            if failed_install {
                crate::show(&app);
            }
            refresh(&app);
            if !install_now {
                return;
            }
        }
        let outcome = run_setup(&update.version, &install_dir);
        // Setup closes this app once it's ready to swap the files in, so still being here means it stopped first
        // (cancelled, or failed): offer the restart again, or the download if Setup used up the files.
        let ready = downloaded(&update);
        let mut slot = AVAILABLE.lock().unwrap();
        if let Some(current) = slot.as_mut().filter(|u| u.version == update.version) {
            match outcome {
                Ok(()) => current.phase = if ready { Phase::Ready } else { Phase::Available },
                Err(error) => {
                    current.phase = Phase::Failed;
                    current.error = Some(error);
                }
            }
            if current.phase != Phase::Ready {
                current.done = 0;
            }
        }
        let failed = slot.as_ref().is_some_and(|u| u.phase == Phase::Failed);
        drop(slot);
        if failed {
            crate::show(&app);
        }
        refresh(&app);
    });
}

/// Where a version's download goes: %TEMP%\OpenPaper-Update\<version>.
fn downloads_dir() -> PathBuf {
    std::env::temp_dir().join("OpenPaper-Update")
}

fn setup_path(version: &str) -> PathBuf {
    downloads_dir().join(version).join("OpenPaper-Setup.exe")
}

fn package_path(version: &str) -> PathBuf {
    downloads_dir().join(version).join(format!("OpenPaper-{version}-windows-x64.zip"))
}

/// Delete the downloads of every version but `keep`.
fn clear_downloads(keep: Option<&str>) {
    let Ok(entries) = fs::read_dir(downloads_dir()) else { return };
    for entry in entries.flatten() {
        if keep.is_some_and(|v| entry.file_name().to_string_lossy() == v) {
            continue;
        }
        let _ = fs::remove_dir_all(entry.path());
    }
    let _ = fs::remove_dir(downloads_dir()); // only when empty
}

/// Both files are there and match the manifest. A file the manifest gives no checksum for never does.
fn downloaded(update: &Update) -> bool {
    verified(&setup_path(&update.version), &update.setup) && verified(&package_path(&update.version), &update.package)
}

fn verified(path: &Path, expected: &Download) -> bool {
    if expected.sha256.trim().is_empty() {
        return false;
    }
    let Ok(file) = File::open(path) else { return false };
    if expected.size != 0 && file.metadata().map(|m| m.len()).ok() != Some(expected.size) {
        return false;
    }
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut hasher = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    loop {
        match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => hasher.update(&buffer[..n]),
            Err(_) => return false,
        }
    }
    hex(&hasher.finalize()).eq_ignore_ascii_case(expected.sha256.trim())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Download Setup, then the zip, skipping either when it's already there and checked. Beside them goes the
/// manifest entry the zip was checked against, which Setup installs from without looking online again.
fn fetch_all(app: &AppHandle, update: &Update) -> Result<(), String> {
    let folder = downloads_dir().join(&update.version);
    fs::create_dir_all(&folder).map_err(|e| format!("Couldn't save the update: {e}"))?;
    let mut offset = 0;
    for (expected, path) in [(&update.setup, setup_path(&update.version)), (&update.package, package_path(&update.version))] {
        if !verified(&path, expected) {
            fetch(app, expected, &path, offset)?;
        }
        offset += expected.size;
        set_progress(app, offset);
    }
    let release = serde_json::json!({
        "version": update.version,
        "url": update.package.url,
        "size": update.package.size,
        "sha256": update.package.sha256,
    });
    fs::write(folder.join("release.json"), release.to_string()).map_err(|e| format!("Couldn't save the update: {e}"))
}

fn fetch(app: &AppHandle, expected: &Download, to: &Path, offset: u64) -> Result<(), String> {
    let partial = to.with_extension("part");
    let outcome = tauri::async_runtime::block_on(async {
        let mut res = client()?.get(&expected.url).send().await.map_err(|_| OFFLINE.to_string())?;
        if !res.status().is_success() {
            return Err(format!("Couldn't download the update (the server answered {}). Try again later.", res.status()));
        }
        let save = |e: std::io::Error| format!("Couldn't save the update: {e}");
        let mut file = BufWriter::new(File::create(&partial).map_err(save)?);
        let mut hasher = Sha256::new();
        let mut done = 0u64;
        let mut last = Instant::now();
        while let Some(chunk) = res.chunk().await.map_err(|_| OFFLINE.to_string())? {
            file.write_all(&chunk).map_err(save)?;
            hasher.update(&chunk);
            done += chunk.len() as u64;
            if last.elapsed() >= PROGRESS_EVERY {
                set_progress(app, offset + done);
                last = Instant::now();
            }
        }
        file.flush().map_err(save)?;
        drop(file);
        let wrong_size = expected.size != 0 && done != expected.size;
        let wrong_hash = !expected.sha256.trim().is_empty() && !hex(&hasher.finalize()).eq_ignore_ascii_case(expected.sha256.trim());
        if wrong_size || wrong_hash {
            return Err(DAMAGED.to_string());
        }
        fs::rename(&partial, to).map_err(save)
    });
    if outcome.is_err() {
        let _ = fs::remove_file(&partial);
    }
    outcome
}

/// How far the download got, for the title bar.
fn set_progress(app: &AppHandle, done: u64) {
    if let Some(update) = AVAILABLE.lock().unwrap().as_mut().filter(|u| u.phase == Phase::Downloading) {
        update.done = done;
    }
    if let Some(window) = app.get_webview_window(crate::MAIN) {
        crate::tell_editor(&window);
    }
}

/// Run the downloaded Setup on the downloaded zip, and wait for it to finish.
fn run_setup(version: &str, install: &Path) -> Result<(), String> {
    // Not in this app's working folder, which is the install (the shortcuts start it there): Setup, and the
    // browser processes it starts, would keep that folder open, and Windows can't move a folder that's in use.
    let mut setup = Command::new(setup_path(version))
        .arg("--update")
        .arg("--dir")
        .arg(install)
        .arg("--archive")
        .arg(package_path(version))
        .current_dir(std::env::temp_dir())
        .spawn()
        .map_err(|e| format!("Couldn't start the update: {e}"))?;
    let _ = setup.wait();
    Ok(())
}
