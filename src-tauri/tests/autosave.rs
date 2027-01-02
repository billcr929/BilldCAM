// Autosave copies on a real disk, with a real second process that is killed
// part way. Includes the module directly, so it runs without the app window.

#[path = "../src/autosave.rs"]
mod autosave;

use autosave::{write_whole, Autosave};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};

const CHILD_DIR: &str = "BILLDCAM_TEST_AUTOSAVE_DIR";

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("billdcam-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

/// Not a test of its own: the second BilldCAM, which autosaves and then hangs until it is killed.
#[test]
fn child_session() {
    let Ok(dir) = std::env::var(CHILD_DIR) else { return };
    let session = Autosave::start(dir.as_ref()).unwrap();
    session.write("work in progress").unwrap();
    println!("\nready");
    std::thread::sleep(std::time::Duration::from_secs(60));
    drop(session);
}

fn start_child(dir: &PathBuf) -> Child {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "child_session", "--nocapture"])
        .env(CHILD_DIR, dir)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let out = BufReader::new(child.stdout.take().unwrap());
    assert!(out.lines().map_while(Result::ok).any(|l| l == "ready"), "the second session did not start");
    child
}

#[test]
fn a_killed_session_leaves_its_copy_and_a_running_one_is_left_alone() {
    let dir = temp_dir("killed");
    let mut child = start_child(&dir);
    let me = Autosave::start(&dir).unwrap();

    // Still running: not offered, and can't be deleted.
    assert!(me.left().unwrap().is_empty());
    let copy = fs::read_dir(&dir).unwrap().flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|e| e == "json")).unwrap();
    let id = copy.file_stem().unwrap().to_str().unwrap().to_string();
    assert!(me.discard(&id).is_err());
    assert!(copy.exists());

    child.kill().unwrap();
    child.wait().unwrap();
    let left = me.left().unwrap();
    assert_eq!(left.len(), 1);
    assert_eq!((left[0].id.as_str(), left[0].text.as_str()), (id.as_str(), "work in progress"));
    assert!(left[0].modified > 0);

    me.discard(&id).unwrap();
    assert!(me.left().unwrap().is_empty());
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn clear_removes_only_this_sessions_copy() {
    let dir = temp_dir("clear");
    let old = Autosave::start(&dir).unwrap();
    old.write("old").unwrap();
    drop(old);
    let me = Autosave::start(&dir).unwrap();
    me.clear().unwrap();
    me.write("one").unwrap();
    me.write("two").unwrap();
    assert_eq!(me.left().unwrap().len(), 1, "its own copy is not offered back");
    me.clear().unwrap();
    assert_eq!(me.left().unwrap()[0].text, "old");
    assert!(me.discard("../old").is_err());
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn saving_replaces_the_whole_file_or_nothing() {
    let dir = temp_dir("whole");
    let job = dir.join("job.billd");
    write_whole(&job, "first").unwrap();
    write_whole(&job, "2").unwrap();
    assert_eq!(fs::read_to_string(&job).unwrap(), "2");
    // A save that fails leaves no part-written file behind.
    let taken = dir.join("taken.billd");
    fs::create_dir_all(taken.join("full")).unwrap();
    assert!(write_whole(&taken, "x").is_err());
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
    fs::remove_dir_all(&dir).unwrap();
}
