//! s-terminal backend (replaces the Electron main process: src/main/*.ts).
//! The renderer talks to it only through the commands below (see src/renderer/lib/tauri-api.ts),
//! and every payload is validated here, as in the Electron build.

mod applog;
mod claude_activity;
mod claude_context;
mod claude_hook;
mod claude_sessions;
mod claude_watch;
mod config;
mod conpty;
mod file_drop;
mod fsvc;
mod git;
mod hotkey;
mod peacock;
mod pty;
mod scrollback;
mod shell;
mod sys;
mod window_state;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Channel;
use tauri::webview::NewWindowResponse;
use tauri::{Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use claude_hook::{EditTracker, Lookup};
use claude_watch::TurnWatcher;
use config::ConfigStore;
use fsvc::DirWatchers;
use pty::{PtyCreateOptions, PtyEvent, PtyManager};

type CmdResult<T> = Result<T, String>;

struct AppState {
    ptys: Arc<PtyManager>,
    config: Arc<ConfigStore>,
    watchers: DirWatchers,
    dirty: AtomicUsize,
    close_confirmed: AtomicBool,
    edits: Arc<EditTracker>,
    turns: TurnWatcher,
    hotkey: hotkey::Hotkey,
    scrollback: scrollback::Scrollback,
    /// The renderer has kept every terminal's output (or had its chance): the window may close.
    output_kept: AtomicBool,
    /// The window's size, position and maximized state (saved on exit).
    window: window_state::WindowState,
}

impl AppState {
    fn in_project(&self, p: &str) -> CmdResult<PathBuf> {
        fsvc::assert_in_project(p, &self.config.project_roots())
    }

    /// An item inside a project that may be renamed or deleted (not the project folder itself).
    fn project_item(&self, p: &str) -> CmdResult<PathBuf> {
        fsvc::assert_project_item(p, &self.config.project_roots())
    }

    async fn require_repo(&self, dir: &str) -> CmdResult<PathBuf> {
        let d = self.in_project(dir)?;
        git::repo_root(&d).await.ok_or_else(|| "Not a git repository".to_string())
    }
}

// ---- PTY ----

#[tauri::command]
fn pty_subscribe(state: State<'_, AppState>, on_event: Channel<PtyEvent>) {
    state.ptys.subscribe(on_event);
}

#[tauri::command]
async fn pty_create(state: State<'_, AppState>, opts: PtyCreateOptions) -> CmdResult<pty::PtyCreateResult> {
    let (shell, use_dll) = state.config.settings();
    let ptys = state.ptys.clone();
    let result = tauri::async_runtime::spawn_blocking(move || ptys.create(opts, shell, use_dll))
        .await
        .map_err(|e| e.to_string())?
        .inspect_err(|e| applog::error("pty", &format!("cannot start a terminal: {e}")))?;
    smoke(&state.ptys, &result.session_id);
    Ok(result)
}

/// Dev-only smoke test (never in a release build):
///   $env:NTERM_SMOKE = "1"; .\target\debug\s-terminal.exe
/// Types Thai echo commands into the first PTY so the rendering can be checked.
fn smoke(ptys: &Arc<PtyManager>, id: &str) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if !cfg!(debug_assertions) || std::env::var_os("NTERM_SMOKE").is_none() || STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    const SMOKE_COMMAND: &str = "echo สวัสดีครับ ภาษาไทย; echo ที่บ้านทำตัวไม่ถูก; echo ทำงาน ดำน้ำ น้ำ ปั้น ฤๅษี; \
Write-Host ('ที่บ้านทำตัวไม่ถูก ทำงาน ดำน้ำ สวัสดีครับ ' * 8)\r";
    let (ptys, id) = (ptys.clone(), id.to_string());
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(3));
        ptys.write(&id, SMOKE_COMMAND.to_string());
    });
}

#[tauri::command]
fn pty_write(state: State<'_, AppState>, id: String, data: String) {
    state.ptys.write(&id, data);
}

#[tauri::command]
fn pty_resize(state: State<'_, AppState>, id: String, cols: u32, rows: u32) {
    if (1..10_000).contains(&cols) && (1..10_000).contains(&rows) {
        state.ptys.resize(&id, cols, rows);
    }
}

#[tauri::command]
fn pty_ack(state: State<'_, AppState>, id: String, count: usize) {
    if count > 0 {
        state.ptys.acknowledge(&id, count);
    }
}

#[tauri::command]
fn pty_kill(state: State<'_, AppState>, id: String) -> CmdResult<()> {
    if !state.ptys.has(&id) {
        return Err("Unknown sessionId".into());
    }
    state.ptys.kill(&id);
    state.turns.end(&id);
    Ok(())
}

// ---- Config, dialogs, app ----

#[tauri::command]
fn config_load(state: State<'_, AppState>) -> Value {
    state.config.load()
}

#[tauri::command]
fn config_save(state: State<'_, AppState>, config: Value) {
    state.config.save(&config);
}

#[tauri::command]
async fn dialog_pick_folder(window: tauri::WebviewWindow) -> Option<String> {
    let dialog = window.dialog().file().set_parent(&window);
    tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_folder())
        .await
        .ok()
        .flatten()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
}

fn clip(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// Native message box for the page, in place of window.confirm / window.alert: the dialog
/// plugin replaces those with async versions that need a plugin permission the page does not
/// have, so they never showed and `if (!confirm(...))` went ahead as if OK had been pressed.
/// With `cancel` it is OK/Cancel and returns whether OK was pressed; otherwise just OK (true).
#[tauri::command]
async fn dialog_message(
    window: tauri::WebviewWindow,
    message: String,
    title: Option<String>,
    ok_label: Option<String>,
    cancel: bool,
    warning: bool,
) -> bool {
    let ok = clip(ok_label.as_deref().filter(|l| !l.trim().is_empty()).unwrap_or("OK"), 40);
    let buttons = if cancel {
        MessageDialogButtons::OkCancelCustom(ok, "Cancel".into())
    } else {
        MessageDialogButtons::OkCustom(ok)
    };
    let dialog = window
        .dialog()
        .message(clip(&message, 4000))
        .title(clip(title.as_deref().unwrap_or("s-terminal"), 100))
        .kind(if warning { MessageDialogKind::Warning } else { MessageDialogKind::Info })
        .buttons(buttons)
        .parent(&window);
    tauri::async_runtime::spawn_blocking(move || dialog.blocking_show()).await.unwrap_or(false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VersionInfo {
    app: String,
    tauri: &'static str,
    webview2: String,
    windows_build: u32,
}

#[tauri::command]
fn app_versions(app: tauri::AppHandle) -> VersionInfo {
    VersionInfo {
        app: app.package_info().version.to_string(),
        tauri: tauri::VERSION,
        webview2: tauri::webview_version().unwrap_or_else(|_| "unknown".into()),
        windows_build: sys::windows_build_number(),
    }
}

/// A line from the page for the log file (errors the page catches, renderer fallbacks).
#[tauri::command]
fn app_log(level: String, message: String) {
    if let Some(level) = applog::Level::parse(&level) {
        applog::from_page(level, &message);
    }
}

/// Opens File Explorer on the log file (our own path; nothing from the page).
#[tauri::command]
fn app_open_logs(app: tauri::AppHandle) -> CmdResult<()> {
    let file = applog::current_file().ok_or("No log file")?;
    if !file.exists() {
        // Make sure there is something to select.
        applog::info("app", "logs folder opened");
    }
    app.opener().reveal_item_in_dir(file).map_err(|e| e.to_string())
}

#[tauri::command]
fn app_set_dirty(state: State<'_, AppState>, count: usize) {
    state.dirty.store(count, Ordering::SeqCst);
}

// ---- Terminal output kept across restarts (scrollback.rs) ----

/// Only tabs that are saved in the config (project terminals) keep their output.
fn saved_tab(state: &AppState, tab_id: &str) -> CmdResult<bool> {
    let (tabs, enabled) = state.config.saved_tabs();
    if !tabs.contains(tab_id) {
        return Err("Unknown tab".into());
    }
    Ok(enabled)
}

#[tauri::command]
async fn scrollback_save(state: State<'_, AppState>, tab_id: String, data: String) -> CmdResult<()> {
    if !saved_tab(&state, &tab_id)? {
        return Ok(());
    }
    state.scrollback.save(&tab_id, &data)
}

#[tauri::command]
fn scrollback_load(state: State<'_, AppState>, tab_id: String) -> Option<String> {
    match saved_tab(&state, &tab_id) {
        Ok(true) => state.scrollback.load(&tab_id),
        _ => None,
    }
}

#[tauri::command]
fn scrollback_delete(state: State<'_, AppState>, tab_id: String) {
    state.scrollback.delete(&tab_id);
}

#[tauri::command]
fn scrollback_clear(state: State<'_, AppState>) {
    state.scrollback.clear();
}

/// The renderer finished keeping terminal output after "app:closing": close for real.
#[tauri::command]
fn app_close(window: tauri::WebviewWindow, state: State<'_, AppState>) {
    state.output_kept.store(true, Ordering::SeqCst);
    let _ = window.close();
}

/// The system-wide show/hide shortcut ("" = off); only the choices Settings offers.
#[tauri::command]
fn app_set_hotkey(app: tauri::AppHandle, state: State<'_, AppState>, hotkey: String) -> CmdResult<()> {
    state.hotkey.set(&app, &hotkey)
}

/// A Windows toast ("Claude needs you" / "Claude finished") plus a taskbar flash. Clicking the
/// toast brings the window forward and tells the renderer which tab to show
/// ("notification:clicked"). The renderer decides when (only for terminals the user isn't looking at).
#[tauri::command]
fn app_notify(app: tauri::AppHandle, tab_id: String, title: String, body: String) -> CmdResult<()> {
    let id_ok = (1..=64).contains(&tab_id.len()) && tab_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !id_ok {
        return Err("Invalid tab id".into());
    }
    let title: String = title.chars().take(120).collect();
    let body: String = body.chars().take(300).collect();
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
    // Installed builds: the Start menu shortcut carries our AppUserModelID (= the bundle
    // identifier, set by the NSIS installer). Dev builds have no shortcut, so borrow PowerShell's
    // (as tauri-plugin-notification does); an exe run straight from target\release shows nothing.
    let app_id = if cfg!(debug_assertions) {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    };
    std::thread::spawn(move || {
        let clicked = app.clone();
        let result = tauri_winrt_notification::Toast::new(&app_id)
            .title(&title)
            .text1(&body)
            .sound(None)
            .on_activated(move |_| {
                if let Some(w) = clicked.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
                let _ = clicked.emit("notification:clicked", tab_id.clone());
                Ok(())
            })
            .show();
        if let Err(e) = result {
            applog::warn("notification", &e.to_string());
        }
    });
    Ok(())
}

#[tauri::command]
fn clipboard_read(app: tauri::AppHandle) -> String {
    app.clipboard().read_text().unwrap_or_default()
}

#[tauri::command]
fn clipboard_write(app: tauri::AppHandle, text: String) -> CmdResult<()> {
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn shell_reveal(app: tauri::AppHandle, state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let p = state.in_project(&path)?;
    app.opener().reveal_item_in_dir(p).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> CmdResult<()> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Only http(s) links can be opened".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

// ---- Projects (Peacock) ----

#[tauri::command]
fn project_peacock_color(state: State<'_, AppState>, root: String) -> CmdResult<Option<String>> {
    Ok(peacock::read_peacock_color(&state.in_project(&root)?))
}

#[tauri::command]
fn project_set_peacock_color(state: State<'_, AppState>, root: String, color: Option<String>) -> CmdResult<()> {
    // Only the root folder of a project in the sidebar, and only a valid hex color (or null).
    let dir = state.in_project(&root)?;
    let is_root = state.config.project_roots().iter().any(|r| fsvc::is_within(&dir, Path::new(r)) && fsvc::is_within(Path::new(r), &dir));
    if !is_root {
        return Err("Not a project root".into());
    }
    if let Some(c) = &color {
        if peacock::normalize_hex(c).is_none() {
            return Err("Invalid color".into());
        }
    }
    peacock::write_peacock_color(&dir, color.as_deref())
}

// ---- Files ----

#[tauri::command]
async fn fs_list_dir(state: State<'_, AppState>, dir: String) -> CmdResult<Vec<fsvc::DirEntry>> {
    let d = state.in_project(&dir)?;
    tauri::async_runtime::spawn_blocking(move || fsvc::list_dir(&d)).await.map_err(|e| e.to_string())?
}

/// Files of a project for Quick Open: what git tracks or would add (ignored files left out), or
/// every file outside git. Only for a folder inside a project in the sidebar.
#[tauri::command]
async fn fs_list_files(state: State<'_, AppState>, root: String) -> CmdResult<fsvc::FileList> {
    let root = state.in_project(&root)?;
    if !root.is_dir() {
        return Err("Not a folder".into());
    }
    let git_files = git::list_files(&root).await;
    tauri::async_runtime::spawn_blocking(move || match git_files {
        Some(files) => fsvc::FileList::from_git(&root, files),
        None => fsvc::walk_files(&root),
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fs_read_file(state: State<'_, AppState>, path: String) -> CmdResult<fsvc::ReadFileResult> {
    let p = state.in_project(&path)?;
    tauri::async_runtime::spawn_blocking(move || fsvc::read_text_file(&p)).await.map_err(|e| e.to_string())?
}

/// An image's bytes for the preview tab, sent raw (an ArrayBuffer in the page, no JSON).
#[tauri::command]
async fn fs_read_image(state: State<'_, AppState>, path: String) -> CmdResult<tauri::ipc::Response> {
    let p = state.in_project(&path)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || fsvc::read_image(&p)).await.map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn fs_write_file(state: State<'_, AppState>, path: String, content: String) -> CmdResult<f64> {
    if content.len() as u64 > fsvc::MAX_EDIT_BYTES * 4 {
        return Err("Invalid content".into());
    }
    let p = state.in_project(&path)?;
    tauri::async_runtime::spawn_blocking(move || fsvc::write_text_file(&p, &content)).await.map_err(|e| e.to_string())?
}

/// New empty file (`folder` false) or folder called `name` inside `dir`. Returns its path.
#[tauri::command]
async fn fs_create(state: State<'_, AppState>, dir: String, name: String, folder: bool) -> CmdResult<String> {
    let d = state.in_project(&dir)?;
    tauri::async_runtime::spawn_blocking(move || fsvc::create_entry(&d, &name, folder).map(|p| p.to_string_lossy().into_owned()))
        .await
        .map_err(|e| e.to_string())?
}

/// Renames a file or folder in its folder (not a project folder itself). Returns the new path.
#[tauri::command]
async fn fs_rename(state: State<'_, AppState>, path: String, name: String) -> CmdResult<String> {
    let p = state.project_item(&path)?;
    tauri::async_runtime::spawn_blocking(move || fsvc::rename_entry(&p, &name).map(|p| p.to_string_lossy().into_owned()))
        .await
        .map_err(|e| e.to_string())?
}

/// Moves a file or folder (not a project folder itself) to the Recycle Bin.
#[tauri::command]
async fn fs_delete(state: State<'_, AppState>, path: String) -> CmdResult<()> {
    let p = state.project_item(&path)?;
    tauri::async_runtime::spawn_blocking(move || fsvc::recycle(&p)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn fs_watch_dir(state: State<'_, AppState>, dir: String) {
    if let Ok(d) = state.in_project(&dir) {
        state.watchers.add(&d);
    }
}

#[tauri::command]
fn fs_unwatch_dir(state: State<'_, AppState>, dir: String) {
    state.watchers.remove(&dir);
}

// ---- Git (the renderer names a project folder; the backend finds its repository) ----

#[tauri::command]
async fn git_status(state: State<'_, AppState>, dir: String) -> CmdResult<Option<git::GitStatus>> {
    git::status(&state.in_project(&dir)?).await
}

#[tauri::command]
async fn git_sync(state: State<'_, AppState>, dir: String) -> CmdResult<Option<git::GitSync>> {
    Ok(git::sync(&state.in_project(&dir)?).await)
}

#[tauri::command]
async fn git_stage(state: State<'_, AppState>, dir: String, paths: Vec<String>) -> CmdResult<git::GitResult> {
    let root = state.require_repo(&dir).await?;
    let paths = git::assert_repo_paths(&root, &paths)?;
    Ok(git::stage(&root, &paths).await)
}

#[tauri::command]
async fn git_stage_all(state: State<'_, AppState>, dir: String) -> CmdResult<git::GitResult> {
    Ok(git::stage_all(&state.require_repo(&dir).await?).await)
}

#[tauri::command]
async fn git_unstage(state: State<'_, AppState>, dir: String, paths: Value) -> CmdResult<git::GitResult> {
    let root = state.require_repo(&dir).await?;
    if paths.as_str() == Some("all") {
        return Ok(git::unstage(&root, None).await);
    }
    let list: Vec<String> = serde_json::from_value(paths).map_err(|_| "Invalid paths".to_string())?;
    let list = git::assert_repo_paths(&root, &list)?;
    Ok(git::unstage(&root, Some(&list)).await)
}

#[tauri::command]
async fn git_commit(state: State<'_, AppState>, dir: String, message: String) -> CmdResult<git::GitResult> {
    if message.trim().is_empty() || message.len() > 100_000 {
        return Err("Commit message is required".into());
    }
    Ok(git::commit(&state.require_repo(&dir).await?, &message).await)
}

#[tauri::command]
async fn git_fetch(state: State<'_, AppState>, dir: String) -> CmdResult<git::GitResult> {
    Ok(git::fetch(&state.require_repo(&dir).await?).await)
}

#[tauri::command]
async fn git_pull(state: State<'_, AppState>, dir: String) -> CmdResult<git::GitResult> {
    Ok(git::pull(&state.require_repo(&dir).await?).await)
}

#[tauri::command]
async fn git_push(state: State<'_, AppState>, dir: String) -> CmdResult<git::GitResult> {
    Ok(git::push(&state.require_repo(&dir).await?).await)
}

#[tauri::command]
async fn git_diff(state: State<'_, AppState>, dir: String, path: String, staged: bool) -> CmdResult<git::GitDiff> {
    let root = state.require_repo(&dir).await?;
    let rel = git::assert_repo_paths(&root, &[path])?.remove(0);
    Ok(git::diff(&root, &rel, staged).await)
}

// ---- Claude Code edits (see claude_hook.rs) ----

/// `prefix` + the rest of `path`, compared without case (Windows paths).
fn strip_prefix_ci(path: &Path, prefix: &Path) -> Option<String> {
    let (p, r) = (path.to_string_lossy(), prefix.to_string_lossy());
    let r = r.trim_end_matches(['\\', '/']);
    let rest = p.get(r.len()..)?;
    (p[..r.len()].eq_ignore_ascii_case(r) && rest.starts_with(['\\', '/'])).then(|| rest[1..].to_string())
}

/// Past Claude Code sessions that ran in a project folder (or inside it), newest first: metadata
/// only (id, title, folder, branch, time), read from Claude Code's own projects folder.
#[tauri::command]
async fn claude_sessions(state: State<'_, AppState>, project_dir: String) -> CmdResult<Vec<claude_sessions::SessionInfo>> {
    let dir = state.in_project(&project_dir)?;
    let Some(projects) = claude_context::projects_dir() else { return Ok(Vec::new()) };
    tauri::async_runtime::spawn_blocking(move || claude_sessions::list(&dir, &projects)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn claude_edit_diff(state: State<'_, AppState>, session_id: String, path: String) -> CmdResult<claude_hook::ClaudeDiff> {
    let edits = state.edits.clone();
    let p = path.clone();
    let lookup = tauri::async_runtime::spawn_blocking(move || edits.lookup(&session_id, &p)).await.map_err(|e| e.to_string())??;
    let diff = match lookup {
        Lookup::Ready(diff) => return Ok(claude_hook::ClaudeDiff { diff, base: "snapshot" }),
        Lookup::NoCopy => {
            // Changed another way (e.g. Bash): compare with the last commit, if there is one.
            let file = fsvc::normalize(Path::new(&path));
            let modified = match claude_hook::read_current(&file) {
                Ok(text) => text,
                Err(diff) => return Ok(claude_hook::ClaudeDiff { diff, base: "none" }),
            };
            if let Some(dir) = file.parent().filter(|d| d.is_dir()) {
                if let Some(root) = git::repo_root(dir).await {
                    if let Some(rel) = strip_prefix_ci(&file, &root) {
                        let original = git::head_text(&root, &rel).await.unwrap_or_default();
                        return Ok(claude_hook::ClaudeDiff { diff: git::GitDiff::Text { original, modified }, base: "git" });
                    }
                }
            }
            git::GitDiff::Text { original: String::new(), modified }
        }
    };
    Ok(claude_hook::ClaudeDiff { diff, base: "none" })
}

#[tauri::command]
fn claude_edit_forget(state: State<'_, AppState>, session_id: String, path: Option<String>) {
    state.edits.forget(&session_id, path.as_deref());
}

/// Entry point of `s-terminal.exe --claude-hook` (called from main before any Tauri setup).
pub fn claude_hook_main() -> i32 {
    claude_hook::hook_main()
}

/// Files changed during a Claude turn without the Edit/Write tools (see claude_watch.rs).
fn start_turn_watcher(handle: &tauri::AppHandle, ptys: Arc<PtyManager>, edits: Arc<EditTracker>) -> TurnWatcher {
    let emitter = handle.clone();
    TurnWatcher::new(move |session, path| {
        if !ptys.has(session) {
            return;
        }
        edits.report(session, path);
        let _ = emitter.emit(
            "claude:edit",
            claude_hook::EditEvent {
                session_id: session.to_string(),
                phase: "post",
                tool: Some("watch".into()),
                path: Some(path.to_string_lossy().into_owned()),
                detail: None,
                text: None,
                claude_session: None,
                cwd: None,
            },
        );
    })
}

/// Receives the hook's messages: keeps a copy of a file before Claude's first edit of it, then
/// tells the renderer which terminal is editing which file. A prompt starts watching the folder
/// Claude runs in (if it is inside a project in the sidebar) until Stop.
fn start_claude_hook(
    handle: &tauri::AppHandle,
    ptys: Arc<PtyManager>,
    edits: Arc<EditTracker>,
    turns: TurnWatcher,
    config: Arc<ConfigStore>,
    pipe: String,
) {
    let emitter = handle.clone();
    // Context size and current activity per terminal, read from the session's transcript
    // (claude_context.rs, claude_activity.rs).
    let context = {
        let (emitter, activity_emitter, ptys) = (handle.clone(), handle.clone(), ptys.clone());
        claude_context::ContextTracker::new(
            move |ev| {
                let _ = emitter.emit("claude:context", ev);
            },
            move |ev| {
                let _ = activity_emitter.emit("claude:activity", ev);
            },
            move |session| ptys.has(session),
        )
    };
    claude_hook::start_server(pipe, move |msg| {
        if !ptys.has(&msg.session) {
            return;
        }
        context.note(&msg.session, msg.transcript.as_deref(), &msg.event);
        match msg.event.as_str() {
            "UserPromptSubmit" => {
                // A new turn: "before" copies are taken again from now on (the renderer clears
                // its list on the "prompt" event). Done here, before the hook's ack, so no
                // copy of this turn can be dropped by a late clear.
                edits.forget(&msg.session, None);
                if let Some(cwd) = msg.cwd.as_deref().and_then(|c| fsvc::assert_in_project(c, &config.project_roots()).ok()) {
                    turns.start(&msg.session, &cwd);
                }
            }
            "Stop" | "SessionEnd" => turns.stop(&msg.session),
            _ => {}
        }
        let path = msg.path.as_deref().and_then(|p| claude_hook::resolve_path(p, msg.cwd.as_deref()));
        if let Some(p) = &path {
            turns.note_hook(&msg.session, p, msg.event == "PreToolUse");
            edits.report(&msg.session, p);
        }
        let phase = match msg.event.as_str() {
            "PreToolUse" => "pre",
            "PostToolUse" => "post",
            "Stop" => "stop",
            // A new turn: the renderer clears the list (and anything stuck: denied permission,
            // Esc / Ctrl+C).
            "UserPromptSubmit" => "prompt",
            // Claude waits for the user (permission prompt, a question from an MCP server, ...).
            "PermissionRequest" | "Notification" => "attention",
            "SessionEnd" => "end",
            "SessionStart" => "start",
            _ => return,
        };
        if matches!(phase, "pre" | "post") && path.is_none() {
            return;
        }
        if let (Some(p), "pre") = (&path, phase) {
            edits.snapshot(&msg.session, p);
        }
        // Where `claude` can be resumed: only an existing folder (the renderer saves it as the
        // terminal's folder).
        let cwd = match phase {
            "start" => msg.cwd.filter(|c| Path::new(c).is_absolute() && Path::new(c).is_dir()),
            _ => None,
        };
        let _ = emitter.emit(
            "claude:edit",
            claude_hook::EditEvent {
                session_id: msg.session,
                phase,
                tool: msg.tool,
                path: path.map(|p| p.to_string_lossy().into_owned()),
                detail: msg.detail,
                text: msg.text,
                claude_session: msg.claude_session,
                cwd,
            },
        );
    });
    // Add/update our entries in ~/.claude/settings.json (owner decision 2026-12-04).
    std::thread::spawn(|| match std::env::current_exe() {
        Ok(exe) => match claude_hook::install(&exe) {
            Ok(true) => applog::info("claude-hook", "installed in Claude Code settings"),
            Ok(false) => {}
            Err(e) => applog::error("claude-hook", &format!("cannot install the hooks: {e}")),
        },
        Err(e) => applog::error("claude-hook", &format!("cannot find this exe: {e}")),
    });
}

// ---- App lifecycle ----

fn appdata() -> PathBuf {
    std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}

/// Our own folder, separate from n-terminal's, so they can run side by side.
fn config_dir() -> PathBuf {
    appdata().join("s-terminal")
}

/// Config folders of older builds, newest first; the first one found is copied once on first run:
/// this app before it was renamed s-terminal (2026-12-05), then the Electron n-terminal.
fn legacy_config_dirs() -> Vec<config::Legacy> {
    vec![
        config::Legacy { dir: appdata().join("n-terminal-tauri"), electron: false },
        config::Legacy { dir: appdata().join("n-terminal"), electron: true },
    ]
}

fn is_app_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => matches!(url.host_str(), Some("tauri.localhost") | Some("localhost") | Some("127.0.0.1")),
        _ => false,
    }
}

fn create_window(app: &tauri::AppHandle) -> tauri::Result<()> {
    let opener = app.clone();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("s-terminal")
        // Shown once the saved size and position are applied (no jump from the default size).
        .visible(false)
        .inner_size(1200.0, 800.0)
        .min_inner_size(480.0, 300.0)
        .background_color(tauri::window::Color(0x1e, 0x1e, 0x1e, 0xff))
        // Browser shortcuts (Ctrl+F, Ctrl+P, Ctrl+R, F5, ...) would swallow keys the shell needs.
        // Debug builds keep them so F12 / Ctrl+Shift+I open DevTools.
        .browser_accelerator_keys(cfg!(debug_assertions))
        .zoom_hotkeys_enabled(false)
        // Let the page use HTML5 drag and drop (dragging projects into groups). Files dropped from
        // Explorer get their paths through file_drop instead.
        .disable_drag_drop_handler()
        // Never navigate the app window; open external links in the default browser.
        .on_navigation(is_app_url)
        .on_new_window(move |url, _| {
            if matches!(url.scheme(), "http" | "https") {
                let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        })
        .build()?;
    restore_window(&window);

    // Paths of files dropped from Windows Explorer onto a terminal.
    #[cfg(windows)]
    {
        let drop_emitter = window.clone();
        file_drop::install(&window, is_app_url, move |paths| {
            let _ = drop_emitter.emit("drop:paths", paths);
        })?;
    }

    // Ask before closing when files have unsaved changes.
    let w = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            track_window(&w);
        }
        if let WindowEvent::CloseRequested { api, .. } = event {
            let state = w.state::<AppState>();
            let dirty = state.dirty.load(Ordering::SeqCst);
            if dirty == 0 || state.close_confirmed.load(Ordering::SeqCst) {
                if !state.output_kept.load(Ordering::SeqCst) {
                    // Let the renderer keep each terminal's output first (app_close); give up
                    // waiting after 3 s so a stuck page never blocks closing.
                    api.prevent_close();
                    let _ = w.emit("app:closing", ());
                    let w2 = w.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(3));
                        if !w2.state::<AppState>().output_kept.swap(true, Ordering::SeqCst) {
                            let _ = w2.close();
                        }
                    });
                }
                return;
            }
            api.prevent_close();
            let w2 = w.clone();
            w.dialog()
                .message(format!("{dirty} file(s) have unsaved changes.\n\nYour changes will be lost if you close now."))
                .title("Unsaved changes")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom("Close without saving".into(), "Cancel".into()))
                .parent(&w)
                .show(move |close| {
                    if close {
                        w2.state::<AppState>().close_confirmed.store(true, Ordering::SeqCst);
                        let _ = w2.close();
                    }
                });
        }
    });
    Ok(())
}

/// Put the window where it was last time (if that is still on a screen), then show it.
fn restore_window(window: &tauri::WebviewWindow) {
    let saved = window.state::<AppState>().window.saved();
    let monitors: Vec<window_state::Bounds> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| window_state::Bounds {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        })
        .collect();
    if let Some(b) = saved.usable_bounds(&monitors) {
        // Position first: moving to a screen with another scale can resize the window.
        let _ = window.set_position(tauri::PhysicalPosition::new(b.x, b.y));
        let _ = window.set_size(tauri::PhysicalSize::new(b.width, b.height));
    }
    if saved.maximized {
        let _ = window.maximize();
    }
    let _ = window.show();
    let _ = window.set_focus();
}

fn track_window(window: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else { return };
    let bounds = window_state::Bounds { x: pos.x, y: pos.y, width: size.width, height: size.height };
    let state = window.state::<AppState>();
    state.window.track(
        window.is_minimized().unwrap_or(false),
        window.is_maximized().unwrap_or(false),
        bounds,
    );
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Launching s-terminal again brings the existing window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        // The show/hide shortcut (Settings); registered by app_set_hotkey.
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        hotkey::toggle_window(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            applog::init(config_dir().join("logs"));
            applog::info(
                "app",
                &format!(
                    "start s-terminal {} (Tauri {}, WebView2 {}, Windows build {})",
                    app.package_info().version,
                    tauri::VERSION,
                    tauri::webview_version().unwrap_or_else(|_| "unknown".into()),
                    sys::windows_build_number()
                ),
            );
            let handle = app.handle().clone();
            let conpty_dir = app.path().resource_dir().ok().map(|d| d.join("conpty"));
            let version = app.package_info().version.to_string();
            let emitter = handle.clone();
            let pipe = claude_hook::pipe_name();
            let ptys = Arc::new(PtyManager::new(conpty_dir, version, Some(pipe.clone())));
            let edits = Arc::new(EditTracker::default());
            let config = Arc::new(ConfigStore::new(config_dir(), legacy_config_dirs()));
            let turns = start_turn_watcher(&handle, ptys.clone(), edits.clone());
            let scrollback = scrollback::Scrollback::new(config_dir().join("scrollback"));
            {
                // Drop the output of tabs that are gone (or of all, when the setting is off).
                let (config, dir) = (config.clone(), config_dir().join("scrollback"));
                std::thread::spawn(move || {
                    let (tabs, enabled) = config.saved_tabs();
                    let sb = scrollback::Scrollback::new(dir);
                    if enabled {
                        sb.prune(&tabs);
                    } else {
                        sb.clear();
                    }
                });
            }
            start_claude_hook(&handle, ptys.clone(), edits.clone(), turns.clone(), config.clone(), pipe);
            app.manage(AppState {
                ptys,
                config,
                watchers: DirWatchers::new(move |dir, name| {
                    let _ = emitter.emit("fs:changed", (dir, name));
                }),
                dirty: AtomicUsize::new(0),
                close_confirmed: AtomicBool::new(false),
                edits,
                turns,
                hotkey: hotkey::Hotkey::default(),
                scrollback,
                output_kept: AtomicBool::new(false),
                window: window_state::WindowState::new(config_dir()),
            });
            {
                let handle = handle.clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    handle.state::<AppState>().window.save_if_changed();
                });
            }
            create_window(&handle)?;
            {
                // config.json was damaged and recovered: say so (the sidebar may look emptier).
                let handle = handle.clone();
                std::thread::spawn(move || {
                    let Some(msg) = handle.state::<AppState>().config.take_notice() else { return };
                    let mut dialog = handle
                        .dialog()
                        .message(msg)
                        .title("s-terminal: settings file recovered")
                        .kind(MessageDialogKind::Warning);
                    if let Some(w) = handle.get_webview_window("main") {
                        dialog = dialog.parent(&w);
                    }
                    dialog.blocking_show();
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty_subscribe,
            pty_create,
            pty_write,
            pty_resize,
            pty_ack,
            pty_kill,
            config_load,
            config_save,
            dialog_pick_folder,
            dialog_message,
            app_versions,
            app_log,
            app_open_logs,
            app_set_dirty,
            app_notify,
            app_set_hotkey,
            app_close,
            scrollback_save,
            scrollback_load,
            scrollback_delete,
            scrollback_clear,
            clipboard_read,
            clipboard_write,
            shell_reveal,
            open_external,
            project_peacock_color,
            project_set_peacock_color,
            fs_list_dir,
            fs_list_files,
            fs_read_file,
            fs_read_image,
            fs_write_file,
            fs_create,
            fs_rename,
            fs_delete,
            fs_watch_dir,
            fs_unwatch_dir,
            git_status,
            git_sync,
            git_stage,
            git_stage_all,
            git_unstage,
            git_commit,
            git_fetch,
            git_pull,
            git_push,
            git_diff,
            claude_edit_diff,
            claude_edit_forget,
            claude_sessions,
        ])
        .build(tauri::generate_context!())
        .expect("error while building s-terminal");

    app.run(|app, event| {
        // Kill every PTY before quitting so no shells/claude processes are left behind.
        if let RunEvent::Exit = event {
            applog::info("app", "exit");
            if let Some(state) = app.try_state::<AppState>() {
                state.ptys.kill_all();
                state.watchers.dispose_all();
                state.config.flush("sync");
                state.window.save();
            }
        }
    });
}
