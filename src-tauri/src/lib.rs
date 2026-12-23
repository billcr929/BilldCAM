// The native shell. All of BilldCAM's logic lives in the TypeScript app;
// this opens the window, reads and writes the files the user picks in the
// open and save dialogs (jobs, G-code and bit libraries), lists the installed fonts,
// keeps the autosave copies, and passes on what an AI asks for.

mod ai;
mod autosave;
mod fonts;
mod fusion;

use autosave::{write_whole, Autosave, LeftCopy};
use std::fs;
use std::io;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager, State};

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

/// How long an AI waits for the window to do what it asked.
const AI_WAIT: Duration = Duration::from_secs(120);

/// AI control for this window. Off until the user turns it on, and off again at every start.
#[derive(Default)]
struct AiControl {
    link: Mutex<Option<ai::Link>>,
    calls: Arc<Mutex<Calls>>,
}

/// What an AI asked for and the window hasn't answered yet.
#[derive(Default)]
struct Calls {
    last: u64,
    waiting: HashMap<u64, mpsc::Sender<serde_json::Value>>,
}

/// Start taking instructions from AI apps on this computer. Returns this program's path, for setting them up.
#[tauri::command(async)]
fn ai_start(app: tauri::AppHandle, control: State<'_, AiControl>) -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut link = control.link.lock().map_err(|e| e.to_string())?;
    if link.is_none() {
        let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join(ai::FOLDER);
        let calls = control.calls.clone();
        *link = Some(ai::Link::start(&dir, move |tool, args| {
            let (send, answer) = mpsc::channel();
            let id = {
                let Ok(mut c) = calls.lock() else { return ai::refusal("BilldCAM had a problem") };
                c.last += 1;
                let id = c.last;
                c.waiting.insert(id, send);
                id
            };
            let sent = app.emit("ai-call", serde_json::json!({ "id": id, "tool": tool, "args": args }));
            let got = sent.ok().and_then(|()| answer.recv_timeout(AI_WAIT).ok());
            if let Ok(mut c) = calls.lock() {
                c.waiting.remove(&id);
            }
            got.unwrap_or_else(|| ai::refusal("BilldCAM didn't answer in time. Read the design before trying again."))
        })?);
    }
    Ok(exe.display().to_string())
}

#[tauri::command(async)]
fn ai_stop(control: State<'_, AiControl>) -> Result<(), String> {
    control.link.lock().map_err(|e| e.to_string())?.take();
    Ok(())
}

/// The window's answer to an `ai-call`.
#[tauri::command]
fn ai_reply(control: State<'_, AiControl>, id: u64, answer: serde_json::Value) {
    if let Some(waiting) = control.calls.lock().ok().and_then(|mut c| c.waiting.remove(&id)) {
        let _ = waiting.send(answer);
    }
}

/// Runs in place of the app when an AI app starts this program with `--mcp`.
pub fn mcp() {
    ai::run();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(fonts::KnownFonts::default())
        .manage(AiControl::default())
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
            write_text_file,
            read_text_file,
            read_binary_file,
            autosave_write,
            autosave_clear,
            autosave_left,
            autosave_discard,
            sent_file,
            install_fusion_addin,
            ai_start,
            ai_stop,
            ai_reply,
            fonts::list_fonts,
            fonts::read_font
        ])
        .run(tauri::generate_context!())
        .expect("error while running BilldCAM");
}
