// The native shell. All of BilldCAM's logic lives in the TypeScript app;
// this opens the window, reads and writes the files the user picks in the
// open and save dialogs, and no others (files.rs), lists the installed fonts, and
// keeps the autosave copies.

mod autosave;
mod dialogs;
mod files;
mod fonts;
mod fusion;

use autosave::{write_whole, Autosave, LeftCopy};
use files::Picked;
use std::fs;
use std::io;
use std::path::Path;
use tauri::{Manager, State};

/// Write a text file where the user chose to save it.
#[tauri::command]
fn write_text_file(files: State<'_, Picked>, path: String, contents: String) -> Result<(), String> {
    write_whole(&files.to_write(&path)?, &contents).map_err(|e| format!("Could not save {path}: {e}"))
}

/// Read a text file the user chose to open.
#[tauri::command]
fn read_text_file(files: State<'_, Picked>, path: String) -> Result<String, String> {
    fs::read_to_string(files.to_read(&path)?).map_err(|e| format!("Could not open {path}: {e}"))
}

/// Read a file the user chose to open that may not be text (Fusion's zipped tool library).
#[tauri::command]
fn read_binary_file(files: State<'_, Picked>, path: String) -> Result<tauri::ipc::Response, String> {
    fs::read(files.to_read(&path)?)
        .map(tauri::ipc::Response::new)
        .map_err(|e| format!("Could not open {path}: {e}"))
}

/// This window's autosave session, or why there is none.
struct Session(Result<Autosave, String>);

impl Session {
    fn run<T>(&self, f: impl FnOnce(&Autosave) -> io::Result<T>) -> Result<T, String> {
        f(self.0.as_ref().map_err(Clone::clone)?).map_err(|e| e.to_string())
    }
}

// These run off the main thread, so a slow disk never freezes the window.

#[tauri::command(async)]
fn autosave_write(session: State<'_, Session>, contents: String) -> Result<(), String> {
    session.run(|a| a.write(&contents))
}

#[tauri::command(async)]
fn autosave_clear(session: State<'_, Session>) -> Result<(), String> {
    session.run(Autosave::clear)
}

#[tauri::command(async)]
fn autosave_left(session: State<'_, Session>) -> Result<Vec<LeftCopy>, String> {
    session.run(Autosave::left)
}

#[tauri::command(async)]
fn autosave_discard(session: State<'_, Session>, id: String) -> Result<(), String> {
    session.run(|a| a.discard(&id))
}

/// The file the Fusion add-in opened the app with, if any.
#[tauri::command]
fn sent_file(files: State<'_, Picked>) -> Option<String> {
    let path = fusion::sent_file(std::env::args())?;
    files.opened(Path::new(&path));
    Some(path)
}

/// Put the Fusion add-in into Fusion's add-ins folder, when the user asks for it.
#[tauri::command]
fn install_fusion_addin(app: tauri::AppHandle) -> Result<String, String> {
    let data = app.path().data_dir().map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    fusion::install(&data, &exe).map(|p| p.display().to_string())
}

/// Read a G-code file the user chose. Older programs write comments in other
/// alphabets than UTF-8; those letters come out as marks, the code is unharmed.
#[tauri::command]
fn read_gcode_file(files: State<'_, Picked>, path: String) -> Result<String, String> {
    fs::read(files.to_read(&path)?)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .map_err(|e| format!("Could not open {path}: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(fonts::KnownFonts::default())
        .manage(Picked::default())
        .setup(|app| {
            let session = app
                .path()
                .app_local_data_dir()
                .map_err(|e| e.to_string())
                .and_then(|dir| Autosave::start(&dir.join("autosave")).map_err(|e| e.to_string()));
            app.manage(Session(session));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            dialogs::ask_open,
            dialogs::ask_save,
            dialogs::ask_folder,
            write_text_file,
            read_text_file,
            read_binary_file,
            read_gcode_file,
            autosave_write,
            autosave_clear,
            autosave_left,
            autosave_discard,
            sent_file,
            install_fusion_addin,
            fonts::list_fonts,
            fonts::read_font
        ])
        .run(tauri::generate_context!())
        .expect("error while running BilldCAM");
}
