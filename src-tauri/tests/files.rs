// Only files the user picked can be read or written. Includes the module
// directly, so it runs without the app window.

#[path = "../src/files.rs"]
mod files;

use files::Picked;
use std::fs;
use std::path::{Path, PathBuf};

fn path(parts: &[&str]) -> PathBuf {
    let root = if cfg!(windows) { r"C:\Users\A B" } else { "/home/a b" };
    parts.iter().fold(PathBuf::from(root), |p, part| p.join(part))
}

fn reads(p: &Picked, file: &Path) -> bool {
    p.to_read(file.to_str().unwrap()).is_ok()
}

fn writes(p: &Picked, file: &Path) -> bool {
    p.to_write(file.to_str().unwrap()).is_ok()
}

#[test]
fn nothing_until_something_is_picked() {
    let p = Picked::default();
    for file in [path(&["job.billd"]), path(&["job.tap"]), PathBuf::new()] {
        assert!(!reads(&p, &file) && !writes(&p, &file), "{file:?}");
    }
}

#[test]
fn an_opened_job_can_be_saved_again() {
    let p = Picked::default();
    p.opened(&path(&["Jobs", "sign.BILLD"]));
    assert!(reads(&p, &path(&["Jobs", "sign.BILLD"])));
    assert!(writes(&p, &path(&["Jobs", "sign.BILLD"])));
    assert!(!reads(&p, &path(&["Jobs", "other.billd"])));
    assert!(!writes(&p, &path(&["Jobs", "sign.tap"])));
}

#[test]
fn other_opened_files_are_never_written() {
    let p = Picked::default();
    for name in ["flower.svg", "bowl.stl", "library.tools", "box.billdparts", "bits.billdbits", "old.tap", "billd"] {
        p.opened(&path(&[name]));
        assert!(reads(&p, &path(&[name])), "{name}");
        assert!(!writes(&p, &path(&[name])), "{name}");
    }
}

#[test]
fn save_as_allows_that_name_every_time() {
    let p = Picked::default();
    p.saving(&path(&["Jobs", "sign.billd"]));
    for _ in 0..2 {
        assert!(writes(&p, &path(&["Jobs", "sign.billd"])));
    }
    assert!(!writes(&p, &path(&["Jobs", "sign 2.billd"])));
    assert!(!reads(&p, &path(&["Jobs", "sign.billd"])));
}

#[test]
fn a_folder_takes_gcode_files_and_nothing_else() {
    let p = Picked::default();
    p.folder(&path(&["Cuts"]));
    for name in ["sign 1 - 60° V-bit.tap", "sign.NC", "sign.ngc"] {
        assert!(writes(&p, &path(&["Cuts", name])), "{name}");
        assert!(!reads(&p, &path(&["Cuts", name])), "{name}");
    }
    for bad in ["sign.exe", "sign.billd", "sign", ".tap", "sign.exe:a.tap", "sign.tap.lnk"] {
        assert!(!writes(&p, &path(&["Cuts", bad])), "{bad}");
    }
    assert!(!writes(&p, &path(&["sign.tap"])));
    assert!(!writes(&p, &path(&["Cuts", "Deeper", "sign.tap"])));
    assert!(!writes(&p, &path(&["Cuts", "..", "sign.tap"])));
    assert!(!writes(&p, &path(&["Cuts", "..", "Cuts2", "sign.tap"])));
}

/// A new machine whose files can't go into a folder would fail only when someone cuts with two bits.
#[test]
fn a_folder_takes_every_machines_files() {
    let p = Picked::default();
    p.folder(&path(&["Cuts"]));
    let posts = fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/cam/post")).unwrap();
    let mut seen = 0;
    for post in posts.map(|e| e.unwrap().path()).filter(|f| f.extension().is_some_and(|e| e == "json")) {
        let post: serde_json::Value = serde_json::from_str(&fs::read_to_string(post).unwrap()).unwrap();
        let ending = post["fileExtension"].as_str().unwrap();
        assert!(writes(&p, &path(&["Cuts", &format!("sign.{ending}")])), "{ending}");
        seen += 1;
    }
    assert!(seen >= 4);
}
