fn main() {
    let windows = tauri_build::WindowsAttributes::new().app_manifest(include_str!("../windows.manifest"));
    // The app's own commands, which the editor's title bar calls. Listed, they're allowed only where a capability
    // says so (main.rs gives them to the editor).
    let commands = tauri_build::AppManifest::new().commands(&["download_update", "restart_to_update"]);
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows).app_manifest(commands)).expect("tauri-build failed");
}
