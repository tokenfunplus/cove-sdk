mod session;
mod stream;

use serde_json::Value;
use session::{Reply, Request, Session};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{ipc::Channel, AppHandle, Emitter, Manager, RunEvent, Runtime, WindowEvent};

type SessionState<'a> = tauri::State<'a, Arc<Session>>;

#[tauri::command]
async fn connect(session: SessionState<'_>, operation_id: u64, code: String) -> Reply {
    session.submit(operation_id, Request::Connect(code)).await
}

#[tauri::command]
async fn refresh_models(session: SessionState<'_>, operation_id: u64) -> Reply {
    session.submit(operation_id, Request::Refresh).await
}

#[tauri::command]
async fn generate(
    session: SessionState<'_>,
    operation_id: u64,
    prompt: String,
    model_id: String,
    on_update: Channel<String>,
) -> Reply {
    session
        .submit(
            operation_id,
            Request::Generate {
                prompt,
                model_id,
                on_update,
            },
        )
        .await
}

#[tauri::command]
fn cancel(session: SessionState<'_>, operation_id: u64) {
    session.cancel(operation_id);
}

#[tauri::command]
async fn disconnect<R: Runtime>(app: AppHandle<R>, session: SessionState<'_>) -> Result<(), Value> {
    if session.revoke().await? {
        app.exit(0);
    }
    Ok(())
}

#[tauri::command]
fn force_quit<R: Runtime>(app: AppHandle<R>, session: SessionState<'_>) -> Result<(), Value> {
    session.force_quit()?;
    app.exit(0);
    Ok(())
}

fn allow_navigation(first: &AtomicBool, url: &tauri::Url) -> bool {
    // Reload would discard the page's connection and cancellation controls.
    url.scheme() == "tauri"
        && url.host_str() == Some("localhost")
        && first.swap(false, Ordering::Relaxed)
}

fn configure<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    let first = AtomicBool::new(true);
    let local = tauri::plugin::Builder::<R>::new("local-navigation")
        .on_navigation(move |_, url| allow_navigation(&first, url))
        .build();
    builder
        .manage(Arc::new(Session::default()))
        .plugin(local)
        .invoke_handler(tauri::generate_handler![
            connect,
            refresh_models,
            generate,
            cancel,
            disconnect,
            force_quit
        ])
}

fn request_quit<R: Runtime>(app: &AppHandle<R>, code: i32, prevent: impl FnOnce()) {
    let handle = app.clone();
    app.state::<Arc<Session>>()
        .defer_quit(prevent, move |result| match result {
            Ok(()) => handle.exit(code),
            Err(error) => {
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                if handle.emit_to("main", "close-failed", error).is_err() {
                    eprintln!(
                        "Could not display the warning. Revoke access in Cove under Desktop apps."
                    );
                }
            }
        });
}

#[cfg(target_os = "macos")]
fn menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as Item, Submenu};

    // The predefined macOS Quit item directly terminates the app. Route
    // Command-Q through the same deferrable request as the window close button.
    let menu = Menu::default(app)?;
    let name = &app.package_info().name;
    let quit = MenuItem::with_id(app, "quit", format!("Quit {name}"), true, Some("Cmd+Q"))?;
    let actions = Submenu::with_items(
        app,
        name,
        true,
        &[
            &Item::about(app, None, None)?,
            &Item::separator(app)?,
            &Item::services(app, None)?,
            &Item::separator(app)?,
            &Item::hide(app, None)?,
            &Item::hide_others(app, None)?,
            &Item::separator(app)?,
            &quit,
        ],
    )?;
    menu.remove_at(0)?;
    menu.prepend(&actions)?;
    Ok(menu)
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu).on_menu_event(|app, event| {
        if event.id() == "quit" {
            app.exit(0);
        }
    });
    configure(builder)
        .build(tauri::generate_context!())
        .expect("Could not open the Tauri example.")
        .run(|app, event| match event {
            RunEvent::WindowEvent {
                event: WindowEvent::CloseRequested { api, .. },
                ..
            } => request_quit(app, 0, || api.prevent_close()),
            RunEvent::ExitRequested { api, code, .. } => {
                request_quit(app, code.unwrap_or(0), || api.prevent_exit());
            }
            RunEvent::Exit => app.state::<Arc<Session>>().terminate(),
            _ => {}
        });
}

#[cfg(test)]
mod tests;
