// Hide the extra console window on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Started by an AI app, not by the user: no window, just the connection.
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        return billdcam_lib::mcp();
    }
    billdcam_lib::run()
}
