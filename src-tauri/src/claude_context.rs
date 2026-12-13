//! How full Claude's context is, per terminal (owner decision 2026-12-06).
//!
//! Every hook message carries `transcript_path`: Claude Code's JSONL transcript of the session.
//! Each `assistant` line has the API usage of that request; its prompt size
//! (input + cache creation + cache read tokens) is how much context the conversation uses now.
//! The app reads only the end of the file, finds the newest usage, and sends the renderer the
//! numbers (never any content). A compaction (`compact_boundary`) after the newest usage means the
//! size is unknown until the next request.
//!
//! The transcript is only read if it is a `.jsonl` file inside Claude Code's own `projects`
//! folder (next to the settings file the hook is installed in).
//!
//! While a turn runs, the same reads also work out what Claude is doing right now
//! (claude_activity.rs): the running tool and a short subject, never any output.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::Value;

use crate::claude_activity::{self, Activity, ActivityEvent};
use crate::fsvc;

/// Read backwards at most this much (a long tool result can make one line large).
const MAX_SCAN_BYTES: u64 = 16 * 1024 * 1024;
/// The newest reply and the results after it are near the end.
const MAX_ACTIVITY_BYTES: u64 = 4 * 1024 * 1024;
const CHUNK: u64 = 256 * 1024;
/// Hook messages often come in bursts (Pre/PostToolUse, Stop): read once after the burst.
const DEBOUNCE: Duration = Duration::from_millis(400);
/// While a turn runs, the transcript is re-read this often when it changed (Bash-only turns send
/// no hook, and the activity should follow Claude closely).
const TURN_REFRESH: Duration = Duration::from_millis(1500);

/// What the renderer gets (event "claude:context").
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ContextEvent {
    pub session_id: String,
    /// Prompt size of Claude's newest request; None = unknown (compacted, or nothing yet).
    pub tokens: Option<u64>,
    /// The model's context window, in tokens.
    pub window: Option<u64>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Usage {
    pub tokens: u64,
    pub model: Option<String>,
    /// The session asked for the 1M-token context (`[1m]` in the requested model).
    pub asked_1m: bool,
}

#[derive(Debug, PartialEq)]
pub enum Scan {
    Found(Usage),
    /// A compaction came after the newest usage.
    Compacted,
    Nothing,
}

/// Context window of a model id, in tokens. Every current model has 1M; Haiku 4.5 and the
/// models before the 4.6 generation have 200K (models list cached 2026-11-03).
pub fn context_window(model: &str, asked_1m: bool, tokens: u64) -> u64 {
    const M1: u64 = 1_000_000;
    const K200: u64 = 200_000;
    if asked_1m || tokens > K200 {
        return M1;
    }
    let m = model.to_ascii_lowercase();
    let older = m.starts_with("claude-3")
        || ["opus-4-5", "sonnet-4-5", "haiku-4-5", "opus-4-1", "opus-4-0", "sonnet-4-0", "opus-4-2", "sonnet-4-2"]
            .iter()
            .any(|v| m.contains(v))
        || m == "claude-opus-4"
        || m == "claude-sonnet-4"
        || m.starts_with("claude-opus-4-2025")
        || m.starts_with("claude-sonnet-4-2025");
    if older { K200 } else { M1 }
}

fn as_u64(v: Option<&Value>) -> u64 {
    v.and_then(Value::as_u64).unwrap_or(0)
}

/// One transcript line: Some(scan) if it decides the answer, None to keep looking further back.
pub fn scan_line(line: &[u8]) -> Option<Scan> {
    // Cheap filters before parsing (most lines are tool results / attachments).
    let has_usage = memchr_find(line, b"\"usage\"");
    let has_compact = memchr_find(line, b"compact_boundary");
    if !has_usage && !has_compact {
        return None;
    }
    let v: Value = serde_json::from_slice(line).ok()?;
    match v.get("type").and_then(Value::as_str) {
        Some("system") if v.get("subtype").and_then(Value::as_str) == Some("compact_boundary") => Some(Scan::Compacted),
        Some("assistant") => {
            if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
                return None;
            }
            let msg = v.get("message")?;
            let model = msg.get("model").and_then(Value::as_str).map(str::to_string);
            // Error placeholders written by Claude Code itself carry no real usage.
            if model.as_deref() == Some("<synthetic>") {
                return None;
            }
            let u = msg.get("usage")?;
            let tokens = as_u64(u.get("input_tokens"))
                + as_u64(u.get("cache_creation_input_tokens"))
                + as_u64(u.get("cache_read_input_tokens"));
            if tokens == 0 {
                return None;
            }
            let asked_1m =
                v.get("requestedModel").and_then(Value::as_str).is_some_and(|r| r.to_ascii_lowercase().contains("[1m]"));
            Some(Scan::Found(Usage { tokens, model, asked_1m }))
        }
        _ => None,
    }
}

fn memchr_find(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// The newest usage in a transcript, reading backwards from the end.
pub fn scan_transcript(path: &Path) -> std::io::Result<Scan> {
    Ok(scan_back(path, MAX_SCAN_BYTES, scan_line)?.unwrap_or(Scan::Nothing))
}

/// What Claude is doing now, from the end of the transcript. None = nothing known.
pub fn scan_activity(path: &Path) -> std::io::Result<Option<Activity>> {
    let mut scanner = claude_activity::Scanner::default();
    Ok(match scan_back(path, MAX_ACTIVITY_BYTES, |l| scanner.line(l))? {
        Some(answer) => answer,
        None => scanner.finish(),
    })
}

/// Feeds the lines of the last `max` bytes of a file to `f`, newest first, until it returns Some.
pub(crate) fn scan_back<T>(path: &Path, max: u64, mut f: impl FnMut(&[u8]) -> Option<T>) -> std::io::Result<Option<T>> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let stop = len.saturating_sub(max);
    let mut pos = len;
    // Bytes of a line that started before the chunk read so far.
    let mut carry: Vec<u8> = Vec::new();
    while pos > stop {
        let start = pos.saturating_sub(CHUNK).max(stop);
        let mut buf = vec![0u8; (pos - start) as usize];
        file.seek(SeekFrom::Start(start))?;
        file.read_exact(&mut buf)?;
        buf.extend_from_slice(&carry);
        let mut lines: Vec<&[u8]> = buf.split(|b| *b == b'\n').collect();
        // The first piece may be the end of a line that starts in an earlier chunk.
        let first = if start > 0 { Some(lines.remove(0)) } else { None };
        for line in lines.iter().rev() {
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if let Some(s) = f(line) {
                return Ok(Some(s));
            }
        }
        carry = first.map(<[u8]>::to_vec).unwrap_or_default();
        pos = start;
    }
    Ok(None)
}

/// Claude Code's `projects` folder (transcripts live there), next to its settings file.
pub(crate) fn projects_dir() -> Option<PathBuf> {
    crate::claude_hook::claude_settings_path().and_then(|p| p.parent().map(|d| d.join("projects")))
}

/// Only a `.jsonl` file inside Claude Code's projects folder.
pub fn allowed_transcript(path: &str, projects: &Path) -> Option<PathBuf> {
    let p = Path::new(path);
    if !p.is_absolute() || !p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jsonl")) {
        return None;
    }
    let p = fsvc::normalize(p);
    let root = fsvc::normalize(projects);
    let (pl, rl) = (p.to_string_lossy().to_lowercase(), root.to_string_lossy().to_lowercase());
    let inside = pl.strip_prefix(&rl).is_some_and(|rest| rest.starts_with('\\') && !rest.contains("\\..\\"));
    (inside && p.is_file()).then_some(p)
}

#[derive(Default)]
struct State {
    /// session -> transcript (latest reported).
    transcripts: HashMap<String, PathBuf>,
    /// Sessions with a read scheduled.
    pending: HashSet<String>,
    /// Sessions in a turn (re-read every TURN_REFRESH).
    in_turn: HashSet<String>,
    /// session -> (file size, mtime) of the last read, and what was sent.
    last: HashMap<String, ((u64, Option<SystemTime>), ContextEvent)>,
    /// session -> activity last sent (only while a turn runs).
    activity: HashMap<String, Option<Activity>>,
}

#[derive(Clone)]
pub struct ContextTracker {
    state: Arc<Mutex<State>>,
    emit: Arc<dyn Fn(ContextEvent) + Send + Sync>,
    emit_activity: Arc<dyn Fn(ActivityEvent) + Send + Sync>,
    alive: Arc<dyn Fn(&str) -> bool + Send + Sync>,
}

impl ContextTracker {
    /// `emit` / `emit_activity` send events to the renderer; `alive` says whether a terminal
    /// session still exists.
    pub fn new(
        emit: impl Fn(ContextEvent) + Send + Sync + 'static,
        emit_activity: impl Fn(ActivityEvent) + Send + Sync + 'static,
        alive: impl Fn(&str) -> bool + Send + Sync + 'static,
    ) -> Self {
        let t = Self { state: Arc::default(), emit: Arc::new(emit), emit_activity: Arc::new(emit_activity), alive: Arc::new(alive) };
        let bg = t.clone();
        std::thread::Builder::new()
            .name("claude-context".into())
            .spawn(move || loop {
                std::thread::sleep(TURN_REFRESH);
                let sessions: Vec<(String, Option<PathBuf>)> = {
                    let st = bg.state.lock();
                    st.in_turn.iter().map(|s| (s.clone(), st.transcripts.get(s).cloned())).collect()
                };
                // Read here, not through schedule(): no thread per tick, and an unchanged file
                // costs one metadata call.
                for (s, path) in sessions {
                    if !(bg.alive)(&s) {
                        bg.forget(&s);
                    } else if let Some(path) = path {
                        bg.read(&s, &path);
                    }
                }
            })
            .expect("spawn claude-context");
        t
    }

    /// A hook message arrived for `session`: remember its transcript and read it soon.
    pub fn note(&self, session: &str, transcript: Option<&str>, event: &str) {
        let Some(projects) = projects_dir() else { return };
        let path = transcript.and_then(|t| allowed_transcript(t, &projects));
        {
            let mut st = self.state.lock();
            if let Some(p) = path {
                st.transcripts.insert(session.to_string(), p);
            }
            match event {
                "UserPromptSubmit" => {
                    st.in_turn.insert(session.to_string());
                }
                "Stop" => {
                    // The renderer clears the activity on Stop; the next turn sends it again.
                    st.in_turn.remove(session);
                    st.activity.remove(session);
                }
                _ => {}
            }
        }
        if event == "SessionEnd" {
            self.forget(session);
            (self.emit)(ContextEvent { session_id: session.to_string(), tokens: None, window: None, model: None });
            return;
        }
        self.schedule(session);
    }

    fn forget(&self, session: &str) {
        let mut st = self.state.lock();
        st.transcripts.remove(session);
        st.pending.remove(session);
        st.in_turn.remove(session);
        st.last.remove(session);
        st.activity.remove(session);
    }

    fn schedule(&self, session: &str) {
        {
            let mut st = self.state.lock();
            if !st.transcripts.contains_key(session) || !st.pending.insert(session.to_string()) {
                return;
            }
        }
        let t = self.clone();
        let session = session.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(DEBOUNCE);
            let path = {
                let mut st = t.state.lock();
                st.pending.remove(&session);
                st.transcripts.get(&session).cloned()
            };
            if let Some(path) = path {
                t.read(&session, &path);
            }
        });
    }

    fn read(&self, session: &str, path: &Path) {
        let Ok(meta) = std::fs::metadata(path) else { return };
        let stamp = (meta.len(), meta.modified().ok());
        if self.state.lock().last.get(session).is_some_and(|(s, _)| *s == stamp) {
            return; // unchanged since the last read
        }
        let ev = match scan_transcript(path) {
            Ok(Scan::Found(u)) => {
                let window = context_window(u.model.as_deref().unwrap_or(""), u.asked_1m, u.tokens);
                ContextEvent { session_id: session.to_string(), tokens: Some(u.tokens), window: Some(window), model: u.model }
            }
            Ok(_) => ContextEvent { session_id: session.to_string(), tokens: None, window: None, model: None },
            Err(_) => return,
        };
        let in_turn = self.state.lock().in_turn.contains(session);
        let activity = if in_turn { scan_activity(path).ok() } else { None };
        let (changed, activity_changed) = {
            let mut st = self.state.lock();
            if !st.transcripts.contains_key(session) {
                return; // forgotten meanwhile (SessionEnd)
            }
            let changed = st.last.get(session).is_none_or(|(_, prev)| *prev != ev);
            st.last.insert(session.to_string(), (stamp, ev.clone()));
            // Only while the turn still runs (Stop may have come in meanwhile).
            let activity_changed = match activity {
                Some(a) if st.in_turn.contains(session) && st.activity.get(session) != Some(&a) => {
                    st.activity.insert(session.to_string(), a.clone());
                    Some(a)
                }
                _ => None,
            };
            (changed, activity_changed)
        };
        if !(self.alive)(session) {
            return;
        }
        if changed {
            (self.emit)(ev);
        }
        if let Some(a) = activity_changed {
            let (tool, subject, more) = match a {
                Some(Activity::Tool { tool, subject, more }) => (Some(tool), subject, more),
                // Thinking, or nothing known (e.g. compacted): no tool running.
                Some(Activity::Thinking) | None => (None, None, 0),
            };
            (self.emit_activity)(ActivityEvent { session_id: session.to_string(), tool, subject, more });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn line(v: Value) -> String {
        serde_json::to_string(&v).unwrap()
    }

    fn assistant(model: &str, input: u64, created: u64, read: u64) -> String {
        line(json!({ "type": "assistant", "isSidechain": false, "message": { "model": model, "content": [],
            "usage": { "input_tokens": input, "cache_creation_input_tokens": created, "cache_read_input_tokens": read, "output_tokens": 50 } } }))
    }

    #[test]
    fn windows() {
        assert_eq!(context_window("claude-opus-5-5", false, 10), 1_000_000);
        assert_eq!(context_window("claude-sonnet-4-6", false, 10), 1_000_000);
        assert_eq!(context_window("claude-haiku-4-5", false, 10), 200_000);
        assert_eq!(context_window("claude-sonnet-4-5-20250929", false, 10), 200_000);
        assert_eq!(context_window("claude-sonnet-4-5-20250929", true, 10), 1_000_000);
        assert_eq!(context_window("claude-sonnet-4-5-20250929", false, 300_000), 1_000_000);
        assert_eq!(context_window("some-future-model", false, 10), 1_000_000);
    }

    #[test]
    fn newest_usage_wins_and_compaction_resets() {
        let dir = std::env::temp_dir().join(format!("nterm-ctx-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("s.jsonl");
        let big = line(json!({ "type": "user", "message": { "content": "x".repeat(600_000) } }));
        let sidechain = line(json!({ "type": "assistant", "isSidechain": true,
            "message": { "model": "claude-haiku-4-5", "usage": { "input_tokens": 9 } } }));
        let synthetic = line(json!({ "type": "assistant", "message": { "model": "<synthetic>", "usage": { "input_tokens": 1 } } }));
        let text = [
            assistant("claude-opus-5-5", 1, 1, 1),
            big.clone(),
            assistant("claude-opus-5-5", 4, 1222, 192015),
            big,
            sidechain,
            synthetic,
            "not json".into(),
        ]
        .join("\r\n");
        std::fs::write(&f, &text).unwrap();
        // Crosses several chunks and a line longer than one chunk.
        match scan_transcript(&f).unwrap() {
            Scan::Found(u) => {
                assert_eq!(u.tokens, 4 + 1222 + 192015);
                assert_eq!(u.model.as_deref(), Some("claude-opus-5-5"));
            }
            other => panic!("{other:?}"),
        }
        let compacted = format!("{text}\n{}\n", line(json!({ "type": "system", "subtype": "compact_boundary" })));
        std::fs::write(&f, compacted).unwrap();
        assert_eq!(scan_transcript(&f).unwrap(), Scan::Compacted);
        std::fs::write(&f, "").unwrap();
        assert_eq!(scan_transcript(&f).unwrap(), Scan::Nothing);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_transcripts_in_claude_projects() {
        let dir = std::env::temp_dir().join(format!("nterm-ctx-allow-{}", std::process::id()));
        let projects = dir.join("projects");
        std::fs::create_dir_all(projects.join("D--proj")).unwrap();
        let ok = projects.join("D--proj").join("a.jsonl");
        std::fs::write(&ok, "").unwrap();
        std::fs::write(dir.join("b.jsonl"), "").unwrap();
        std::fs::write(projects.join("D--proj").join("c.txt"), "").unwrap();
        assert!(allowed_transcript(&ok.to_string_lossy(), &projects).is_some());
        assert!(allowed_transcript(&ok.to_string_lossy().to_uppercase(), &projects).is_some());
        assert!(allowed_transcript(&dir.join("b.jsonl").to_string_lossy(), &projects).is_none());
        let escape = format!("{}\\D--proj\\..\\..\\b.jsonl", projects.display());
        assert!(allowed_transcript(&escape, &projects).is_none());
        assert!(allowed_transcript(&projects.join("D--proj").join("c.txt").to_string_lossy(), &projects).is_none());
        assert!(allowed_transcript("a.jsonl", &projects).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
