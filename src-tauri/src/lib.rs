// The native shell. All of BilldCAM's logic lives in the TypeScript app;
// this opens the window and reads and writes the files the user picks in the
// open and save dialogs (jobs and G-code).

mod fusion;

use std::fs;

use tauri::Manager;

/// Write a text file the user chose in a save dialog.
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    fs::write(&path, contents).map_err(|e| format!("Could not save {path}: {e}"))
}

/// Read a text file the user chose in an open dialog.
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Could not open {path}: {e}"))
}

/// The file the Fusion add-in opened the app with, if any.
#[tauri::command]
fn sent_file() -> Option<String> {
    fusion::sent_file(std::env::args())
}

/// Put the Fusion add-in into Fusion's add-ins folder, when the user asks for it.
#[tauri::command]
fn install_fusion_addin(app: tauri::AppHandle) -> Result<String, String> {
    let data = app.path().data_dir().map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    fusion::install(&data, &exe).map(|p| p.display().to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![write_text_file, read_text_file, sent_file, install_fusion_addin])
        .run(tauri::generate_context!())
        .expect("error while running BilldCAM");
}
