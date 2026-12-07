//! Paths of files and folders dropped from Windows Explorer onto a terminal.
//!
//! Tauri's own drag-drop handler is off (the sidebar uses HTML5 drag and drop), so WebView2 hands
//! the page `File` objects without paths. The page passes them back with
//! `chrome.webview.postMessageWithAdditionalObjects(DROP_PREFIX + id, files)`; WebView2 turns each
//! one into an `ICoreWebView2File`, whose path we read here and send back as event `drop:paths`.
//! Only files the user dropped (or picked) can become such objects, so the page learns nothing it
//! was not given, and no file is read.

use serde::Serialize;

/// Web messages that start with this carry dropped files; the rest is a request id.
const DROP_PREFIX: &str = "nterm-drop:";
/// At most this many paths per drop.
const MAX_PATHS: usize = 100;

#[derive(Clone, Serialize)]
pub struct DropPaths {
    pub id: String,
    pub paths: Vec<String>,
}

/// A request id from the page: short, letters/digits/`-` only.
fn parse_id(message: &str) -> Option<&str> {
    let id = message.strip_prefix(DROP_PREFIX)?;
    (!id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).then_some(id)
}

/// Listens for drop messages on the window's WebView2. `is_app_url` checks the message's source.
#[cfg(windows)]
pub fn install(
    window: &tauri::WebviewWindow,
    is_app_url: fn(&tauri::Url) -> bool,
    emit: impl Fn(DropPaths) + Send + 'static,
) -> tauri::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2};
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};

    window.with_webview(move |webview| {
        // SAFETY: plain WebView2 COM calls on the UI thread, which is where with_webview runs us and
        // where WebView2 raises WebMessageReceived.
        let result = unsafe {
            webview.controller().CoreWebView2().and_then(|core| {
                let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut message = PWSTR::null();
                    // Not a string (e.g. Tauri's own JSON IPC posted as an object): not ours.
                    if args.TryGetWebMessageAsString(&mut message).is_err() {
                        return Ok(());
                    }
                    let message = take_pwstr(message);
                    let Some(id) = parse_id(&message) else { return Ok(()) };
                    let mut source = PWSTR::null();
                    args.Source(&mut source)?;
                    let source = take_pwstr(source);
                    if !tauri::Url::parse(&source).is_ok_and(|u| is_app_url(&u)) {
                        return Ok(());
                    }
                    let mut paths = Vec::new();
                    if let Ok(objects) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().and_then(|a| a.AdditionalObjects()) {
                        let mut count = 0u32;
                        objects.Count(&mut count)?;
                        for i in 0..count.min(MAX_PATHS as u32) {
                            let Ok(file) = objects.GetValueAtIndex(i).and_then(|o| o.cast::<ICoreWebView2File>()) else { continue };
                            let mut path = PWSTR::null();
                            if file.Path(&mut path).is_ok() {
                                let path = take_pwstr(path);
                                if !path.is_empty() {
                                    paths.push(path);
                                }
                            }
                        }
                    }
                    emit(DropPaths { id: id.to_string(), paths });
                    Ok(())
                }));
                let mut token = 0i64;
                core.add_WebMessageReceived(&handler, &mut token)
            })
        };
        if let Err(e) = result {
            crate::applog::warn("file-drop", &format!("cannot listen for dropped files: {e}"));
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drop_ids() {
        assert_eq!(parse_id("nterm-drop:3f2a-01"), Some("3f2a-01"));
        assert_eq!(parse_id("nterm-drop:"), None);
        assert_eq!(parse_id("nterm-drop:a b"), None);
        assert_eq!(parse_id("nterm-drop:<script>"), None);
        assert_eq!(parse_id(&format!("nterm-drop:{}", "a".repeat(65))), None);
        assert_eq!(parse_id(r#"{"cmd":"x"}"#), None);
    }
}
