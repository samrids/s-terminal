//! Files that change while Claude is working (owner decision 2026-12-04, "watch during the turn").
//!
//! Claude often changes files through Bash (`echo >> file`, `sed -i`, scripts), which the
//! Edit/Write hooks never see. So from UserPromptSubmit until Stop the folder Claude runs in is
//! watched recursively, and every file that changes is reported as edited by that terminal.
//! Files the Edit/Write hooks already report are skipped here (no double counting), and so are
//! `.git`, `node_modules` and anything git ignores (build output).

use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;

/// Changes that arrive this long after Stop still count (writes flushed late).
const STOP_GRACE: Duration = Duration::from_millis(1500);
/// Batch window: one report per file, however many write events it caused.
const BATCH: Duration = Duration::from_millis(300);
/// An Edit/Write hook for the same file this recently means the hook already reported it.
const HOOK_COVERS: Duration = Duration::from_secs(3);
/// A file reported this recently is not reported again: one burst of writes can span two batches
/// when the machine is busy.
const REPORTED_COVERS: Duration = Duration::from_secs(2);
/// At most this many files per batch (a script that rewrites a whole tree).
const MAX_PER_BATCH: usize = 200;
const SKIP_DIRS: [&str; 2] = [".git", "node_modules"];
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

type Report = dyn Fn(&str, &Path) + Send + Sync;

struct Turn {
    root: PathBuf,
    _watcher: RecommendedWatcher,
    /// Bumped by every prompt, so a late Stop grace timer does not end a newer turn.
    generation: u64,
    /// Edit/Write in progress (PreToolUse seen, PostToolUse not yet).
    hook_pending: HashSet<String>,
    /// Edit/Write finished at.
    hook_done: HashMap<String, Instant>,
    /// Reported by this watcher at.
    reported: HashMap<String, Instant>,
}

struct Inner {
    turns: Mutex<HashMap<String, Turn>>,
    tx: Mutex<mpsc::Sender<(String, PathBuf)>>,
}

#[derive(Clone)]
pub struct TurnWatcher {
    inner: Arc<Inner>,
}

fn key(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

fn in_skipped_dir(p: &Path) -> bool {
    p.components().any(|c| matches!(c, Component::Normal(n) if SKIP_DIRS.iter().any(|s| n.eq_ignore_ascii_case(s))))
}

/// Which of `paths` git ignores in the repository at `root` (lowercased). Empty when `root` is
/// not a repository or git is missing.
pub fn git_ignored(root: &Path, paths: &[PathBuf]) -> HashSet<String> {
    let mut out = HashSet::new();
    if paths.is_empty() {
        return out;
    }
    let child = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["check-ignore", "-z", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    let Ok(mut child) = child else { return out };
    if let Some(mut stdin) = child.stdin.take() {
        for p in paths {
            let _ = stdin.write_all(p.to_string_lossy().as_bytes());
            let _ = stdin.write_all(b"\0");
        }
    }
    if let Ok(o) = child.wait_with_output() {
        for s in o.stdout.split(|b| *b == 0).filter(|s| !s.is_empty()) {
            out.insert(String::from_utf8_lossy(s).replace('/', "\\").to_lowercase());
        }
    }
    out
}

impl TurnWatcher {
    /// `report(session, file)` runs for every file changed during a turn of that session.
    pub fn new(report: impl Fn(&str, &Path) + Send + Sync + 'static) -> Self {
        let (tx, rx) = mpsc::channel::<(String, PathBuf)>();
        let inner = Arc::new(Inner { turns: Mutex::new(HashMap::new()), tx: Mutex::new(tx) });
        let worker = inner.clone();
        let report: Arc<Report> = Arc::new(report);
        std::thread::Builder::new()
            .name("claude-turn-watch".into())
            .spawn(move || batch_loop(&worker, &rx, &report))
            .expect("spawn claude-turn-watch");
        Self { inner }
    }

    /// The user sent a prompt: watch `root` until Stop.
    pub fn start(&self, session: &str, root: &Path) {
        let mut turns = self.inner.turns.lock();
        if let Some(t) = turns.get_mut(session) {
            if key(&t.root) == key(root) {
                t.generation += 1;
                return;
            }
        }
        let tx = self.inner.tx.lock().clone();
        let s = session.to_string();
        let handler = move |res: notify::Result<notify::Event>| {
            let Ok(ev) = res else { return };
            if matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(_)) {
                for p in ev.paths {
                    let _ = tx.send((s.clone(), p));
                }
            }
        };
        let Ok(mut watcher) = notify::recommended_watcher(handler) else { return };
        if watcher.watch(root, RecursiveMode::Recursive).is_err() {
            return;
        }
        let generation = turns.get(session).map_or(0, |t| t.generation + 1);
        turns.insert(
            session.to_string(),
            Turn {
                root: root.to_path_buf(),
                _watcher: watcher,
                generation,
                hook_pending: HashSet::new(),
                hook_done: HashMap::new(),
                reported: HashMap::new(),
            },
        );
    }

    /// Claude finished its turn: stop watching shortly after (late writes still count).
    pub fn stop(&self, session: &str) {
        let Some(generation) = self.inner.turns.lock().get(session).map(|t| t.generation) else { return };
        let inner = self.inner.clone();
        let s = session.to_string();
        std::thread::spawn(move || {
            std::thread::sleep(STOP_GRACE);
            let mut turns = inner.turns.lock();
            if turns.get(&s).is_some_and(|t| t.generation == generation) {
                turns.remove(&s);
            }
        });
    }

    /// The terminal closed (or its list was cleared for good).
    pub fn end(&self, session: &str) {
        self.inner.turns.lock().remove(session);
    }

    /// An Edit/Write hook for `path` (so the watcher does not report it a second time).
    pub fn note_hook(&self, session: &str, path: &Path, pre: bool) {
        if let Some(t) = self.inner.turns.lock().get_mut(session) {
            let k = key(path);
            if pre {
                t.hook_pending.insert(k);
            } else {
                t.hook_pending.remove(&k);
                t.hook_done.insert(k, Instant::now());
            }
        }
    }
}

fn batch_loop(inner: &Inner, rx: &mpsc::Receiver<(String, PathBuf)>, report: &Arc<Report>) {
    let mut pending: HashMap<String, Vec<PathBuf>> = HashMap::new();
    let mut since: Option<Instant> = None;
    loop {
        let wait = since.map_or(Duration::from_secs(3600), |t| BATCH.saturating_sub(t.elapsed()));
        match rx.recv_timeout(wait) {
            Ok((session, path)) => {
                if !in_skipped_dir(&path) {
                    let list = pending.entry(session).or_default();
                    if !list.iter().any(|p| key(p) == key(&path)) {
                        list.push(path);
                    }
                    since.get_or_insert_with(Instant::now);
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                for (session, paths) in pending.drain() {
                    flush(inner, &session, paths, report);
                }
                since = None;
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

fn flush(inner: &Inner, session: &str, paths: Vec<PathBuf>, report: &Arc<Report>) {
    let root = {
        let mut turns = inner.turns.lock();
        let Some(t) = turns.get_mut(session) else { return };
        t.hook_done.retain(|_, at| at.elapsed() < HOOK_COVERS);
        t.reported.retain(|_, at| at.elapsed() < REPORTED_COVERS);
        let covered = |p: &PathBuf| {
            let k = key(p);
            t.hook_pending.contains(&k) || t.hook_done.contains_key(&k) || t.reported.contains_key(&k)
        };
        let files: Vec<PathBuf> = paths.into_iter().filter(|p| !covered(p) && p.is_file()).collect();
        if files.is_empty() {
            return;
        }
        let now = Instant::now();
        for p in &files {
            t.reported.insert(key(p), now);
        }
        (t.root.clone(), files)
    };
    let (root, files) = root;
    let ignored = git_ignored(&root, &files);
    for p in files.iter().filter(|p| !ignored.contains(&key(p))).take(MAX_PER_BATCH) {
        report(session, p);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("nterm-watch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn skips_git_and_node_modules() {
        assert!(in_skipped_dir(Path::new("D:\\p\\.git\\index")));
        assert!(in_skipped_dir(Path::new("D:\\p\\web\\node_modules\\x\\a.js")));
        assert!(!in_skipped_dir(Path::new("D:\\p\\src\\gitignore.rs")));
    }

    #[test]
    fn asks_git_what_is_ignored() {
        let d = temp_dir("ignore");
        let ok = Command::new("git").arg("-C").arg(&d).args(["init", "-q"]).creation_flags(CREATE_NO_WINDOW).status();
        if !ok.is_ok_and(|s| s.success()) {
            return; // git not installed
        }
        std::fs::write(d.join(".gitignore"), "target/\n*.log\n").unwrap();
        let files = [d.join("target").join("out.bin"), d.join("a.log"), d.join("src").join("main.rs")];
        let ignored = git_ignored(&d, &files);
        assert!(ignored.contains(&key(&files[0])));
        assert!(ignored.contains(&key(&files[1])));
        assert!(!ignored.contains(&key(&files[2])));
        // Not a repository: nothing is ignored.
        let plain = temp_dir("plain");
        assert!(git_ignored(&plain, &[plain.join("a.log")]).is_empty());
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&plain);
    }

    #[test]
    fn reports_files_changed_during_a_turn_once() {
        let d = temp_dir("turn");
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::create_dir_all(d.join("node_modules")).unwrap();
        let (tx, rx) = mpsc::channel::<String>();
        let tx = Mutex::new(tx);
        let w = TurnWatcher::new(move |s, p| {
            let _ = tx.lock().send(format!("{s}|{}", p.file_name().unwrap().to_string_lossy()));
        });
        std::fs::write(d.join("before.txt"), "x").unwrap(); // before the turn: not reported
        // Let its events settle before watching (Windows can deliver them late on a busy machine).
        std::thread::sleep(Duration::from_secs(1));
        w.start("s1", &d);
        let a = d.join("src").join("a.txt");
        for i in 0..5 {
            std::fs::write(&a, format!("line {i}")).unwrap(); // many writes, one report
        }
        std::fs::write(d.join("node_modules").join("dep.js"), "x").unwrap();
        // An Edit/Write in progress (PreToolUse seen): the hook reports it, not the watcher.
        // PostToolUse comes only after the batch, so the check does not depend on HOOK_COVERS
        // outlasting a slow event delivery.
        let edited = d.join("by-edit-tool.txt");
        w.note_hook("s1", &edited, true);
        std::fs::write(&edited, "x").unwrap();
        // Wait for the report (slow when the machine is busy, e.g. right after a build), then
        // make sure nothing else follows.
        let first = rx.recv_timeout(Duration::from_secs(5)).expect("a.txt reported");
        std::thread::sleep(Duration::from_millis(700));
        let mut got = vec![first];
        got.extend(rx.try_iter());
        assert_eq!(got, vec!["s1|a.txt".to_string()], "files reported during the turn");
        w.note_hook("s1", &edited, false);
        // After Stop (+ grace) nothing more is reported.
        w.stop("s1");
        std::thread::sleep(STOP_GRACE + Duration::from_millis(300));
        std::fs::write(d.join("after.txt"), "x").unwrap();
        std::thread::sleep(Duration::from_millis(700));
        assert!(rx.try_iter().next().is_none());
        let _ = std::fs::remove_dir_all(&d);
    }
}
