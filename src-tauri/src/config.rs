//! Config file: the Rust port of src/main/store.ts. Same file and schema as the Electron build
//! (%APPDATA%\n-terminal\config.json), validated/migrated on load and on every save.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use parking_lot::Mutex;
use serde_json::{json, Map, Value};

use crate::shell::ShellKind;

/// v2 (2026-12-04): project groups. v3 (2026-12-08): snippets (older files load with none).
pub const CONFIG_VERSION: i64 = 3;
/// Snippet limits (same as SNIPPET_LIMITS in src/shared/types.ts).
const SNIPPET_MAX_COUNT: usize = 200;
const SNIPPET_MAX_NAME: usize = 100;
const SNIPPET_MAX_TEXT: usize = 4000;
const SIDEBAR_MIN_WIDTH: f64 = 160.0;
const SIDEBAR_MAX_WIDTH: f64 = 640.0;
const SAVE_DEBOUNCE: Duration = Duration::from_millis(300);
const RENDERERS: [&str; 3] = ["auto", "webgl", "dom"];
/// Terminal color schemes (same list as TERMINAL_THEMES in src/shared/types.ts).
const TERMINAL_THEMES: [&str; 7] = ["dark-modern", "dark-plus", "campbell", "one-half-dark", "solarized-dark", "dracula", "tokyo-night"];

/// Thai-readable font defaults (keep in sync with DEFAULT_SETTINGS in src/shared/types.ts).
/// Consolas comes before Leelawadee UI: where Cascadia Mono is missing (e.g. Windows Server) the
/// cells must come from a monospace font, not from the proportional Leelawadee UI (wide, spaced-out
/// cells). Thai still comes from Leelawadee UI, since neither Cascadia Mono nor Consolas has Thai.
const FONT_FAMILY: &str = "'Cascadia Mono', Consolas, 'Leelawadee UI', monospace";
/// The default before 0.2.7; a saved copy of it is moved to FONT_FAMILY (same look where Cascadia
/// Mono is installed). A font list the user typed is kept as it is.
const OLD_FONT_FAMILY: &str = "'Cascadia Mono', 'Leelawadee UI', Consolas, monospace";
const FONT_SIZE: i64 = 16;
const LINE_HEIGHT: f64 = 1.2;

fn default_settings() -> Value {
    json!({
        "defaultShell": "pwsh",
        "fontFamily": FONT_FAMILY,
        "fontSize": FONT_SIZE,
        "lineHeight": LINE_HEIGHT,
        "renderer": "auto",
        "terminalTheme": "dark-modern",
        "useConptyDll": true,
        "sidebarWidth": 240,
        "notifications": true,
        "notifyCommands": true,
        "globalHotkey": crate::hotkey::DEFAULT,
        "restoreOutput": true,
        "resumeClaude": true,
    })
}

fn default_config() -> Value {
    json!({ "version": CONFIG_VERSION, "groups": [], "projects": [], "tabs": [], "snippets": [], "settings": default_settings() })
}

fn non_empty_str(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str).filter(|s| !s.is_empty())
}
fn positive(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite() && *n > 0.0)
}
fn is_abs_path(v: Option<&Value>) -> Option<&str> {
    non_empty_str(v).filter(|s| s.len() < 4096 && Path::new(s).is_absolute())
}
fn color(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
        .filter(|s| s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit()))
}
fn id(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
        .filter(|s| (1..=64).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'))
}
fn order(v: Option<&Value>, index: usize) -> Value {
    match v.and_then(Value::as_u64) {
        Some(n) => json!(n),
        None => json!(index),
    }
}
fn truncate(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

pub fn sanitize_settings(raw: Option<&Value>) -> Value {
    let empty = Map::new();
    let s = raw.and_then(Value::as_object).unwrap_or(&empty);
    let d = default_settings();
    let pick = |k: &str, ok: bool| if ok { s[k].clone() } else { d[k].clone() };
    let shell_ok = s.get("defaultShell").and_then(Value::as_str).and_then(ShellKind::parse).is_some();
    let renderer_ok = s.get("renderer").and_then(Value::as_str).is_some_and(|r| RENDERERS.contains(&r));
    json!({
        "defaultShell": pick("defaultShell", shell_ok),
        "fontFamily": match non_empty_str(s.get("fontFamily")).map(str::trim).filter(|f| !f.is_empty()) {
            Some(f) if f == OLD_FONT_FAMILY => json!(FONT_FAMILY),
            Some(f) => json!(truncate(f, 512)),
            None => d["fontFamily"].clone(),
        },
        // Same ranges as the Settings dialog (src/renderer/components/SettingsDialog.tsx).
        "fontSize": match positive(s.get("fontSize")) {
            Some(n) => json!(n.clamp(8.0, 32.0).round() as i64),
            None => d["fontSize"].clone(),
        },
        "lineHeight": match positive(s.get("lineHeight")) {
            Some(n) => json!((n.clamp(0.8, 2.0) * 100.0).round() / 100.0),
            None => d["lineHeight"].clone(),
        },
        "renderer": pick("renderer", renderer_ok),
        "terminalTheme": pick(
            "terminalTheme",
            s.get("terminalTheme").and_then(Value::as_str).is_some_and(|t| TERMINAL_THEMES.contains(&t)),
        ),
        "useConptyDll": pick("useConptyDll", s.get("useConptyDll").is_some_and(Value::is_boolean)),
        "notifications": pick("notifications", s.get("notifications").is_some_and(Value::is_boolean)),
        "notifyCommands": pick("notifyCommands", s.get("notifyCommands").is_some_and(Value::is_boolean)),
        "restoreOutput": pick("restoreOutput", s.get("restoreOutput").is_some_and(Value::is_boolean)),
        "resumeClaude": pick("resumeClaude", s.get("resumeClaude").is_some_and(Value::is_boolean)),
        "globalHotkey": pick(
            "globalHotkey",
            s.get("globalHotkey").and_then(Value::as_str).is_some_and(|h| crate::hotkey::CHOICES.contains(&h)),
        ),
        "sidebarWidth": match positive(s.get("sidebarWidth")) {
            Some(w) => json!(w.clamp(SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH).round() as i64),
            None => d["sidebarWidth"].clone(),
        },
    })
}

/// Snippets: text the user pastes into a terminal from Quick Open. Entries without an id or text
/// are dropped, duplicate ids keep the first, and a missing name becomes the text's first line.
fn sanitize_snippets(raw: Option<&Value>) -> Vec<Value> {
    let mut seen = HashSet::new();
    raw.and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|s| {
                    let r = s.as_object()?;
                    let sid = id(r.get("id"))?;
                    let text = truncate(non_empty_str(r.get("text"))?, SNIPPET_MAX_TEXT);
                    if text.trim().is_empty() || !seen.insert(sid.to_string()) {
                        return None;
                    }
                    let name = non_empty_str(r.get("name"))
                        .map(str::trim)
                        .filter(|n| !n.is_empty())
                        .unwrap_or_else(|| text.trim().lines().next().unwrap_or_default().trim());
                    let mut out = Map::new();
                    out.insert("id".into(), json!(sid));
                    out.insert("name".into(), json!(truncate(name, SNIPPET_MAX_NAME)));
                    out.insert("text".into(), json!(text));
                    if r.get("run") == Some(&Value::Bool(true)) {
                        out.insert("run".into(), json!(true));
                    }
                    Some(Value::Object(out))
                })
                .take(SNIPPET_MAX_COUNT)
                .collect()
        })
        .unwrap_or_default()
}

fn sanitize_group(raw: &Value, index: usize) -> Option<Value> {
    let r = raw.as_object()?;
    let gid = id(r.get("id"))?;
    let mut g = Map::new();
    g.insert("id".into(), json!(gid));
    g.insert("name".into(), json!(non_empty_str(r.get("name")).map(|n| truncate(n, 200)).unwrap_or_else(|| "Group".into())));
    g.insert("collapsed".into(), json!(r.get("collapsed") == Some(&Value::Bool(true))));
    g.insert("order".into(), order(r.get("order"), index));
    if let Some(c) = color(r.get("color")) {
        g.insert("color".into(), json!(c));
    }
    Some(Value::Object(g))
}

fn sanitize_project(raw: &Value, index: usize, group_ids: &HashSet<String>) -> Option<Value> {
    let r = raw.as_object()?;
    let pid = id(r.get("id"))?;
    let path = is_abs_path(r.get("path"))?;
    let mut p = Map::new();
    p.insert("id".into(), json!(pid));
    p.insert("name".into(), json!(non_empty_str(r.get("name")).map(|n| truncate(n, 200)).unwrap_or_else(|| path.into())));
    p.insert("path".into(), json!(path));
    p.insert("collapsed".into(), json!(r.get("collapsed").and_then(Value::as_bool).unwrap_or(false)));
    p.insert("order".into(), order(r.get("order"), index));
    if let Some(c) = color(r.get("color")) {
        p.insert("color".into(), json!(c));
    }
    for key in ["filesOpen", "gitOpen"] {
        if r.get(key) == Some(&Value::Bool(true)) {
            p.insert(key.into(), json!(true));
        }
    }
    if let Some(g) = id(r.get("groupId")).filter(|g| group_ids.contains(*g)) {
        p.insert("groupId".into(), json!(g));
    }
    let snippets = sanitize_snippets(r.get("snippets"));
    if !snippets.is_empty() {
        p.insert("snippets".into(), json!(snippets));
    }
    Some(Value::Object(p))
}

fn sanitize_tab(raw: &Value, index: usize, project_ids: &HashSet<String>) -> Option<Value> {
    let r = raw.as_object()?;
    let tid = id(r.get("id"))?;
    let cwd = is_abs_path(r.get("cwd"))?;
    let project_id = id(r.get("projectId")).filter(|p| project_ids.contains(*p));
    let pinned = r.get("pinned") == Some(&Value::Bool(true));
    let shell = r.get("shell").and_then(Value::as_str).filter(|s| ShellKind::parse(s).is_some()).unwrap_or("pwsh");
    let mut t = Map::new();
    t.insert("id".into(), json!(tid));
    t.insert("projectId".into(), project_id.map_or(Value::Null, |p| json!(p)));
    t.insert("title".into(), json!(non_empty_str(r.get("title")).map(|n| truncate(n, 200)).unwrap_or_else(|| "Terminal".into())));
    t.insert("renamed".into(), json!(r.get("renamed") == Some(&Value::Bool(true))));
    t.insert("cwd".into(), json!(cwd));
    t.insert("shell".into(), json!(shell));
    t.insert("pinned".into(), json!(pinned));
    t.insert("order".into(), order(r.get("order"), index));
    if let Some(c) = color(r.get("color")) {
        t.insert("color".into(), json!(c));
    }
    if let Some(cmd) = non_empty_str(r.get("startupCommand")) {
        t.insert("startupCommand".into(), json!(truncate(cmd, 1000)));
    }
    // Typed into the shell as `claude --resume <id>`: a plain id only.
    if let Some(sid) = r.get("claudeSession").and_then(Value::as_str).filter(|s| crate::claude_hook::is_claude_session_id(s)) {
        t.insert("claudeSession".into(), json!(sid));
    }
    if r.get("kind").and_then(Value::as_str) == Some("file") {
        let fp = is_abs_path(r.get("filePath"))?;
        t.insert("kind".into(), json!("file"));
        t.insert("filePath".into(), json!(fp));
        t.remove("startupCommand");
        t.remove("claudeSession");
    }
    // Only project terminals and pinned tabs are persisted.
    (project_id.is_some() || pinned).then_some(Value::Object(t))
}

fn ids(list: &[Value]) -> HashSet<String> {
    list.iter().filter_map(|v| v["id"].as_str().map(String::from)).collect()
}

/// Validates/migrates whatever is on disk (or comes over IPC) into the current schema.
/// v1 -> v2: project groups were added; a v1 file sanitizes to "no groups".
/// v2 -> v3: snippets were added; a v2 file sanitizes to "no snippets".
pub fn sanitize_config(raw: &Value) -> Value {
    let Some(r) = raw.as_object() else { return default_config() };
    let arr = |k: &str| r.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    let groups: Vec<Value> = arr("groups").iter().enumerate().filter_map(|(i, g)| sanitize_group(g, i)).collect();
    let group_ids = ids(&groups);
    let projects: Vec<Value> =
        arr("projects").iter().enumerate().filter_map(|(i, p)| sanitize_project(p, i, &group_ids)).collect();
    let project_ids = ids(&projects);
    let tabs: Vec<Value> = arr("tabs").iter().enumerate().filter_map(|(i, t)| sanitize_tab(t, i, &project_ids)).collect();
    let tab_ids = ids(&tabs);
    let mut config = json!({
        "version": CONFIG_VERSION,
        "groups": groups,
        "projects": projects,
        "tabs": tabs,
        "snippets": sanitize_snippets(r.get("snippets")),
        "settings": sanitize_settings(r.get("settings")),
    });
    if let Some(active) = id(r.get("activeTabId")).filter(|a| tab_ids.contains(*a)) {
        config["activeTabId"] = json!(active);
    }
    config
}

struct State {
    cache: Option<Value>,
    dirty: bool,
    generation: u64,
    /// config.json could not be read nor moved aside: nothing is written this session, so the
    /// file is never overwritten with an empty config.
    read_only: bool,
}

pub struct ConfigStore {
    dir: PathBuf,
    /// Older config folders, newest first: the first one found is copied once, on first run (read only).
    legacy: Vec<Legacy>,
    state: Mutex<State>,
    write_lock: Mutex<()>,
    /// What to tell the user once the window is up (config.json was damaged and recovered).
    notice: Mutex<Option<String>>,
}

/// The last config.json that loaded fine, copied at every start.
const BACKUP_FILE: &str = "config.bak.json";

fn read_json(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<Value>(text.trim_start_matches('\u{FEFF}')).ok()
}

enum ReadResult {
    Missing,
    Ok(Value),
    /// The file is there but unusable (why, for the log and the user).
    Bad(String),
}

/// Unlike read_json, tells a missing file from a damaged one: a damaged config.json must not be
/// treated as "no config", or the next save would overwrite every project with an empty list.
fn read_config(path: &Path) -> ReadResult {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return ReadResult::Missing,
        Err(e) => return ReadResult::Bad(format!("cannot read it: {e}")),
    };
    let Ok(text) = String::from_utf8(bytes) else { return ReadResult::Bad("it is not UTF-8 text".into()) };
    match serde_json::from_str::<Value>(text.trim_start_matches('\u{FEFF}')) {
        Ok(v) if v.is_object() => ReadResult::Ok(v),
        Ok(_) => ReadResult::Bad("it is not a JSON object".into()),
        Err(e) => ReadResult::Bad(format!("invalid JSON: {e}")),
    }
}

/// Copy through a temp file, so a crash never leaves a half-written copy.
fn copy_atomic(from: &Path, to: &Path) -> std::io::Result<()> {
    let tmp = to.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::copy(from, &tmp)?;
    std::fs::rename(&tmp, to).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// The Electron build's config with this build's font defaults (its other settings are kept).
fn import_legacy(raw: &Value) -> Value {
    let mut config = sanitize_config(raw);
    config["settings"]["fontFamily"] = json!(FONT_FAMILY);
    config["settings"]["fontSize"] = json!(FONT_SIZE);
    config["settings"]["lineHeight"] = json!(LINE_HEIGHT);
    config
}

/// A config folder of an older build.
pub struct Legacy {
    pub dir: PathBuf,
    /// The Electron n-terminal: its font settings are replaced by this build's Thai-readable defaults.
    pub electron: bool,
}

impl ConfigStore {
    pub fn new(dir: PathBuf, legacy: Vec<Legacy>) -> Self {
        Self {
            dir,
            legacy,
            state: Mutex::new(State { cache: None, dirty: false, generation: 0, read_only: false }),
            write_lock: Mutex::new(()),
            notice: Mutex::new(None),
        }
    }

    fn path(&self) -> PathBuf {
        self.dir.join("config.json")
    }

    pub fn load(&self) -> Value {
        let mut st = self.state.lock();
        if let Some(c) = &st.cache {
            return c.clone();
        }
        let path = self.path();
        let (loaded, write_now) = match read_config(&path) {
            ReadResult::Ok(v) => {
                // Kept for the next start, in case this file gets damaged.
                if let Err(e) = copy_atomic(&path, &self.dir.join(BACKUP_FILE)) {
                    crate::applog::warn("config", &format!("cannot back up config.json: {e}"));
                }
                (sanitize_config(&v), false)
            }
            ReadResult::Missing => {
                match self.legacy.iter().find_map(|l| read_json(&l.dir.join("config.json")).map(|v| (l, v))) {
                    // Write our own copy now, so the old file is read only once and never written.
                    Some((l, v)) => (if l.electron { import_legacy(&v) } else { sanitize_config(&v) }, true),
                    None => (default_config(), false),
                }
            }
            ReadResult::Bad(why) => {
                let (config, moved) = self.recover(&path, &why);
                st.read_only = !moved;
                (config, moved)
            }
        };
        st.cache = Some(loaded.clone());
        if write_now {
            st.dirty = true;
            drop(st);
            self.flush("load");
        }
        loaded
    }

    /// config.json is damaged: move it aside (never lose it), then load the backup from the last
    /// start, or start empty. Returns the config and whether the damaged file was moved (if not,
    /// nothing may be written this session).
    fn recover(&self, path: &Path, why: &str) -> (Value, bool) {
        let kept = self.dir.join(format!("config.corrupt-{}.json", crate::applog::file_stamp()));
        let kept_name = kept.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let moved = std::fs::rename(path, &kept).is_ok();
        let backup = match read_config(&self.dir.join(BACKUP_FILE)) {
            ReadResult::Ok(v) => Some(sanitize_config(&v)),
            _ => None,
        };
        crate::applog::error(
            "config",
            &format!(
                "config.json is damaged ({why}); {}; {}",
                if moved { format!("kept as {kept_name}") } else { "could not move it aside, saving is off".into() },
                if backup.is_some() { "loaded config.bak.json" } else { "no usable backup, started empty" }
            ),
        );
        let mut msg = format!("s-terminal could not read its settings file, config.json ({why}).\n\n");
        msg.push_str(&if moved {
            format!("The damaged file was kept as {kept_name} in {}.\n\n", self.dir.display())
        } else {
            "The file could not be moved aside, so nothing will be saved until s-terminal restarts (the file stays as it is).\n\n"
                .to_string()
        });
        msg.push_str(if backup.is_some() {
            "The copy from the last start (config.bak.json) was loaded instead; changes made since then may be missing."
        } else {
            "No backup could be read, so s-terminal started with no projects. A fixed copy of the file can be put back as config.json while s-terminal is closed."
        });
        *self.notice.lock() = Some(msg);
        (backup.unwrap_or_else(default_config), moved)
    }

    /// The message about a recovered config.json, once (loads the config if needed).
    pub fn take_notice(&self) -> Option<String> {
        self.load();
        self.notice.lock().take()
    }

    pub fn settings(&self) -> (ShellKind, bool) {
        let c = self.load();
        let shell = c["settings"]["defaultShell"].as_str().and_then(ShellKind::parse).unwrap_or(ShellKind::Pwsh);
        (shell, c["settings"]["useConptyDll"].as_bool().unwrap_or(true))
    }

    /// Ids of the saved tabs, and whether their terminal output is kept across restarts.
    pub fn saved_tabs(&self) -> (HashSet<String>, bool) {
        let c = self.load();
        let tabs = c["tabs"].as_array().map(|t| ids(t)).unwrap_or_default();
        (tabs, c["settings"]["restoreOutput"].as_bool().unwrap_or(true))
    }

    /// Root folders of the projects currently in the sidebar (file access is limited to these).
    pub fn project_roots(&self) -> Vec<String> {
        let st = self.state.lock();
        st.cache
            .as_ref()
            .and_then(|c| c["projects"].as_array())
            .map(|ps| ps.iter().filter_map(|p| p["path"].as_str().map(String::from)).collect())
            .unwrap_or_default()
    }

    /// Saves are debounced; the file is written atomically (temp file, then rename).
    pub fn save(self: &std::sync::Arc<Self>, raw: &Value) {
        let generation = {
            let mut st = self.state.lock();
            st.cache = Some(sanitize_config(raw));
            st.dirty = true;
            st.generation += 1;
            st.generation
        };
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(SAVE_DEBOUNCE).await;
            let _ = tokio::task::spawn_blocking(move || {
                if me.state.lock().generation == generation {
                    me.flush("async");
                }
            })
            .await;
        });
    }

    /// Write any pending change now (also called right before the app quits).
    pub fn flush(&self, kind: &str) {
        let _w = self.write_lock.lock();
        let text = {
            let mut st = self.state.lock();
            if !st.dirty || st.read_only {
                return;
            }
            st.dirty = false;
            match &st.cache {
                Some(c) => serde_json::to_string_pretty(c).unwrap_or_default(),
                None => return,
            }
        };
        let tmp = self.dir.join(format!("config.json.{}.{kind}.tmp", std::process::id()));
        let res = std::fs::create_dir_all(&self.dir)
            .and_then(|_| std::fs::write(&tmp, text))
            .and_then(|_| std::fs::rename(&tmp, self.path()));
        if let Err(e) = res {
            crate::applog::error("config", &format!("cannot save config.json: {e}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_invalid_entries_and_keeps_valid_ones() {
        let raw = json!({
            "version": 1,
            "projects": [
                { "id": "p1", "name": "A", "path": "C:\\a", "color": "#00ff00", "groupId": "missing" },
                { "id": "bad id!", "path": "C:\\b" },
                { "id": "p3", "path": "relative" }
            ],
            "tabs": [
                { "id": "t1", "projectId": "p1", "cwd": "C:\\a", "shell": "cmd", "claudeSession": "0f6c2a8e-1b2c-4d5e-8f90-123456789abc" },
                { "id": "t2", "projectId": null, "cwd": "C:\\a" },
                { "id": "t3", "projectId": "p1", "cwd": "C:\\a", "kind": "file", "filePath": "C:\\a\\.env", "startupCommand": "x", "claudeSession": "abc" },
                { "id": "t4", "projectId": "p1", "cwd": "C:\\a", "claudeSession": "abc & calc" }
            ],
            "activeTabId": "t2",
            "settings": { "sidebarWidth": 9999, "renderer": "nope", "fontSize": 16, "lineHeight": 7, "fontFamily": "  ", "terminalTheme": "neon" }
        });
        let c = sanitize_config(&raw);
        assert_eq!(c["version"], 3);
        assert_eq!(c["snippets"], json!([]));
        assert_eq!(c["projects"].as_array().unwrap().len(), 1);
        assert!(c["projects"][0].get("groupId").is_none());
        assert_eq!(c["tabs"].as_array().unwrap().len(), 3);
        assert_eq!(c["tabs"][0]["shell"], "cmd");
        assert_eq!(c["tabs"][0]["claudeSession"], "0f6c2a8e-1b2c-4d5e-8f90-123456789abc");
        assert_eq!(c["tabs"][1]["kind"], "file");
        assert!(c["tabs"][1].get("startupCommand").is_none());
        assert!(c["tabs"][1].get("claudeSession").is_none());
        // Not a plain id: dropped (it would be typed into a shell).
        assert!(c["tabs"][2].get("claudeSession").is_none());
        assert!(c.get("activeTabId").is_none());
        assert_eq!(c["settings"]["sidebarWidth"], 640);
        assert_eq!(c["settings"]["renderer"], "auto");
        assert_eq!(c["settings"]["terminalTheme"], "dark-modern");
        assert_eq!(c["settings"]["fontSize"], 16);
        assert_eq!(c["settings"]["lineHeight"], 2.0);
        assert_eq!(c["settings"]["fontFamily"], FONT_FAMILY);
    }

    #[test]
    fn snippets_are_validated() {
        let long = "x".repeat(SNIPPET_MAX_TEXT + 10);
        let raw = json!({
            "projects": [{ "id": "p1", "path": "C:\\a", "snippets": [{ "id": "s1", "name": "Tests", "text": "npm test", "run": true }] }],
            "snippets": [
                { "id": "g1", "name": "  ", "text": "\n  run the tests\nthen fix them" },
                { "id": "g1", "name": "dup", "text": "x" },
                { "id": "bad id!", "name": "n", "text": "x" },
                { "id": "g2", "name": "empty", "text": "   " },
                { "id": "g3", "name": "long", "text": long, "run": "yes" },
                "not an object"
            ]
        });
        let c = sanitize_config(&raw);
        assert_eq!(c["projects"][0]["snippets"], json!([{ "id": "s1", "name": "Tests", "text": "npm test", "run": true }]));
        let s = c["snippets"].as_array().unwrap();
        assert_eq!(s.len(), 2);
        assert_eq!(s[0]["name"], "run the tests", "a missing name becomes the first line");
        assert_eq!(s[1]["text"].as_str().unwrap().chars().count(), SNIPPET_MAX_TEXT);
        assert!(s[1].get("run").is_none());
        // No snippets: the key is left out of the project.
        let bare = sanitize_config(&json!({ "projects": [{ "id": "p1", "path": "C:\\a", "snippets": [] }] }));
        assert!(bare["projects"][0].get("snippets").is_none());
        let many: Vec<Value> = (0..SNIPPET_MAX_COUNT + 5).map(|i| json!({ "id": format!("s{i}"), "text": "x" })).collect();
        assert_eq!(sanitize_config(&json!({ "snippets": many }))["snippets"].as_array().unwrap().len(), SNIPPET_MAX_COUNT);
    }

    #[test]
    fn old_default_font_list_moves_to_the_new_one() {
        let font = |f: &str| sanitize_settings(Some(&json!({ "fontFamily": f })))["fontFamily"].clone();
        assert_eq!(font(OLD_FONT_FAMILY), FONT_FAMILY);
        assert_eq!(font(&format!("  {OLD_FONT_FAMILY} ")), FONT_FAMILY);
        // The user's own list stays.
        assert_eq!(font("'Cascadia Mono', 'Leelawadee UI'"), "'Cascadia Mono', 'Leelawadee UI'");
        assert_eq!(font("Consolas"), "Consolas");
    }

    #[test]
    fn imports_legacy_config_once_with_new_fonts() {
        let base = std::env::temp_dir().join(format!("nterm-cfg-test-{}", std::process::id()));
        let (dir, legacy) = (base.join("new"), base.join("old"));
        std::fs::create_dir_all(&legacy).unwrap();
        let old = json!({ "version": 2, "projects": [{ "id": "p1", "name": "A", "path": "C:\\a" }],
            "settings": { "fontFamily": "Consolas", "fontSize": 14, "defaultShell": "cmd" } });
        let old_text = serde_json::to_string(&old).unwrap();
        std::fs::write(legacy.join("config.json"), &old_text).unwrap();

        let store = ConfigStore::new(dir.clone(), vec![Legacy { dir: legacy.clone(), electron: true }]);
        let c = store.load();
        assert_eq!(c["projects"][0]["id"], "p1");
        assert_eq!(c["settings"]["fontFamily"], FONT_FAMILY);
        assert_eq!(c["settings"]["defaultShell"], "cmd");
        assert!(dir.join("config.json").is_file(), "own copy written");
        assert_eq!(std::fs::read_to_string(legacy.join("config.json")).unwrap(), old_text, "legacy untouched");

        // Our own file wins from now on.
        std::fs::write(legacy.join("config.json"), "{}").unwrap();
        let again = ConfigStore::new(dir, vec![Legacy { dir: legacy, electron: true }]).load();
        assert_eq!(again["projects"][0]["id"], "p1");
        std::fs::remove_dir_all(base).unwrap();
    }

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nterm-cfg-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn corrupt_files(dir: &Path) -> Vec<PathBuf> {
        std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("config.corrupt-"))
            .collect()
    }

    const GOOD: &str = r#"{ "version": 3, "projects": [{ "id": "p1", "name": "A", "path": "C:\\a" }] }"#;

    #[test]
    fn a_good_config_is_backed_up_at_load() {
        let dir = temp_dir("backup");
        std::fs::write(dir.join("config.json"), GOOD).unwrap();
        let c = ConfigStore::new(dir.clone(), vec![]).load();
        assert_eq!(c["projects"][0]["id"], "p1");
        assert_eq!(std::fs::read_to_string(dir.join(BACKUP_FILE)).unwrap(), GOOD);
        assert!(ConfigStore::new(dir.clone(), vec![]).take_notice().is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_config_is_kept_and_the_backup_loaded() {
        let dir = temp_dir("damaged");
        let broken = r#"{ "version": 3, "projects": [ { "id": "p9", }"#;
        std::fs::write(dir.join("config.json"), broken).unwrap();
        std::fs::write(dir.join(BACKUP_FILE), GOOD).unwrap();
        let store = ConfigStore::new(dir.clone(), vec![]);
        let c = store.load();
        assert_eq!(c["projects"][0]["id"], "p1", "loaded from the backup");
        // The damaged file is kept as it was.
        let kept = corrupt_files(&dir);
        assert_eq!(kept.len(), 1);
        assert_eq!(std::fs::read_to_string(&kept[0]).unwrap(), broken);
        // A good config.json is written again right away.
        let written: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("config.json")).unwrap()).unwrap();
        assert_eq!(written["projects"][0]["id"], "p1");
        let notice = store.take_notice().unwrap();
        assert!(notice.contains("config.bak.json"), "{notice}");
        assert!(store.take_notice().is_none(), "told once");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_damaged_config_without_backup_starts_empty_but_is_kept() {
        let dir = temp_dir("nobackup");
        // Valid JSON but not an object counts as damaged too.
        std::fs::write(dir.join("config.json"), "[1, 2]").unwrap();
        let store = ConfigStore::new(dir.clone(), vec![]);
        assert_eq!(store.load(), default_config());
        let kept = corrupt_files(&dir);
        assert_eq!(kept.len(), 1);
        assert_eq!(std::fs::read_to_string(&kept[0]).unwrap(), "[1, 2]");
        assert!(store.take_notice().unwrap().contains("no projects"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn file_stamp_is_safe_for_file_names() {
        let s = crate::applog::file_stamp();
        assert!(s.chars().all(|c| c.is_ascii_digit() || c == '-'), "{s}");
    }

    #[test]
    fn non_object_gives_defaults() {
        assert_eq!(sanitize_config(&json!(null)), default_config());
    }
}
