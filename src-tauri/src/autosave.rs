// Autosave copies, kept in BilldCAM's own folder and never next to the user's
// jobs. Each running window has one copy, named after its session, and holds a
// lock on `<session>.lock` for as long as it runs. Windows lets go of that lock
// however the program ends, so a copy whose lock is free was left behind by a
// crash, a power cut or a close without saving.

use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const COPY: &str = "json";
const LOCK: &str = "lock";
/// Lock files with no copy are swept up only when this old, so a window that is just starting is left alone.
const SWEEP_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

pub struct Autosave {
    dir: PathBuf,
    id: String,
    _lock: File,
}

/// A copy left behind by a session that is no longer running.
#[derive(serde::Serialize, Debug)]
pub struct LeftCopy {
    pub id: String,
    /// When it was written, in ms since 1970.
    pub modified: u64,
    pub text: String,
}

/// Write the whole file or change nothing: a crash part way leaves the old file as it was.
pub fn write_whole(path: &Path, contents: impl AsRef<[u8]>) -> io::Result<()> {
    // Follow a shortcut link to the real file instead of replacing the link.
    let path = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?.to_os_string();
    name.push(format!(".{}.tmp", process::id()));
    let tmp = path.with_file_name(name);
    let written = File::create(&tmp).and_then(|mut f| {
        f.write_all(contents.as_ref())?;
        f.sync_all()
    });
    let done = written.and_then(|()| fs::rename(&tmp, &path));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit() || b == b'-')
}

fn remove_if_there(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

impl Autosave {
    /// Start a session in `dir` and lock it.
    pub fn start(dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
        let id = format!("{now}-{}", process::id());
        let lock = OpenOptions::new().write(true).create_new(true).open(dir.join(format!("{id}.{LOCK}")))?;
        lock.lock()?;
        Ok(Self { dir: dir.to_path_buf(), id, _lock: lock })
    }

    fn file(&self, id: &str, ext: &str) -> PathBuf {
        self.dir.join(format!("{id}.{ext}"))
    }

    /// Whether the session is still running. If that can't be told, say yes, so its copy is left alone.
    fn is_running(&self, id: &str) -> bool {
        if id == self.id {
            return true;
        }
        match File::open(self.file(id, LOCK)) {
            Ok(f) => match f.try_lock() {
                Ok(()) => false,
                Err(TryLockError::WouldBlock | TryLockError::Error(_)) => true,
            },
            Err(e) => e.kind() != io::ErrorKind::NotFound,
        }
    }

    /// Replace this session's copy.
    pub fn write(&self, contents: &str) -> io::Result<()> {
        write_whole(&self.file(&self.id, COPY), contents)
    }

    /// Remove this session's copy: the job is saved, or the user let it go.
    pub fn clear(&self) -> io::Result<()> {
        remove_if_there(&self.file(&self.id, COPY))
    }

    /// Copies left behind, newest first.
    pub fn left(&self) -> io::Result<Vec<LeftCopy>> {
        let mut out = Vec::new();
        for entry in fs::read_dir(&self.dir)?.flatten() {
            let path = entry.path();
            let (Some(id), Some(ext)) = (path.file_stem().and_then(|s| s.to_str()), path.extension().and_then(|s| s.to_str())) else {
                continue;
            };
            if !is_id(id) || (ext != COPY && ext != LOCK) || self.is_running(id) {
                continue;
            }
            let Ok(modified) = entry.metadata().and_then(|m| m.modified()) else { continue };
            if ext == LOCK {
                let old = modified.elapsed().is_ok_and(|age| age > SWEEP_AFTER);
                if old && !self.file(id, COPY).exists() {
                    let _ = fs::remove_file(&path);
                }
                continue;
            }
            let bytes = fs::read(&path)?;
            out.push(LeftCopy {
                id: id.to_string(),
                modified: modified.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64,
                text: String::from_utf8_lossy(&bytes).into_owned(),
            });
        }
        out.sort_by(|a, b| b.modified.cmp(&a.modified));
        Ok(out)
    }

    /// Delete a copy that was left behind. Refuses one that belongs to a running window.
    pub fn discard(&self, id: &str) -> io::Result<()> {
        if !is_id(id) || self.is_running(id) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        remove_if_there(&self.file(id, COPY))?;
        let _ = fs::remove_file(self.file(id, LOCK));
        Ok(())
    }
}
