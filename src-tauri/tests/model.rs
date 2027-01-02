// The model file on a real disk: only the exact file is ever kept.

#[path = "../src/model.rs"]
mod model;

use model::{fetch, Models, Wanted, CUTOUT};
use std::fs;
use std::io::{self, Read};

// "hello world"
const HELLO: Wanted = Wanted { name: "hello.onnx", url: "", bytes: 11, sha256: "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9" };

fn models(name: &str) -> Models {
    let dir = std::env::temp_dir().join(format!("billdcam-model-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    Models::new(dir)
}
fn left(m: &Models) -> usize {
    fs::read_dir(&m.dir).unwrap().count()
}

#[test]
fn keeps_the_right_file() {
    let m = models("right");
    assert!(!m.has(&HELLO));
    let mut seen = 0;
    assert_eq!(m.take(&HELLO, m.begin(), &b"hello world"[..], |n| seen = n), Ok(true));
    assert_eq!(seen, 11);
    assert!(m.has(&HELLO));
    assert_eq!(left(&m), 1);
    // Taking it again replaces it.
    assert_eq!(m.take(&HELLO, m.begin(), &b"hello world"[..], |_| ()), Ok(true));
    fs::remove_dir_all(&m.dir).unwrap();
}

#[test]
fn throws_away_anything_else() {
    let m = models("wrong");
    for bad in ["hello", "hello wurld", "hello world and more"] {
        assert!(m.take(&HELLO, m.begin(), bad.as_bytes(), |_| ()).is_err());
        assert!(!m.has(&HELLO));
        assert_eq!(left(&m), 0);
    }
    struct Broken;
    impl Read for Broken {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::ErrorKind::ConnectionReset.into())
        }
    }
    assert!(m.take(&HELLO, m.begin(), (&b"hello"[..]).chain(Broken), |_| ()).unwrap_err().contains("stopped"));
    assert_eq!(left(&m), 0);
    fs::remove_dir_all(&m.dir).unwrap();
}

#[test]
fn stops_when_cancelled() {
    let m = models("cancel");
    struct Slow<'a>(&'a Models, bool);
    impl Read for Slow<'_> {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            if self.1 {
                self.0.cancel();
            }
            self.1 = true;
            b[0] = b'h';
            Ok(1)
        }
    }
    assert_eq!(m.take(&HELLO, m.begin(), Slow(&m, false), |_| ()), Ok(false));
    assert_eq!(left(&m), 0);
    fs::remove_dir_all(&m.dir).unwrap();
}

/// Needs the internet: `cargo test --test model -- --ignored`
#[test]
#[ignore]
fn downloads_the_real_one() {
    let m = models("real");
    assert_eq!(m.take(&CUTOUT, m.begin(), fetch(&CUTOUT).unwrap(), |_| ()), Ok(true));
    assert!(m.has(&CUTOUT));
    fs::remove_dir_all(&m.dir).unwrap();
}
