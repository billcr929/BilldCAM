// The native shell. All of BilldCAM's logic lives in the TypeScript app;
// this only opens the window. File access and other native features are
// added here as later stages need them.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running BilldCAM");
}
