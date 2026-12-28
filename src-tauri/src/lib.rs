// The native shell. All of BilldCAM's logic lives in the TypeScript app;
// this opens the window, reads and writes the files the user picks in the
// open and save dialogs, and no others (files.rs), lists the installed fonts,
// keeps the autosave copies, fetches the background remover when asked, and
// passes on what an AI asks for.

mod ai;
mod autosave;
mod dialogs;
mod files;
mod fonts;
mod fusion;
mod issue;
mod model;
mod report;
mod send;

use autosave::{write_whole, Autosave, LeftCopy};
use files::Picked;
use model::{Models, CUTOUT};
use std::fs;
use std::io;
use std::collections::HashMap;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;
use tauri::{ipc::Channel, Emitter, Manager, State};

/// Write a text file where the user chose to save it.
#[tauri::command]
fn write_text_file(files: State<'_, Picked>, path: String, contents: String) -> Result<(), String> {
    write_whole(&files.to_write(&path)?, &contents).map_err(|e| format!("Could not save {path}: {e}"))
}

/// Write a file that isn't text where the user chose to save it. The bytes come
/// as they are, with the path percent-encoded in a header.
#[tauri::command(async)]
fn write_binary_file(files: State<'_, Picked>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(contents) = request.body() else { return Err("Could not save: nothing to write".into()) };
    let path = request.headers().get("path").ok_or("Could not save: no name")?;
    let path = percent_encoding::percent_decode(path.as_bytes()).decode_utf8().map_err(|e| e.to_string())?;
    write_whole(&files.to_write(&path)?, contents).map_err(|e| format!("Could not save {path}: {e}"))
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
fn model_add(files: State<'_, Picked>, models: State<'_, Models>, path: String) -> Result<bool, String> {
    let file = fs::File::open(files.to_read(&path)?).map_err(|e| format!("Could not open {path}: {e}"))?;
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
        .manage(Picked::default())
        .manage(AiControl::default())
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
            dialogs::ask_open,
            dialogs::ask_save,
            dialogs::ask_folder,
            write_text_file,
            write_binary_file,
            report::capture_window,
            report::open_issue,
            report::open_support,
            report::send_report,
            read_text_file,
            read_binary_file,
            read_gcode_file,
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
            ai_start,
            ai_stop,
            ai_reply,
            fonts::list_fonts,
            fonts::read_font
        ])
        .run(tauri::generate_context!())
        .expect("error while running BilldCAM");
}
