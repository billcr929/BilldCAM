// The background remover's model: one file the user can choose to download,
// kept in BilldCAM's own folder. This is the only thing BilldCAM ever fetches
// from the internet, and only when asked. The page can't say where from: the
// address is fixed here, and a file that isn't exactly the one we expect is
// thrown away.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use sha2::{Digest, Sha256};

/// One exact file.
pub struct Wanted {
    pub name: &'static str,
    pub url: &'static str,
    pub bytes: u64,
    pub sha256: &'static str,
}

/// BiRefNet lite, general use (MIT, see NOTICE), as published with rembg.
/// The page has the same size and hash in src/clean/model.ts.
pub const CUTOUT: Wanted = Wanted {
    name: "birefnet-general-lite.onnx",
    url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx",
    bytes: 224_005_088,
    sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
};

/// The model's folder, and which download is the current one.
pub struct Models {
    pub dir: PathBuf,
    turn: AtomicU32,
}

impl Models {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, turn: AtomicU32::new(0) }
    }

    pub fn path(&self, w: &Wanted) -> PathBuf {
        self.dir.join(w.name)
    }

    /// Whether the whole file is there. Its hash was checked before it got its name.
    pub fn has(&self, w: &Wanted) -> bool {
        fs::metadata(self.path(w)).is_ok_and(|m| m.len() == w.bytes)
    }

    /// Stop the download that is running, if any.
    pub fn cancel(&self) {
        self.turn.fetch_add(1, Ordering::SeqCst);
    }

    /// The next download is the current one. Call this before connecting, so a cancel counts from the start.
    pub fn begin(&self) -> u32 {
        self.turn.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// Copy the file in from `from`, checking it on the way. Nothing is left behind unless it is right.
    /// Returns false if it was cancelled.
    pub fn take(&self, w: &Wanted, turn: u32, mut from: impl Read, mut progress: impl FnMut(u64)) -> Result<bool, String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let part = self.dir.join(format!("{}.{}-{turn}.part", w.name, std::process::id()));
        let done = self.copy(w, turn, &mut from, &part, &mut progress);
        if matches!(done, Ok(true)) {
            return fs::rename(&part, self.path(w)).map(|()| true).map_err(|e| {
                let _ = fs::remove_file(&part);
                e.to_string()
            });
        }
        let _ = fs::remove_file(&part);
        done
    }

    fn copy(&self, w: &Wanted, turn: u32, from: &mut impl Read, part: &Path, progress: &mut impl FnMut(u64)) -> Result<bool, String> {
        let mut out = File::create(part).map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 1 << 18];
        let mut total = 0;
        let mut told = 0;
        loop {
            if self.turn.load(Ordering::SeqCst) != turn {
                return Ok(false);
            }
            let n = match from.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(format!("The download stopped: {e}")),
            };
            total += n as u64;
            if total > w.bytes {
                return Err("That isn’t the right file".into());
            }
            hash.update(&buffer[..n]);
            out.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
            if total - told >= 1 << 20 || total == w.bytes {
                told = total;
                progress(total);
            }
        }
        let got: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if total != w.bytes || got != w.sha256 {
            return Err(if total < w.bytes { "The file isn’t complete".into() } else { "That isn’t the right file".into() });
        }
        out.sync_all().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

/// Start fetching a file. Windows' own certificates and proxy settings are used.
pub fn fetch(w: &Wanted) -> Result<impl Read, String> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .tls_config(TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build())
        .build()
        .into();
    let answer = agent.get(w.url).call().map_err(|e| format!("Could not download: {e}"))?;
    Ok(answer.into_body().into_with_config().limit(w.bytes + 1).reader())
}
