// Which files the page may read and write: only those the user picked. The
// open and save dialogs are shown from here, not from the page, and what the
// user picks in them is noted before the page hears of it. Everything else the
// page asks for is refused.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

/// The app's own job files. Opening one also lets Save write it back.
const JOB: &str = "billd";
/// What may be written into a folder picked for G-code: every machine's own ending (src/cam/post), and common others.
const GCODE: [&str; 6] = ["tap", "nc", "ngc", "cnc", "gcode", "txt"];

#[derive(Default)]
struct Lists {
    read: HashSet<PathBuf>,
    write: HashSet<PathBuf>,
    folders: HashSet<PathBuf>,
}

/// What the user picked since the app started.
#[derive(Default)]
pub struct Picked(Mutex<Lists>);

fn has_ending(path: &Path, endings: &[&str]) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| endings.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

impl Picked {
    fn lists(&self) -> MutexGuard<'_, Lists> {
        // Each change is a single insert, so the lists are sound even after a panic elsewhere.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The user picked this file to open.
    pub fn opened(&self, path: &Path) {
        let mut lists = self.lists();
        lists.read.insert(path.to_path_buf());
        if has_ending(path, &[JOB]) {
            lists.write.insert(path.to_path_buf());
        }
    }

    /// The user picked this name to save under.
    pub fn saving(&self, path: &Path) {
        self.lists().write.insert(path.to_path_buf());
    }

    /// The user picked this folder for G-code files.
    pub fn folder(&self, path: &Path) {
        self.lists().folders.insert(path.to_path_buf());
    }

    /// The path, if it may be read.
    pub fn to_read(&self, path: &str) -> Result<PathBuf, String> {
        let file = PathBuf::from(path);
        if self.lists().read.contains(&file) {
            Ok(file)
        } else {
            Err(format!("Could not open {path}: pick it with Open first"))
        }
    }

    /// The path, if it may be written.
    pub fn to_write(&self, path: &str) -> Result<PathBuf, String> {
        let file = PathBuf::from(path);
        let lists = self.lists();
        if lists.write.contains(&file) || in_folder(&file, &lists.folders) {
            Ok(file)
        } else {
            Err(format!("Could not save {path}: pick where with Save as first"))
        }
    }
}

/// A G-code file right inside one of the folders.
fn in_folder(file: &Path, folders: &HashSet<PathBuf>) -> bool {
    // On Windows "a.exe:b.tap" names a hidden part of a.exe.
    let plain = file.file_name().and_then(|n| n.to_str()).is_some_and(|n| !n.contains(':'));
    plain && has_ending(file, &GCODE) && file.parent().is_some_and(|dir| folders.contains(dir))
}
