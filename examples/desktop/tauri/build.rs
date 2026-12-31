fn main() {
    println!("cargo:rerun-if-changed=../ui");
    let manifest = tauri_build::AppManifest::new().commands(&[
        "connect",
        "refresh_models",
        "generate",
        "cancel",
        "disconnect",
        "force_quit",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("Failed to prepare the Tauri example.");
}
