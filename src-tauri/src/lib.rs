// The native shell. All of BilldCAM's logic lives in the TypeScript app;
// this opens the window, reads and writes the files the user picks in the
// open and save dialogs (jobs, G-code and bit libraries), lists the installed fonts,
// keeps the autosave copies, and fetches the background remover when asked.

mod autosave;
mod fonts;
mod fusion;
mod model;

use autosave::{write_whole, Autosave, LeftCopy};
use model::{Models, CUTOUT};
use std::fs;
use std::io;
use std::path::Path;
use tauri::{ipc::Channel, Manager, State};

/// Write a text file the user chose in a save dialog.
#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    write_whole(Path::new(&path), &contents).map_err(|e| format!("Could not save {path}: {e}"))
}

/// Read a text file the user chose in an open dialog.
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("Could not open {path}: {e}"))
}

/// Read a file the user chose in an open dialog that may not be text (Fusion's zipped tool library).
#[tauri::command]
fn read_binary_file(path: String) -> Result<tauri::ipc::Response, String> {
    fs::read(&path)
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

// The background remover's model (see model.rs).

#[tauri::command]
fn model_ready(models: State<'_, Models>) -> bool {
    models.has(&CUTOUT)
}

/// Download it. False if the user cancelled.
#[tauri::command(async)]
fn model_download(models: State<'_, Models>, on_progress: Channel<u64>) -> Result<bool, String> {
    let turn = models.begin();
    models.take(&CUTOUT, turn, model::fetch(&CUTOUT)?, |n| {
        let _ = on_progress.send(n);
    })
}

/// Take a copy the user downloaded on another computer.
#[tauri::command(async)]
fn model_add(models: State<'_, Models>, path: String) -> Result<bool, String> {
    let file = fs::File::open(&path).map_err(|e| format!("Could not open {path}: {e}"))?;
    models.take(&CUTOUT, models.begin(), file, |_| ())
}

#[tauri::command]
fn model_cancel(models: State<'_, Models>) {
    models.cancel();
}

#[tauri::command(async)]
fn model_read(models: State<'_, Models>) -> Result<tauri::ipc::Response, String> {
    fs::read(models.path(&CUTOUT)).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(fonts::KnownFonts::default())
        .setup(|app| {
            let session = app
                .path()
                .app_local_data_dir()
                .map_err(|e| e.to_string())
                .and_then(|dir| Autosave::start(&dir.join("autosave")).map_err(|e| e.to_string()));
            app.manage(Session(session));
            app.manage(Models::new(app.path().app_local_data_dir()?.join("models")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            write_text_file,
            read_text_file,
            read_binary_file,
            autosave_write,
            autosave_clear,
            autosave_left,
            autosave_discard,
            sent_file,
            install_fusion_addin,
            model_ready,
            model_download,
            model_add,
            model_cancel,
            model_read,
            fonts::list_fonts,
            fonts::read_font
        ])
        .run(tauri::generate_context!())
        .expect("error while running BilldCAM");
}
