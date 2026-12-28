// Bug reports: a picture of BilldCAM's own window, sending one when the user
// presses Send (send.rs), and GitHub's new issue page in the user's browser.

use crate::issue::{is_new_issue, SUPPORT};
use crate::send::{send, REPORTS};

/// Send a report. It comes as it is, with the user's email address, if they gave one, percent-encoded in a header.
#[tauri::command(async)]
pub fn send_report(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(report) = request.body() else { return Err("Not sent: nothing to send".into()) };
    let email = request.headers().get("email").and_then(|e| e.to_str().ok()).unwrap_or_default();
    send(REPORTS, report, email)
}

#[tauri::command(async)]
pub fn open_issue(url: String) -> Result<(), String> {
    if !is_new_issue(&url) {
        return Err("Could not open that page".into());
    }
    open::that_detached(url).map_err(|e| format!("Could not open your browser: {e}"))
}

#[tauri::command(async)]
pub fn open_support() -> Result<(), String> {
    if !SUPPORT.starts_with("https://") {
        return Err("There is no support page yet".into());
    }
    open::that_detached(SUPPORT).map_err(|e| format!("Could not open your browser: {e}"))
}

/// What BilldCAM's window shows, as a PNG. Never the rest of the screen.
#[cfg(windows)]
#[tauri::command(async)]
pub fn capture_window(window: tauri::WebviewWindow) -> Result<tauri::ipc::Response, String> {
    use std::{sync::mpsc, time::Duration};
    let (send, taken) = mpsc::channel();
    // WebView2 only answers on the window's own thread; this one waits.
    window
        .with_webview(move |webview| {
            let failed = send.clone();
            if let Err(e) = windows_only::capture(&webview.controller(), move |png| drop(send.send(png))) {
                let _ = failed.send(Err(e));
            }
        })
        .map_err(|e| e.to_string())?;
    taken
        .recv_timeout(Duration::from_secs(10))
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
#[tauri::command]
pub fn capture_window() -> Result<tauri::ipc::Response, String> {
    Err("Only on Windows".into())
}

#[cfg(windows)]
mod windows_only {
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller, COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG},
    };
    use windows::{
        core::{Error, Result},
        Win32::{
            Foundation::E_OUTOFMEMORY,
            System::Com::{IStream, STREAM_SEEK_END, STREAM_SEEK_SET},
            UI::Shell::SHCreateMemStream,
        },
    };

    pub fn capture(controller: &ICoreWebView2Controller, done: impl FnOnce(Result<Vec<u8>>) + 'static) -> Result<()> {
        // SAFETY: called on the thread the webview belongs to; the handler keeps its own hold on the stream.
        unsafe {
            let stream = SHCreateMemStream(None).ok_or_else(|| Error::from(E_OUTOFMEMORY))?;
            let png = stream.clone();
            let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                done(result.and_then(|()| read(&png)));
                Ok(())
            }));
            controller.CoreWebView2()?.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &stream, &handler)
        }
    }

    fn read(stream: &IStream) -> Result<Vec<u8>> {
        let mut size = 0u64;
        // SAFETY: Read is given the buffer's own length, and only what it filled is kept.
        unsafe {
            stream.Seek(0, STREAM_SEEK_END, Some(&mut size))?;
            stream.Seek(0, STREAM_SEEK_SET, None)?;
            let mut out = vec![0u8; size as usize];
            let mut at = 0;
            while at < out.len() {
                let mut got = 0u32;
                let left = &mut out[at..];
                stream.Read(left.as_mut_ptr().cast(), left.len().min(1 << 20) as u32, Some(&mut got)).ok()?;
                if got == 0 {
                    break;
                }
                at += got as usize;
            }
            out.truncate(at);
            Ok(out)
        }
    }
}
