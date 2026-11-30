//! Clipboard access for Linux, where WebKitGTK rejects `navigator.clipboard`
//! reads (and writes without a fresh click). The other platforms use the
//! webview's own clipboard; see `src/clipboard.ts`.

#[cfg(target_os = "linux")]
mod imp {
    use std::time::Duration;
    use tokio::sync::oneshot;

    /// The owner of the selection may never answer.
    const READ_TIMEOUT: Duration = Duration::from_secs(3);

    fn clipboard() -> gtk::Clipboard {
        gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD)
    }

    pub async fn read(app: tauri::AppHandle) -> Result<String, String> {
        let (tx, rx) = oneshot::channel();
        app.run_on_main_thread(move || {
            clipboard().request_text(move |_, text| {
                let _ = tx.send(text.unwrap_or_default().to_string());
            });
        })
        .map_err(|e| e.to_string())?;
        tokio::time::timeout(READ_TIMEOUT, rx)
            .await
            .map_err(|_| "the clipboard did not answer".to_string())?
            .map_err(|e| e.to_string())
    }

    pub async fn write(app: tauri::AppHandle, text: String) -> Result<(), String> {
        app.run_on_main_thread(move || clipboard().set_text(&text))
            .map_err(|e| e.to_string())
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    const UNUSED: &str = "only used on Linux";

    pub async fn read(_: tauri::AppHandle) -> Result<String, String> {
        Err(UNUSED.into())
    }

    pub async fn write(_: tauri::AppHandle, _: String) -> Result<(), String> {
        Err(UNUSED.into())
    }
}

/// Text on the clipboard; empty when it holds something else.
#[tauri::command]
pub async fn clipboard_read(app: tauri::AppHandle) -> Result<String, String> {
    imp::read(app).await
}

#[tauri::command]
pub async fn clipboard_write(app: tauri::AppHandle, text: String) -> Result<(), String> {
    imp::write(app, text).await
}
