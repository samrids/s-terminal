//! Past Claude Code sessions of a project (owner decision 2026-12-13), so one can be resumed in a
//! new terminal (`claude --resume <id>`).
//!
//! Claude Code keeps each session as `<projects>/<encoded folder>/<session id>.jsonl`, where the
//! folder is the one `claude` ran in with every character but ASCII letters and digits replaced by
//! `-` (so a project's subfolders sit in folders whose names start with the project's). The name
//! is lossy, so a session counts only if the folder recorded in it is inside the project.
//!
//! From each transcript only the end is read (titles and the folder are written again on every
//! turn) and the renderer gets metadata only: the id, the session title (Claude's own `ai-title`,
//! or the `/rename` name), the folder, the git branch, where it ran and when it last changed;
//! never a prompt or a reply.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;

use crate::claude_context::scan_back;
use crate::claude_hook::is_claude_session_id;
use crate::fsvc;

/// Sessions listed per project (newest first).
const MAX_LISTED: usize = 50;
/// Transcripts read per request (some turn out to be empty or in another folder).
const MAX_READ: usize = 150;
/// Read at most this much from the end of a transcript.
const TAIL_BYTES: u64 = 2 * 1024 * 1024;
/// The first folder is in the first few lines.
const HEAD_BYTES: u64 = 256 * 1024;
const MAX_TITLE_CHARS: usize = 200;
/// Claude Code shortens long folder names (and adds a hash); compare only this much then.
const MAX_DIR_CHARS: usize = 200;

/// What the renderer gets for one session.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    /// The `/rename` name, else Claude's own title; None if it has neither yet.
    pub title: Option<String>,
    /// The folder the session runs in (where `claude --resume` finds it).
    pub cwd: String,
    pub cwd_exists: bool,
    pub branch: Option<String>,
    /// Last change, in ms since the Unix epoch.
    pub modified: u64,
    /// Where it ran: "cli", "claude-vscode", "claude-desktop", ...
    pub entrypoint: Option<String>,
}

/// What the end of a transcript says.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Tail {
    custom_title: Option<String>,
    ai_title: Option<String>,
    /// Claude's working folder at the end (it follows `cd` in its shell).
    cwd: Option<String>,
    /// The session was moved to this folder.
    relocated: Option<String>,
    /// The folder `claude` started in (from the start of the file): where `--resume` finds it.
    launch: Option<String>,
    branch: Option<String>,
    entrypoint: Option<String>,
    /// It has a message (a session that was opened and left has none).
    message: bool,
    /// The newest turn's block of title lines has been read (it starts with `last-prompt`).
    turn_read: bool,
}

impl Tail {
    fn done(&self) -> bool {
        self.cwd.is_some() && self.message && self.turn_read
    }

    /// One line, newest first. Some(()) once everything is known.
    fn line(&mut self, line: &[u8]) -> Option<()> {
        let has = |n: &[u8]| line.windows(n.len()).any(|w| w == n);
        if has(b"\"type\":\"last-prompt\"") {
            if self.custom_title.is_some() || self.ai_title.is_some() {
                self.turn_read = true;
            }
        } else if has(b"\"type\":\"custom-title\"") {
            if self.custom_title.is_none() {
                self.custom_title = parse(line).and_then(|v| clean_title(v.get("customTitle")));
            }
        } else if has(b"\"type\":\"ai-title\"") {
            if self.ai_title.is_none() {
                self.ai_title = parse(line).and_then(|v| clean_title(v.get("aiTitle")));
            }
        } else if has(b"\"relocatedCwd\":\"") {
            if self.relocated.is_none() {
                self.relocated = parse(line).and_then(|v| str_of(&v, "relocatedCwd"));
            }
        } else {
            let message = has(b"\"type\":\"user\"") || has(b"\"type\":\"assistant\"");
            let wanted = self.cwd.is_none() || self.branch.is_none() || self.entrypoint.is_none();
            if (message && !self.message) || (wanted && has(b"\"cwd\":\"")) {
                if let Some(v) = parse(line) {
                    if v.get("isSidechain").and_then(Value::as_bool) != Some(true) {
                        self.message |= matches!(v.get("type").and_then(Value::as_str), Some("user" | "assistant"));
                        if self.cwd.is_none() {
                            self.cwd = str_of(&v, "cwd");
                        }
                        if self.branch.is_none() {
                            self.branch = str_of(&v, "gitBranch").filter(|b| b != "HEAD");
                        }
                        if self.entrypoint.is_none() {
                            self.entrypoint = str_of(&v, "entrypoint");
                        }
                    }
                }
            }
        }
        self.done().then_some(())
    }
}

fn parse(line: &[u8]) -> Option<Value> {
    serde_json::from_slice(line).ok()
}

fn str_of(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty() && s.len() <= 4096).map(str::to_string)
}

/// One line of plain text, at most MAX_TITLE_CHARS.
fn clean_title(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?;
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let one: String = one.chars().filter(|c| !c.is_control()).take(MAX_TITLE_CHARS).collect();
    (!one.is_empty()).then_some(one)
}

/// Claude Code's folder name for a working directory.
pub fn encode_dir(path: &str) -> String {
    path.trim_end_matches(['\\', '/']).chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// The folder `name` (in Claude's projects folder) may hold sessions of `project` or a subfolder.
fn dir_may_match(name: &str, encoded: &str) -> bool {
    let (name, enc) = (name.to_ascii_lowercase(), encoded.to_ascii_lowercase());
    if name == enc || name.starts_with(&format!("{enc}-")) {
        return true;
    }
    let short: String = enc.chars().take(MAX_DIR_CHARS).collect();
    enc.chars().count() > MAX_DIR_CHARS && name.starts_with(&short)
}

/// Reads the end of one transcript, and the folder `claude` started in from its start.
pub fn read_tail(path: &Path) -> std::io::Result<Tail> {
    let mut tail = Tail::default();
    scan_back(path, TAIL_BYTES, |l| tail.line(l))?;
    tail.launch = match tail.relocated.clone() {
        Some(r) => Some(r),
        None => first_cwd(path)?,
    };
    Ok(tail)
}

/// The first working folder recorded in a transcript (the first lines carry it).
fn first_cwd(path: &Path) -> std::io::Result<Option<String>> {
    let mut head = Vec::new();
    std::fs::File::open(path)?.take(HEAD_BYTES).read_to_end(&mut head)?;
    Ok(head
        .split(|b| *b == b'\n')
        .filter(|l| l.windows(7).any(|w| w == b"\"cwd\":\""))
        .filter_map(parse)
        .find(|v| v.get("isSidechain").and_then(Value::as_bool) != Some(true) && str_of(v, "cwd").is_some())
        .and_then(|v| str_of(&v, "cwd")))
}

/// path -> (size, mtime, what it said): unchanged files are not read again.
type Cache = HashMap<PathBuf, (u64, SystemTime, Tail)>;
fn cache() -> &'static Mutex<Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    CACHE.get_or_init(Mutex::default)
}

fn cached_tail(path: &Path, len: u64, mtime: SystemTime) -> Option<Tail> {
    if let Some((l, m, t)) = cache().lock().get(path) {
        if *l == len && *m == mtime {
            return Some(t.clone());
        }
    }
    let tail = read_tail(path).ok()?;
    cache().lock().insert(path.to_path_buf(), (len, mtime, tail.clone()));
    Some(tail)
}

/// Sessions that ran in `project` or a folder inside it, newest first.
pub fn list(project: &Path, projects_dir: &Path) -> Vec<SessionInfo> {
    let encoded = encode_dir(&project.to_string_lossy());
    let mut files: Vec<(SystemTime, u64, PathBuf, String)> = Vec::new();
    for dir in std::fs::read_dir(projects_dir).into_iter().flatten().flatten() {
        let name = dir.file_name().to_string_lossy().into_owned();
        if !dir_may_match(&name, &encoded) || !dir.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        for f in std::fs::read_dir(dir.path()).into_iter().flatten().flatten() {
            let path = f.path();
            if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("jsonl")) {
                continue;
            }
            let Some(id) = path.file_stem().map(|s| s.to_string_lossy().into_owned()).filter(|s| is_claude_session_id(s)) else {
                continue;
            };
            let Ok(meta) = f.metadata() else { continue };
            if meta.is_file() {
                files.push((meta.modified().unwrap_or(UNIX_EPOCH), meta.len(), path, id));
            }
        }
    }
    files.sort_by_key(|f| std::cmp::Reverse(f.0));
    let mut out = Vec::new();
    for (mtime, len, path, id) in files.into_iter().take(MAX_READ) {
        let Some(tail) = cached_tail(&path, len, mtime) else { continue };
        let Some(cwd) = tail.launch.or(tail.cwd).filter(|c| tail.message && fsvc::is_within(project, Path::new(c))) else {
            continue;
        };
        out.push(SessionInfo {
            id,
            title: tail.custom_title.or(tail.ai_title),
            cwd_exists: Path::new(&cwd).is_dir(),
            cwd,
            branch: tail.branch,
            modified: mtime.duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
            entrypoint: tail.entrypoint,
        });
        if out.len() >= MAX_LISTED {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn line(v: Value) -> String {
        v.to_string()
    }

    #[test]
    fn encodes_folders_like_claude_code() {
        assert_eq!(encode_dir(r"D:\Users\samrid.so\Documents\n-terminal-tauri"), "D--Users-samrid-so-Documents-n-terminal-tauri");
        assert_eq!(encode_dir(r"C:\xampp\htdocs\csr_aor\"), "C--xampp-htdocs-csr-aor");
        assert!(dir_may_match("c--xampp-htdocs-csr-aor", "C--xampp-htdocs-csr-aor"));
        assert!(dir_may_match("C--xampp-htdocs-csr-aor-newCSR", "C--xampp-htdocs-csr-aor"));
        assert!(!dir_may_match("C--xampp-htdocs-csr-aorx", "C--xampp-htdocs-csr-aor"));
        assert!(!dir_may_match("C--xampp-htdocs", "C--xampp-htdocs-csr-aor"));
    }

    #[test]
    fn reads_title_folder_and_branch_from_the_end() {
        let mut tail = Tail::default();
        let cwd = r"D:\p\sub";
        let lines = [
            line(json!({ "type": "user", "cwd": r"D:\p", "gitBranch": "old", "entrypoint": "cli" })),
            line(json!({ "type": "last-prompt", "lastPrompt": "first" })),
            line(json!({ "type": "ai-title", "aiTitle": "Old title" })),
            line(json!({ "type": "user", "cwd": cwd, "gitBranch": "main", "entrypoint": "cli", "message": {} })),
            line(json!({ "type": "assistant", "cwd": cwd, "isSidechain": true, "gitBranch": "side" })),
            line(json!({ "type": "last-prompt", "lastPrompt": "second" })),
            line(json!({ "type": "custom-title", "customTitle": "  Fix the\nlogin  " })),
            line(json!({ "type": "ai-title", "aiTitle": "New title" })),
            line(json!({ "type": "file-history-snapshot" })),
        ];
        let mut finished = false;
        for l in lines.iter().rev() {
            if tail.line(l.as_bytes()).is_some() {
                finished = true;
                break;
            }
        }
        assert!(finished);
        assert_eq!(tail.custom_title.as_deref(), Some("Fix the login"));
        assert_eq!(tail.ai_title.as_deref(), Some("New title"));
        assert_eq!(tail.cwd.as_deref(), Some(cwd));
        assert_eq!(tail.branch.as_deref(), Some("main"));
        assert_eq!(tail.entrypoint.as_deref(), Some("cli"));
    }

    #[test]
    fn lists_sessions_of_a_project_and_its_subfolders() {
        let root = std::env::temp_dir().join(format!("nterm-sessions-{}", std::process::id()));
        let projects = root.join("projects");
        let project = root.join("work").join("app");
        let sub = project.join("api");
        std::fs::create_dir_all(&sub).unwrap();
        let write = |cwd: &Path, id: &str, title: Option<&str>| {
            let dir = projects.join(encode_dir(&cwd.to_string_lossy()));
            std::fs::create_dir_all(&dir).unwrap();
            let mut text = format!(
                "{}\n{}",
                line(json!({ "type": "user", "cwd": cwd.to_string_lossy(), "gitBranch": "main" })),
                // Claude `cd`s somewhere else later: the session still resumes from where it started.
                line(json!({ "type": "assistant", "cwd": cwd.join("deeper").to_string_lossy(), "gitBranch": "main" }))
            );
            if let Some(t) = title {
                text = format!(
                    "{text}\n{}\n{}",
                    line(json!({ "type": "last-prompt", "lastPrompt": "hi" })),
                    line(json!({ "type": "ai-title", "aiTitle": t }))
                );
            }
            std::fs::write(dir.join(format!("{id}.jsonl")), format!("{text}\n")).unwrap();
        };
        write(&project, "aaa", Some("Root session"));
        write(&sub, "bbb", None);
        // Same encoded name as `app`'s, but another folder: left out.
        let other = root.join("work").join("app_");
        std::fs::create_dir_all(&other).unwrap();
        write(&other, "ccc", Some("Elsewhere"));
        // No message: left out.
        let empty = projects.join(encode_dir(&project.to_string_lossy()));
        std::fs::write(empty.join("ddd.jsonl"), line(json!({ "type": "mode", "cwd": project.to_string_lossy() }))).unwrap();
        // Not a plain session id: left out.
        std::fs::write(empty.join("bad id.jsonl"), "").unwrap();

        let mut found = list(&project, &projects);
        found.sort_by(|a, b| a.id.cmp(&b.id));
        let ids: Vec<&str> = found.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, ["aaa", "bbb"]);
        assert_eq!(found[0].title.as_deref(), Some("Root session"));
        assert_eq!(found[1].title, None);
        assert_eq!(found[1].cwd, sub.to_string_lossy());
        assert!(found[1].cwd_exists);
        assert_eq!(found[0].branch.as_deref(), Some("main"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
