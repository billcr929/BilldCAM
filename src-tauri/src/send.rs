// Sends a bug report to Bill's website, when the user presses Send. The one
// address it can go to is fixed here.

use std::time::Duration;

pub const REPORTS: &str = "https://ibilldthis.com/wp-json/billdcam/v1/report";

/// Send it, and only return Ok once the website says it has it. `email` is percent-encoded.
pub fn send(url: &str, report: &[u8], email: &str) -> Result<(), String> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(url.starts_with("https:"))
        // Its own reasons for refusing are read below.
        .http_status_as_error(false)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_global(Some(Duration::from_secs(180)))
        .tls_config(TlsConfig::builder().provider(TlsProvider::NativeTls).root_certs(RootCerts::PlatformVerifier).build())
        .build()
        .into();
    let answer = agent
        .post(url)
        .header("content-type", "application/zip")
        .header("x-billdcam-email", email)
        .send(report)
        .map_err(|e| format!("Not sent: {e}"))?;
    let status = answer.status().as_u16();
    let said: serde_json::Value = answer
        .into_body()
        .into_with_config()
        .limit(100_000)
        .read_to_string()
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if status == 200 && said["ok"] == true {
        return Ok(());
    }
    // Only our own receiver's words are shown; a page put up by the web host is not.
    Err(match said["message"].as_str().filter(|_| said["code"] == "billdcam_report") {
        Some(why) => format!("Not sent: {why}"),
        None => format!("Not sent: the website didn’t take it ({status})"),
    })
}
