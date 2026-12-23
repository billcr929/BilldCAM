// The open and save dialogs. What the user picks goes on the list in files.rs.

use std::path::{Path, PathBuf};

use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder, FilePath};

use crate::files::Picked;

#[derive(serde::Deserialize)]
pub struct Filter {
    name: String,
    extensions: Vec<String>,
}

fn dialog(window: &WebviewWindow, filters: &[Filter]) -> FileDialogBuilder<tauri::Wry> {
    let mut d = window.dialog().file().set_parent(window);
    for f in filters {
        d = d.add_filter(&f.name, &f.extensions.iter().map(String::as_str).collect::<Vec<_>>());
    }
    d
}

/// A picked path, and the same as text for the page to name it by.
fn picked(path: FilePath) -> Result<(PathBuf, String), String> {
    let path = path.into_path().map_err(|e| e.to_string())?;
    let text = path.to_str().ok_or("BilldCAM can’t use that name. Rename it and try again.")?.to_owned();
    Ok((path, text))
}

// These wait for the user, so they run off the main thread.

/// Ask for files to open. Empty if the user cancelled.
#[tauri::command(async)]
pub fn ask_open(window: WebviewWindow, files: State<'_, Picked>, filters: Vec<Filter>, multiple: bool) -> Result<Vec<String>, String> {
    let d = dialog(&window, &filters);
    let chosen = if multiple { d.blocking_pick_files().unwrap_or_default() } else { d.blocking_pick_file().into_iter().collect() };
    let chosen = chosen.into_iter().map(picked).collect::<Result<Vec<_>, _>>()?;
    Ok(chosen
        .into_iter()
        .map(|(path, text)| {
            files.opened(&path);
            text
        })
        .collect())
}

/// Ask where to save a file. `suggested` is a name, or a whole path to start from.
#[tauri::command(async)]
pub fn ask_save(window: WebviewWindow, files: State<'_, Picked>, suggested: String, filters: Vec<Filter>) -> Result<Option<String>, String> {
    let mut d = dialog(&window, &filters);
    let suggested = Path::new(&suggested);
    if let Some(dir) = suggested.parent().filter(|dir| dir.is_dir()) {
        d = d.set_directory(dir);
    }
    if let Some(name) = suggested.file_name() {
        d = d.set_file_name(name.to_string_lossy());
    }
    let Some(chosen) = d.blocking_save_file() else { return Ok(None) };
    let (path, text) = picked(chosen)?;
    files.saving(&path);
    Ok(Some(text))
}

/// Ask for a folder to put several G-code files in.
#[tauri::command(async)]
pub fn ask_folder(window: WebviewWindow, files: State<'_, Picked>, title: String) -> Result<Option<String>, String> {
    let Some(chosen) = dialog(&window, &[]).set_title(title).blocking_pick_folder() else { return Ok(None) };
    let (path, text) = picked(chosen)?;
    files.folder(&path);
    Ok(Some(text))
}
