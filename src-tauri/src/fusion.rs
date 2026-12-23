// Puts the Fusion add-in where Fusion looks for add-ins. Uses only the
// standard library, so its tests run without building the app:
//   rustc --test --edition 2021 src-tauri/src/fusion.rs -o fusion-test && ./fusion-test

use std::fs;
use std::path::{Path, PathBuf};

macro_rules! addin_files {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_bytes!(concat!("../../fusion-addin/BilldCAM/", $name)))),*]
    };
}

/// Every file of the add-in, carried inside the app so it always matches this version.
const FILES: &[(&str, &[u8])] = addin_files![
    "BilldCAM.py",
    "BilldCAM.manifest",
    "AddInIcon.svg",
    "resources/16x16.svg",
    "resources/32x32.svg",
];

/// The folder Fusion loads add-ins from, inside the user's roaming app data.
/// Its name has changed over the years; Autodesk's reference gives all three.
fn addins_folder(app_data: &Path) -> Result<PathBuf, String> {
    let autodesk = app_data.join("Autodesk");
    for name in ["Autodesk Fusion 360", "Autodesk Fusion"] {
        if autodesk.join(name).is_dir() {
            return Ok(autodesk.join(name).join("API").join("AddIns"));
        }
    }
    if autodesk.join("FusionAddins").is_dir() {
        return Ok(autodesk.join("FusionAddins"));
    }
    Err("Fusion wasn’t found on this computer. Open Fusion once, then try again.".into())
}

/// A path as a JSON string.
fn quoted(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{text}\"")
}

/// Copy the add-in in, replacing an older copy, and tell it where this app is.
/// Returns the folder it went into.
pub fn install(app_data: &Path, app: &Path) -> Result<PathBuf, String> {
    let folder = addins_folder(app_data)?.join("BilldCAM");
    let write = |name: &str, bytes: &[u8]| {
        let path = folder.join(name);
        path.parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|()| fs::write(&path, bytes))
            .map_err(|e| format!("Could not save {}: {e}", path.display()))
    };
    for (name, bytes) in FILES {
        write(name, bytes)?;
    }
    write("app.json", format!("{{\"app\": {}}}\n", quoted(app)).as_bytes())?;
    Ok(folder)
}

/// The file the add-in started the app with, if it did.
pub fn sent_file(args: impl Iterator<Item = String>) -> Option<String> {
    args.skip(1).find(|a| a.to_lowercase().ends_with(".billdparts"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("billdcam-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn says_when_there_is_no_fusion() {
        let dir = temp("none");
        assert!(install(&dir, Path::new("x")).unwrap_err().contains("wasn’t found"));
        assert!(!dir.join("Autodesk").exists());
    }

    #[test]
    fn installs_and_replaces() {
        let dir = temp("some");
        fs::create_dir_all(dir.join("Autodesk/Autodesk Fusion 360")).unwrap();
        fs::create_dir_all(dir.join("Autodesk/FusionAddins")).unwrap();
        let to = install(&dir, Path::new(r"C:\Users\A B\BilldCAM\billdcam.exe")).unwrap();
        assert_eq!(to, dir.join("Autodesk/Autodesk Fusion 360/API/AddIns/BilldCAM"));
        fs::write(to.join("BilldCAM.py"), "old").unwrap();
        install(&dir, Path::new(r"C:\Users\A B\BilldCAM\billdcam.exe")).unwrap();
        for (name, bytes) in FILES {
            assert_eq!(&fs::read(to.join(name)).unwrap(), bytes);
        }
        assert_eq!(fs::read_to_string(to.join("app.json")).unwrap(), "{\"app\": \"C:\\\\Users\\\\A B\\\\BilldCAM\\\\billdcam.exe\"}\n");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn finds_the_sent_file() {
        let args = |a: &[&str]| sent_file(a.iter().map(|s| s.to_string()).collect::<Vec<_>>().into_iter());
        assert_eq!(args(&["billdcam.exe", r"C:\T\Box.billdparts"]).as_deref(), Some(r"C:\T\Box.billdparts"));
        assert_eq!(args(&["x.billdparts"]), None);
        assert_eq!(args(&["billdcam.exe", "job.billd"]), None);
    }
}
