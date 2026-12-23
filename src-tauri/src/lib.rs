// The native shell. All of BilldCAM's logic lives in the TypeScript app;
// this opens the window and reads and writes the files the user picks in the
// open and save dialogs (jobs and G-code).

use std::fs;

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

/// Read a G-code file the user chose. Older programs write comments in other
/// alphabets than UTF-8; those letters come out as marks, the code is unharmed.
#[tauri::command]
fn read_gcode_file(path: String) -> Result<String, String> {
    fs::read(&path)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .map_err(|e| format!("Could not open {path}: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![write_text_file, read_text_file, read_gcode_file])
        .run(tauri::generate_context!())
        .expect("error while running BilldCAM");
}
