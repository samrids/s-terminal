//! "Which file is Claude editing?" (like Copilot's edit indicator in VS Code).
//!
//! Claude Code runs a hook before and after every file edit (PreToolUse / PostToolUse) and when
//! it finishes a turn (Stop), and when the user sends a new prompt (UserPromptSubmit: after a
//! denied permission or an interrupt neither PostToolUse nor Stop runs). The hook command is this same executable with `--claude-hook`:
//! it reads the hook JSON from stdin and forwards the few fields we need to the app over a
//! named pipe. Terminals started by the app carry the pipe name and their session id in the
//! environment (NTERM_HOOK_PIPE / NTERM_SESSION_ID); outside the app the hook does nothing.
//!
//! Before the first edit of a file in a session the app keeps a copy of the file, so the
//! renderer can show what Claude changed (snapshot -> current file) as a side-by-side diff.
//!
//! The same hook also reports Claude's status per terminal (working / waiting for you / done):
//! PermissionRequest and some Notification types mean Claude waits for the user, SessionEnd means
//! `claude` exited.
//!
//! Every message also carries Claude Code's own session id (SessionStart reports it as soon as
//! `claude` starts), so a terminal that still runs Claude when the app closes can run
//! `claude --resume <id>` after a restart.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::io::FromRawHandle;
use std::path::{Path, PathBuf};
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE};
use windows::Win32::Storage::FileSystem::{FlushFileBuffers, PIPE_ACCESS_DUPLEX};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, WaitNamedPipeW, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};

use crate::fsvc;
use crate::git::GitDiff;

pub const ENV_PIPE: &str = "NTERM_HOOK_PIPE";
pub const ENV_SESSION: &str = "NTERM_SESSION_ID";
pub const HOOK_ARG: &str = "--claude-hook";
const PIPE_PREFIX: &str = r"\\.\pipe\s-terminal-";
/// Tools that change a file. Their input has `file_path` (NotebookEdit: `notebook_path`).
pub const EDIT_TOOLS: &str = "Edit|MultiEdit|Write|NotebookEdit";
const MAX_MESSAGE: usize = 64 * 1024;
/// Snapshots kept per terminal session (oldest are not evicted: new files just get no diff).
const MAX_SNAPSHOTS_PER_SESSION: usize = 500;
/// Notification types that mean Claude is waiting for the user (others are not forwarded).
const WAITING_NOTIFICATIONS: [&str; 4] = ["permission_prompt", "elicitation_dialog", "elicitation_url_dialog", "quota_auto_resume_stale"];
/// Longest notification text forwarded (it is shown in the tab's tooltip / a toast).
const MAX_TEXT_CHARS: usize = 200;

/// What the hook sends to the app (small: never the edit's content or the prompt).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Default)]
pub struct HookMessage {
    pub session: String,
    pub event: String,
    #[serde(default)]
    pub tool: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    /// PermissionRequest: the tool; Notification: its type (e.g. "permission_prompt").
    #[serde(default)]
    pub detail: Option<String>,
    /// Notification: Claude's message, e.g. "Claude needs your permission to use Bash".
    #[serde(default)]
    pub text: Option<String>,
    /// Claude Code's session id (`claude --resume <id>`); only when it looks like an id.
    #[serde(default)]
    pub claude_session: Option<String>,
    /// Claude Code's transcript (JSONL) of the session: the app reads the context size from it.
    #[serde(default)]
    pub transcript: Option<String>,
}

/// What the renderer gets (event "claude:edit").
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EditEvent {
    pub session_id: String,
    /// "pre" (about to edit / waiting for permission), "post" (edited), "stop" (turn finished),
    /// "prompt" (the user sent a new prompt: a new turn starts), "attention" (Claude waits for
    /// the user: a permission prompt or a question), "start" (`claude` started, resumed or
    /// cleared: a new session id), "end" (`claude` exited).
    pub phase: &'static str,
    pub tool: Option<String>,
    pub path: Option<String>,
    /// attention: the tool asking for permission, or the notification type.
    pub detail: Option<String>,
    /// attention: Claude's own message, when it sent one.
    pub text: Option<String>,
    /// Claude Code's session id (see HookMessage::claude_session).
    pub claude_session: Option<String>,
    /// start: the folder `claude` runs in (an existing absolute folder), where it can be resumed.
    pub cwd: Option<String>,
}

// ---------------------------------------------------------------------------------------------
// Hook side (runs inside Claude Code's hook process)
// ---------------------------------------------------------------------------------------------

/// Claude Code's session ids are UUIDs. Anything else is dropped: the id ends up typed into a
/// shell (`claude --resume <id>`), so it must never carry spaces, quotes or separators.
pub fn is_claude_session_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Turns Claude Code's hook JSON into our message. None = nothing to report.
pub fn message_from_hook(session: &str, input: &Value) -> Option<HookMessage> {
    let mut msg = message_for_event(session, input)?;
    msg.claude_session =
        input.get("session_id").and_then(Value::as_str).filter(|s| is_claude_session_id(s)).map(str::to_string);
    msg.transcript =
        input.get("transcript_path").and_then(Value::as_str).filter(|p| !p.is_empty() && p.len() < 4096).map(str::to_string);
    Some(msg)
}

fn message_for_event(session: &str, input: &Value) -> Option<HookMessage> {
    let event = input.get("hook_event_name")?.as_str()?.to_string();
    let cwd = input.get("cwd").and_then(Value::as_str).map(str::to_string);
    match event.as_str() {
        "PreToolUse" | "PostToolUse" => {
            let tool = input.get("tool_name")?.as_str()?.to_string();
            if !EDIT_TOOLS.split('|').any(|t| t == tool) {
                return None;
            }
            let ti = input.get("tool_input")?;
            let path = ti.get("file_path").or_else(|| ti.get("notebook_path"))?.as_str()?.to_string();
            Some(HookMessage { session: session.into(), event, tool: Some(tool), path: Some(path), cwd, ..Default::default() })
        }
        // Claude is about to show a permission prompt (Notification only follows ~6 s later).
        "PermissionRequest" => {
            let tool = input.get("tool_name").and_then(Value::as_str).map(|t| t.chars().take(64).collect());
            Some(HookMessage { session: session.into(), event, detail: tool, cwd, ..Default::default() })
        }
        "Notification" => {
            let kind = input.get("notification_type").and_then(Value::as_str)?;
            if !WAITING_NOTIFICATIONS.contains(&kind) {
                return None;
            }
            let text = input.get("message").and_then(Value::as_str).map(|m| m.chars().take(MAX_TEXT_CHARS).collect());
            Some(HookMessage { session: session.into(), event, detail: Some(kind.into()), text, cwd, ..Default::default() })
        }
        // `claude` started (or resumed / cleared / compacted): its session id.
        "SessionStart" => {
            let source = input.get("source").and_then(Value::as_str).map(|s| s.chars().take(32).collect());
            Some(HookMessage { session: session.into(), event, detail: source, cwd, ..Default::default() })
        }
        // The prompt itself is never forwarded.
        "Stop" | "UserPromptSubmit" | "SessionEnd" => {
            Some(HookMessage { session: session.into(), event, cwd, ..Default::default() })
        }
        _ => None,
    }
}

/// `s-terminal.exe --claude-hook`. Always exits 0 and prints nothing: a hook must never
/// get in Claude's way, and stdout of a PreToolUse hook could be read as a decision.
pub fn hook_main() -> i32 {
    let (Ok(pipe), Ok(session)) = (std::env::var(ENV_PIPE), std::env::var(ENV_SESSION)) else {
        return 0; // Claude is not running inside s-terminal.
    };
    // Whatever happens, never hold Claude up for long.
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(3));
        std::process::exit(0);
    });
    let mut raw = Vec::new();
    if std::io::stdin().take(64 * 1024 * 1024).read_to_end(&mut raw).is_err() {
        return 0;
    }
    let Ok(input) = serde_json::from_slice::<Value>(&raw) else {
        return 0;
    };
    if let Some(msg) = message_from_hook(&session, &input) {
        let _ = send(&pipe, &msg);
    }
    0
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Sends one message and waits for the app's one-byte ack, so a PreToolUse snapshot is taken
/// before Claude writes the file.
fn send(pipe: &str, msg: &HookMessage) -> std::io::Result<()> {
    if !pipe.starts_with(PIPE_PREFIX) {
        return Ok(());
    }
    let body = serde_json::to_vec(msg)?;
    let mut file = None;
    for _ in 0..5 {
        match File::options().read(true).write(true).open(pipe) {
            Ok(f) => {
                file = Some(f);
                break;
            }
            // ERROR_PIPE_BUSY: every instance is taken; wait for a free one.
            Err(e) if e.raw_os_error() == Some(231) => unsafe {
                let name = wide(pipe);
                let _ = WaitNamedPipeW(PCWSTR(name.as_ptr()), 500);
            },
            // ERROR_FILE_NOT_FOUND: no instance listening right now (the server is between two
            // instances, or still starting). If the app is gone this costs ~200 ms in total.
            Err(e) if e.raw_os_error() == Some(2) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(e),
        }
    }
    let Some(mut f) = file else {
        return Err(std::io::Error::other("pipe not available"));
    };
    f.write_all(&(body.len() as u32).to_le_bytes())?;
    f.write_all(&body)?;
    f.flush()?;
    let mut ack = [0u8; 1];
    let _ = f.read(&mut ack);
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// App side
// ---------------------------------------------------------------------------------------------

enum Snapshot {
    Text(String),
    /// The file did not exist yet (Claude is creating it).
    Missing,
    Binary,
    TooLarge,
}

#[derive(Default)]
pub struct EditTracker {
    /// session id -> lowercased path -> content before Claude's first edit.
    snapshots: Mutex<HashMap<String, HashMap<String, Snapshot>>>,
    /// session id -> lowercased paths reported to the renderer (hook or turn watcher).
    reported: Mutex<HashMap<String, HashSet<String>>>,
}

/// What the "before" side of a Claude diff is.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeDiff {
    #[serde(flatten)]
    pub diff: GitDiff,
    /// "snapshot" = copy kept before Claude's first Edit/Write, "git" = HEAD (file changed
    /// another way, e.g. through Bash), "none" = no earlier version known.
    pub base: &'static str,
}

/// Result of looking up a reported file.
pub enum Lookup {
    /// A copy was kept: the diff is complete.
    Ready(GitDiff),
    /// Changed without a hook (turn watcher): the caller finds an earlier version (git).
    NoCopy,
}

/// The file as it is now, or the diff to show when it is not text.
pub fn read_current(p: &Path) -> Result<String, GitDiff> {
    match read_snapshot(p) {
        Snapshot::Text(t) => Ok(t),
        Snapshot::Missing => Ok(String::new()),
        Snapshot::Binary => Err(GitDiff::Binary),
        Snapshot::TooLarge => Err(GitDiff::TooLarge),
    }
}

fn key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

/// Absolute, normalized path of what the tool edits. Accepts Git Bash style `/c/...` too.
pub fn resolve_path(path: &str, cwd: Option<&str>) -> Option<PathBuf> {
    let b = path.as_bytes();
    let path = if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b'/' {
        format!("{}:\\{}", (b[1] as char).to_ascii_uppercase(), path[3..].replace('/', "\\"))
    } else {
        path.to_string()
    };
    let p = PathBuf::from(&path);
    let abs = if p.is_absolute() { p } else { PathBuf::from(cwd?).join(p) };
    abs.is_absolute().then(|| fsvc::normalize(&abs))
}

fn read_snapshot(p: &Path) -> Snapshot {
    let Ok(meta) = std::fs::metadata(p) else {
        return Snapshot::Missing;
    };
    if meta.len() > fsvc::MAX_EDIT_BYTES {
        return Snapshot::TooLarge;
    }
    match std::fs::read(p) {
        Ok(buf) if buf.iter().take(8192).any(|b| *b == 0) => Snapshot::Binary,
        Ok(buf) => Snapshot::Text(String::from_utf8_lossy(&buf).into_owned()),
        Err(_) => Snapshot::Missing,
    }
}

impl EditTracker {
    /// Keeps the file as it is now, unless this session already has a copy.
    pub fn snapshot(&self, session: &str, path: &Path) {
        let mut all = self.snapshots.lock();
        let map = all.entry(session.to_string()).or_default();
        let k = key(path);
        if map.contains_key(&k) || map.len() >= MAX_SNAPSHOTS_PER_SESSION {
            return;
        }
        map.insert(k, read_snapshot(path));
    }

    /// Marks a file as reported to the renderer for this session (allows its diff).
    pub fn report(&self, session: &str, path: &Path) {
        let mut all = self.reported.lock();
        let set = all.entry(session.to_string()).or_default();
        if set.len() < MAX_SNAPSHOTS_PER_SESSION * 4 {
            set.insert(key(path));
        }
    }

    /// Before (first edit in this session) vs. now. Only for files reported for that session,
    /// so the renderer cannot use this to read arbitrary files.
    pub fn lookup(&self, session: &str, path: &str) -> Result<Lookup, String> {
        let p = fsvc::normalize(Path::new(path));
        let k = key(&p);
        if !self.reported.lock().get(session).is_some_and(|s| s.contains(&k)) {
            return Err("No edits recorded for this file".into());
        }
        let original = {
            let all = self.snapshots.lock();
            match all.get(session).and_then(|m| m.get(&k)) {
                None => return Ok(Lookup::NoCopy),
                Some(Snapshot::Binary) => return Ok(Lookup::Ready(GitDiff::Binary)),
                Some(Snapshot::TooLarge) => return Ok(Lookup::Ready(GitDiff::TooLarge)),
                Some(Snapshot::Missing) => String::new(),
                Some(Snapshot::Text(t)) => t.clone(),
            }
        };
        Ok(Lookup::Ready(match read_current(&p) {
            Ok(modified) => GitDiff::Text { original, modified },
            Err(d) => d,
        }))
    }

    /// Drops one file's copy, or every copy of the session (`path` = None).
    pub fn forget(&self, session: &str, path: Option<&str>) {
        let mut all = self.snapshots.lock();
        let mut reported = self.reported.lock();
        match path {
            None => {
                all.remove(session);
                reported.remove(session);
            }
            Some(p) => {
                let k = key(&fsvc::normalize(Path::new(p)));
                if let Some(m) = all.get_mut(session) {
                    m.remove(&k);
                }
                if let Some(s) = reported.get_mut(session) {
                    s.remove(&k);
                }
            }
        }
    }
}

/// Unique per app instance (a second instance never starts: single-instance plugin).
pub fn pipe_name() -> String {
    format!("{PIPE_PREFIX}{}-{}", std::process::id(), &uuid::Uuid::new_v4().simple().to_string()[..8])
}

/// Accepts hook connections forever on a background thread. `handle` runs for each message
/// (it may take a snapshot) before the hook gets its ack.
pub fn start_server(name: String, handle: impl Fn(HookMessage) + Send + Sync + 'static) {
    let handle = std::sync::Arc::new(handle);
    std::thread::Builder::new()
        .name("claude-hook-pipe".into())
        .spawn(move || {
            let wname = wide(&name);
            loop {
                // The default DACL lets only this user (and admins/SYSTEM) write to the pipe.
                let h = unsafe {
                    CreateNamedPipeW(
                        PCWSTR(wname.as_ptr()),
                        PIPE_ACCESS_DUPLEX,
                        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                        PIPE_UNLIMITED_INSTANCES,
                        4096,
                        4096,
                        0,
                        None,
                    )
                };
                if h == INVALID_HANDLE_VALUE || h.is_invalid() {
                    crate::applog::error("claude-hook", "pipe: CreateNamedPipeW failed (retrying in 5 s)");
                    std::thread::sleep(Duration::from_secs(5));
                    continue;
                }
                let connected = match unsafe { ConnectNamedPipe(h, None) } {
                    Ok(()) => true,
                    Err(e) => e.code() == ERROR_PIPE_CONNECTED.to_hresult(),
                };
                if !connected {
                    unsafe {
                        let _ = CloseHandle(h);
                    }
                    continue;
                }
                let handle = handle.clone();
                let raw = h.0 as isize;
                std::thread::spawn(move || {
                    // Owns the handle from here on (closed when `file` drops).
                    let mut file = unsafe { File::from_raw_handle(raw as *mut std::ffi::c_void) };
                    if let Some(msg) = read_message(&mut file) {
                        handle(msg);
                    }
                    let _ = file.write_all(b"k");
                    unsafe {
                        let h = windows::Win32::Foundation::HANDLE(raw as *mut std::ffi::c_void);
                        let _ = FlushFileBuffers(h);
                        let _ = DisconnectNamedPipe(h);
                    }
                });
            }
        })
        .expect("spawn claude-hook-pipe");
}

fn read_message(file: &mut File) -> Option<HookMessage> {
    let mut len = [0u8; 4];
    file.read_exact(&mut len).ok()?;
    let len = u32::from_le_bytes(len) as usize;
    if len == 0 || len > MAX_MESSAGE {
        return None;
    }
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf).ok()?;
    serde_json::from_slice(&buf).ok()
}

// ---------------------------------------------------------------------------------------------
// Installing the hook in Claude Code's user settings
// ---------------------------------------------------------------------------------------------

/// `~/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`).
pub fn claude_settings_path() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(dir).join("settings.json"));
    }
    std::env::var_os("USERPROFILE").map(|h| PathBuf::from(h).join(".claude").join("settings.json"))
}

/// The command Claude Code runs. Unquoted when possible, so it works the same in Git Bash,
/// cmd and PowerShell (a quoted path followed by arguments is a syntax error in PowerShell).
pub fn hook_command(exe: &Path) -> String {
    let p = exe.to_string_lossy().replace('\\', "/");
    if p.contains(' ') {
        format!("\"{p}\" {HOOK_ARG}")
    } else {
        format!("{p} {HOOK_ARG}")
    }
}

/// Our entries, including those of this app before it was renamed (n-terminal-tauri), which are replaced.
fn is_ours(hook: &Value) -> bool {
    hook.get("command")
        .and_then(Value::as_str)
        .is_some_and(|c| c.contains(HOOK_ARG) && (c.contains("s-terminal") || c.contains("n-terminal-tauri")))
}

/// Our hook entries in `settings` point at `command`, with nothing else of the user's changed.
/// Returns the new settings, or None when they are already up to date.
pub fn merge_hooks(settings: &Value, command: &str) -> Option<Value> {
    let mut out = settings.clone();
    let root = out.as_object_mut()?;
    let hooks = root.entry("hooks").or_insert_with(|| json!({}));
    let hooks = hooks.as_object_mut()?;
    let wanted: [(&str, Option<&str>); 8] = [
        ("PreToolUse", Some(EDIT_TOOLS)),
        ("PostToolUse", Some(EDIT_TOOLS)),
        ("Stop", None),
        ("UserPromptSubmit", None),
        // Claude's status per terminal (waiting for you / claude exited).
        ("PermissionRequest", None),
        ("Notification", Some("permission_prompt|elicitation_dialog|elicitation_url_dialog|quota_auto_resume_stale")),
        ("SessionEnd", None),
        // Claude's session id as soon as it starts, for `claude --resume` after a restart.
        ("SessionStart", None),
    ];
    for (event, matcher) in wanted {
        let list = hooks.entry(event).or_insert_with(|| json!([]));
        let Some(list) = list.as_array_mut() else { continue };
        // Remove our old entries (e.g. the app moved), keep everything else as it was.
        for group in list.iter_mut() {
            if let Some(inner) = group.get_mut("hooks").and_then(Value::as_array_mut) {
                inner.retain(|h| !is_ours(h));
            }
        }
        list.retain(|g| g.get("hooks").and_then(Value::as_array).is_none_or(|a| !a.is_empty()));
        let entry = json!([{ "type": "command", "command": command, "timeout": 5 }]);
        list.push(match matcher {
            Some(m) => json!({ "matcher": m, "hooks": entry }),
            None => json!({ "hooks": entry }),
        });
    }
    (out != *settings).then_some(out)
}

/// Adds/updates our hook entries in Claude Code's user settings. The first time it changes the
/// file it keeps a backup next to it (settings.json.s-terminal.bak).
pub fn install(exe: &Path) -> Result<bool, String> {
    let path = claude_settings_path().ok_or("No home folder")?;
    let command = hook_command(exe);
    let current: Value = match std::fs::read(&path) {
        Ok(buf) => serde_json::from_slice(&buf).map_err(|e| format!("{} is not valid JSON ({e}); not changed", path.display()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(e.to_string()),
    };
    if !current.is_object() {
        return Err(format!("{} is not a JSON object; not changed", path.display()));
    }
    let Some(next) = merge_hooks(&current, &command) else {
        return Ok(false);
    };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let backup = path.with_extension("json.s-terminal.bak");
    if path.exists() && !backup.exists() {
        std::fs::copy(&path, &backup).map_err(|e| e.to_string())?;
    }
    let mut text = serde_json::to_string_pretty(&next).map_err(|e| e.to_string())?;
    text.push('\n');
    let tmp = path.with_extension("json.s-terminal.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const CMD: &str = "D:/x/s-terminal.exe --claude-hook";

    #[test]
    fn adds_hooks_and_keeps_other_settings() {
        let s = json!({ "permissions": { "allow": ["Bash(ls)"] }, "effortLevel": "high" });
        let out = merge_hooks(&s, CMD).unwrap();
        assert_eq!(out["permissions"], s["permissions"]);
        assert_eq!(out["effortLevel"], "high");
        assert_eq!(out["hooks"]["PreToolUse"][0]["matcher"], EDIT_TOOLS);
        assert_eq!(out["hooks"]["PreToolUse"][0]["hooks"][0]["command"], CMD);
        assert_eq!(out["hooks"]["PostToolUse"][0]["hooks"][0]["timeout"], 5);
        assert!(out["hooks"]["Stop"][0].get("matcher").is_none());
        assert_eq!(out["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"], CMD);
        assert!(out["hooks"]["UserPromptSubmit"][0].get("matcher").is_none());
        assert!(out["hooks"]["PermissionRequest"][0].get("matcher").is_none());
        assert_eq!(out["hooks"]["Notification"][0]["matcher"], "permission_prompt|elicitation_dialog|elicitation_url_dialog|quota_auto_resume_stale");
        assert_eq!(out["hooks"]["SessionEnd"][0]["hooks"][0]["command"], CMD);
        assert!(out["hooks"]["SessionStart"][0].get("matcher").is_none());
        assert_eq!(out["hooks"]["SessionStart"][0]["hooks"][0]["command"], CMD);
        // Second run: nothing to change.
        assert!(merge_hooks(&out, CMD).is_none());
    }

    #[test]
    fn keeps_user_hooks_and_replaces_ours() {
        let s = json!({ "hooks": { "PreToolUse": [
            { "matcher": "Bash", "hooks": [{ "type": "command", "command": "my-check.sh" }] },
            { "matcher": EDIT_TOOLS, "hooks": [{ "type": "command", "command": "C:/old/n-terminal-tauri.exe --claude-hook", "timeout": 5 }] }
        ] } });
        let out = merge_hooks(&s, CMD).unwrap();
        let pre = out["hooks"]["PreToolUse"].as_array().unwrap();
        assert_eq!(pre.len(), 2);
        assert_eq!(pre[0]["hooks"][0]["command"], "my-check.sh");
        assert_eq!(pre[1]["hooks"][0]["command"], CMD);
    }

    #[test]
    fn reads_hook_input() {
        let input = json!({
            "session_id": "abc", "hook_event_name": "PreToolUse", "cwd": "D:\\proj",
            "tool_name": "Edit", "tool_input": { "file_path": "D:\\proj\\a.ts", "old_string": "x", "new_string": "y" }
        });
        let m = message_from_hook("s1", &input).unwrap();
        assert_eq!(m.path.as_deref(), Some("D:\\proj\\a.ts"));
        assert_eq!(m.tool.as_deref(), Some("Edit"));
        let bash = json!({ "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": { "command": "ls" } });
        assert!(message_from_hook("s1", &bash).is_none());
        let stop = json!({ "hook_event_name": "Stop" });
        assert_eq!(message_from_hook("s1", &stop).unwrap().event, "Stop");
        let prompt = json!({ "hook_event_name": "UserPromptSubmit", "prompt": "secret plans" });
        let m = message_from_hook("s1", &prompt).unwrap();
        assert_eq!(m.event, "UserPromptSubmit");
        assert!(!serde_json::to_string(&m).unwrap().contains("secret"));
    }

    #[test]
    fn reads_status_hooks() {
        let perm = json!({ "hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": { "command": "rm -rf x" } });
        let m = message_from_hook("s1", &perm).unwrap();
        assert_eq!((m.event.as_str(), m.detail.as_deref()), ("PermissionRequest", Some("Bash")));
        assert!(!serde_json::to_string(&m).unwrap().contains("rm -rf"));
        let note = json!({ "hook_event_name": "Notification", "notification_type": "permission_prompt",
            "message": "Claude needs your permission to use Bash" });
        let m = message_from_hook("s1", &note).unwrap();
        assert_eq!(m.detail.as_deref(), Some("permission_prompt"));
        assert_eq!(m.text.as_deref(), Some("Claude needs your permission to use Bash"));
        let long = json!({ "hook_event_name": "Notification", "notification_type": "elicitation_dialog", "message": "ก".repeat(500) });
        assert_eq!(message_from_hook("s1", &long).unwrap().text.unwrap().chars().count(), MAX_TEXT_CHARS);
        // Other notification types are not forwarded (Stop already says "done").
        let idle = json!({ "hook_event_name": "Notification", "notification_type": "idle_prompt", "message": "waiting" });
        assert!(message_from_hook("s1", &idle).is_none());
        let end = json!({ "hook_event_name": "SessionEnd", "reason": "prompt_input_exit" });
        assert_eq!(message_from_hook("s1", &end).unwrap().event, "SessionEnd");
    }

    #[test]
    fn forwards_claude_session_ids() {
        let start = json!({ "hook_event_name": "SessionStart", "session_id": "0f6c2a8e-1b2c-4d5e-8f90-123456789abc",
            "source": "startup", "cwd": "D:\\proj" });
        let m = message_from_hook("s1", &start).unwrap();
        assert_eq!(m.event, "SessionStart");
        assert_eq!(m.detail.as_deref(), Some("startup"));
        assert_eq!(m.cwd.as_deref(), Some("D:\\proj"));
        assert_eq!(m.claude_session.as_deref(), Some("0f6c2a8e-1b2c-4d5e-8f90-123456789abc"));
        // Every event carries it.
        let stop = json!({ "hook_event_name": "Stop", "session_id": "abc-123", "transcript_path": "C:/u/.claude/projects/p/abc-123.jsonl" });
        let m = message_from_hook("s1", &stop).unwrap();
        assert_eq!(m.claude_session.as_deref(), Some("abc-123"));
        assert_eq!(m.transcript.as_deref(), Some("C:/u/.claude/projects/p/abc-123.jsonl"));
        // Anything that is not a plain id never reaches the shell.
        for bad in ["x; rm -rf /", "a b", "", "'quoted'", &"a".repeat(65)] {
            let m = message_from_hook("s1", &json!({ "hook_event_name": "Stop", "session_id": bad })).unwrap();
            assert!(m.claude_session.is_none(), "{bad}");
        }
    }

    #[test]
    fn resolves_paths() {
        assert_eq!(resolve_path("/d/proj/a.ts", None).unwrap(), PathBuf::from("D:\\proj\\a.ts"));
        assert_eq!(resolve_path("src\\a.ts", Some("D:\\proj")).unwrap(), PathBuf::from("D:\\proj\\src\\a.ts"));
        assert!(resolve_path("a.ts", None).is_none());
    }

    #[test]
    fn hook_command_quotes_only_paths_with_spaces() {
        assert_eq!(hook_command(Path::new("C:\\a\\s-terminal.exe")), "C:/a/s-terminal.exe --claude-hook");
        assert_eq!(hook_command(Path::new("C:\\Program Files\\s-terminal.exe")), "\"C:/Program Files/s-terminal.exe\" --claude-hook");
    }

    #[test]
    fn pipe_round_trip_waits_for_the_handler() {
        let name = pipe_name();
        let (tx, rx) = std::sync::mpsc::channel();
        start_server(name.clone(), move |m| {
            std::thread::sleep(Duration::from_millis(100)); // e.g. taking a snapshot
            tx.send(m).unwrap();
        });
        let msg = HookMessage {
            session: "s1".into(),
            event: "PreToolUse".into(),
            tool: Some("Write".into()),
            path: Some("D:\\p\\ไฟล์.txt".into()),
            ..Default::default()
        };
        // Several hooks at once (parallel tool calls / several terminals).
        let clients: Vec<_> = (0..4)
            .map(|_| {
                let (n, m) = (name.clone(), msg.clone());
                std::thread::spawn(move || send(&n, &m).unwrap())
            })
            .collect();
        for c in clients {
            c.join().unwrap();
        }
        // send() returned only after the handler ran: every message is already there.
        for _ in 0..4 {
            assert_eq!(rx.try_recv().unwrap(), msg);
        }
    }

    #[test]
    fn diff_against_snapshot() {
        let dir = std::env::temp_dir().join(format!("nterm-hook-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.txt");
        std::fs::write(&f, "before\n").unwrap();
        let t = EditTracker::default();
        let p = f.to_string_lossy().to_string();
        assert!(t.lookup("s", &p).is_err()); // never reported: refused
        t.report("s", &f);
        assert!(matches!(t.lookup("s", &p), Ok(Lookup::NoCopy)));
        t.snapshot("s", &f);
        std::fs::write(&f, "after\n").unwrap();
        t.snapshot("s", &f); // second edit keeps the first copy
        match t.lookup("s", &p).unwrap() {
            Lookup::Ready(GitDiff::Text { original, modified }) => {
                assert_eq!(original, "before\n");
                assert_eq!(modified, "after\n");
            }
            _ => panic!("expected text"),
        }
        t.forget("s", None);
        assert!(t.lookup("s", &p).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
