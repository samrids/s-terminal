//! Git via the git CLI (no library): the Rust port of src/main/git-service.ts. git runs directly
//! (never through a shell), so arguments are never re-parsed. Commands per repository are queued
//! so a background status refresh never races a commit for .git/index.lock.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Serialize;
use tokio::process::Command;

use crate::fsvc::{is_within, normalize, MAX_EDIT_BYTES};

const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);
const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
/// How often the remote is fetched in the background (VS Code's git.autofetchPeriod default).
const AUTO_FETCH: Duration = Duration::from_secs(180);
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct RunResult {
    code: i32,
    stdout: String,
    stderr: String,
}

/// `interactive` false = background work: Git Credential Manager must never pop up a sign-in
/// window the user didn't ask for (the command just fails instead).
async fn run(cwd: &Path, args: &[&str], timeout: Duration, interactive: bool) -> RunResult {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(cwd)
        // Never block on a terminal prompt; Git Credential Manager still shows its own window.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", if interactive { "auto" } else { "never" })
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW);
    match tokio::time::timeout(timeout, cmd.output()).await {
        Err(_) => RunResult { code: 1, stdout: String::new(), stderr: format!("git {} timed out", args.first().unwrap_or(&"")) },
        Ok(Err(e)) => RunResult { code: 1, stdout: String::new(), stderr: e.to_string() },
        Ok(Ok(out)) => RunResult {
            code: out.status.code().unwrap_or(1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        },
    }
}

async fn local(cwd: &Path, args: &[&str]) -> RunResult {
    run(cwd, args, LOCAL_TIMEOUT, true).await
}

fn queues() -> &'static Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>> {
    static Q: OnceLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    Q.get_or_init(Default::default)
}

/// One git command (sequence) at a time per repository; tokio's Mutex is FIFO-fair.
fn repo_lock(repo: &Path) -> Arc<tokio::sync::Mutex<()>> {
    queues().lock().entry(repo.to_string_lossy().to_lowercase()).or_default().clone()
}

/// Repo root (absolute, Windows separators) containing `dir`, or None outside a repository.
pub async fn repo_root(dir: &Path) -> Option<PathBuf> {
    let r = local(dir, &["rev-parse", "--show-toplevel"]).await;
    let out = r.stdout.trim();
    (r.code == 0 && !out.is_empty()).then(|| normalize(&PathBuf::from(out.replace('/', "\\"))))
}

/// Files under `dir` that git tracks or would add (untracked, not ignored), relative to `dir`
/// with Windows separators, for Quick Open. None outside a repository (or without git).
pub async fn list_files(dir: &Path) -> Option<Vec<String>> {
    let r = local(dir, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).await;
    if r.code != 0 {
        return None;
    }
    Some(r.stdout.split('\0').filter(|s| !s.is_empty()).map(|s| s.replace('/', "\\")).collect())
}

/// Repo-relative paths from the renderer: must stay inside the repository and must not look
/// like options. They are always passed after `--` as well.
pub fn assert_repo_paths(root: &Path, paths: &[String]) -> Result<Vec<String>, String> {
    if paths.is_empty() || paths.len() > 5000 {
        return Err("Invalid paths".into());
    }
    paths
        .iter()
        .map(|p| {
            if p.is_empty() || p.contains('\0') || Path::new(p).is_absolute() || p.starts_with('-') || p.starts_with('\\') || p.starts_with('/') {
                return Err("Invalid path".to_string());
            }
            if !is_within(root, &root.join(p)) {
                return Err("Path is outside the repository".to_string());
            }
            Ok(p.clone())
        })
        .collect()
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitFileChange {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    orig_path: Option<String>,
    index: String,
    worktree: String,
    untracked: bool,
    conflicted: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    root: String,
    branch: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    files: Vec<GitFileChange>,
}

fn parse_status(root: &Path, out: &str) -> GitStatus {
    let mut s = GitStatus { root: root.to_string_lossy().into_owned(), branch: None, upstream: None, ahead: 0, behind: 0, files: vec![] };
    let fields: Vec<&str> = out.split('\0').collect();
    let mut i = 0;
    while i < fields.len() {
        let line = fields[i];
        i += 1;
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("# ") {
            let (key, value) = rest.split_once(' ').unwrap_or((rest, ""));
            match key {
                "branch.head" => s.branch = (value != "(detached)").then(|| value.to_string()),
                "branch.upstream" => s.upstream = Some(value.to_string()),
                "branch.ab" => {
                    let mut it = value.split(' ');
                    let a = it.next().and_then(|x| x.strip_prefix('+')).and_then(|x| x.parse().ok());
                    let b = it.next().and_then(|x| x.strip_prefix('-')).and_then(|x| x.parse().ok());
                    if let (Some(a), Some(b)) = (a, b) {
                        s.ahead = a;
                        s.behind = b;
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = line.as_bytes()[0];
        if kind == b'?' {
            s.files.push(GitFileChange { path: line[2..].to_string(), index: ".".into(), worktree: "?".into(), untracked: true, ..Default::default() });
        } else if matches!(kind, b'1' | b'2' | b'u') {
            // 1 XY sub mH mI mW hH hI path | 2 XY ... Xscore path<NUL>orig | u XY sub m1 m2 m3 mW h1 h2 h3 path
            let path_start = match kind {
                b'1' => 8,
                b'2' => 9,
                _ => 10,
            };
            let parts: Vec<&str> = line.splitn(path_start + 1, ' ').collect();
            let xy: Vec<char> = parts.get(1).copied().unwrap_or("..").chars().collect();
            let mut change = GitFileChange {
                path: parts.get(path_start).copied().unwrap_or("").to_string(),
                index: xy.first().unwrap_or(&'.').to_string(),
                worktree: xy.get(1).unwrap_or(&'.').to_string(),
                conflicted: kind == b'u',
                ..Default::default()
            };
            if kind == b'2' {
                change.orig_path = fields.get(i).map(|s| s.to_string());
                i += 1;
            }
            s.files.push(change);
        }
    }
    s
}

pub async fn status(dir: &Path) -> Result<Option<GitStatus>, String> {
    let Some(root) = repo_root(dir).await else { return Ok(None) };
    let lock = repo_lock(&root);
    let _g = lock.lock().await;
    // --no-optional-locks: a background refresh must not take index.lock (VS Code does the same).
    let r = local(&root, &["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]).await;
    if r.code != 0 {
        let msg = r.stderr.trim();
        return Err(if msg.is_empty() { "git status failed".into() } else { msg.into() });
    }
    Ok(Some(parse_status(&root, &r.stdout)))
}

#[derive(Serialize)]
pub struct GitResult {
    ok: bool,
    output: String,
}

fn result(r: RunResult) -> GitResult {
    let output = format!("{}{}", r.stdout, r.stderr).trim().to_string();
    if r.code == 0 {
        GitResult { ok: true, output }
    } else {
        GitResult { ok: false, output: if output.is_empty() { format!("git exited with code {}", r.code) } else { output } }
    }
}

async fn queued_run(root: &Path, args: &[&str], timeout: Duration) -> GitResult {
    let lock = repo_lock(root);
    let _g = lock.lock().await;
    result(run(root, args, timeout, true).await)
}

pub async fn stage(root: &Path, paths: &[String]) -> GitResult {
    let mut args = vec!["add", "-A", "--"];
    args.extend(paths.iter().map(String::as_str));
    queued_run(root, &args, LOCAL_TIMEOUT).await
}

pub async fn stage_all(root: &Path) -> GitResult {
    queued_run(root, &["add", "-A"], LOCAL_TIMEOUT).await
}

pub async fn unstage(root: &Path, paths: Option<&[String]>) -> GitResult {
    let lock = repo_lock(root);
    let _g = lock.lock().await;
    let has_head = local(root, &["rev-parse", "--verify", "-q", "HEAD"]).await.code == 0;
    let targets: Vec<&str> = match paths {
        None => vec!["."],
        Some(p) => p.iter().map(String::as_str).collect(),
    };
    // Before the first commit there is no HEAD to restore from; just drop the paths from the index.
    let mut args: Vec<&str> = if has_head { vec!["restore", "--staged", "--"] } else { vec!["rm", "--cached", "-r", "-q", "--"] };
    args.extend(targets);
    result(local(root, &args).await)
}

pub async fn commit(root: &Path, message: &str) -> GitResult {
    queued_run(root, &["commit", "-m", message], LOCAL_TIMEOUT).await
}

fn last_fetch() -> &'static Mutex<HashMap<String, Instant>> {
    static F: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    F.get_or_init(Default::default)
}

fn mark_fetched(root: &Path) {
    last_fetch().lock().insert(root.to_string_lossy().to_lowercase(), Instant::now());
}

/// Fetch in the background when the last fetch is old enough, so "behind" counts are known
/// without pressing Fetch. Non-interactive and silent; failures are retried next period.
fn auto_fetch(root: &Path) {
    let key = root.to_string_lossy().to_lowercase();
    {
        let mut map = last_fetch().lock();
        if map.get(&key).is_some_and(|t| t.elapsed() < AUTO_FETCH) {
            return;
        }
        map.insert(key, Instant::now());
    }
    let root = root.to_path_buf();
    tauri::async_runtime::spawn(async move {
        let lock = repo_lock(&root);
        let _g = lock.lock().await;
        let _ = run(&root, &["fetch"], NETWORK_TIMEOUT, false).await;
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSync {
    branch: Option<String>,
    upstream: Option<String>,
    ahead: u32,
    behind: u32,
    has_remote: bool,
}

/// Local vs remote for a project, cheap enough to poll for every project in the sidebar (no
/// working-tree scan). Also kicks off a background fetch when one is due.
pub async fn sync(dir: &Path) -> Option<GitSync> {
    let root = repo_root(dir).await?;
    let s = {
        let lock = repo_lock(&root);
        let _g = lock.lock().await;
        let head = local(&root, &["symbolic-ref", "-q", "--short", "HEAD"]).await;
        let branch = (head.code == 0).then(|| head.stdout.trim().to_string()).filter(|b| !b.is_empty());
        let has_remote = !local(&root, &["remote"]).await.stdout.trim().is_empty();
        let mut s = GitSync { branch, upstream: None, ahead: 0, behind: 0, has_remote };
        if s.branch.is_some() {
            let up = local(&root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).await;
            if up.code == 0 {
                s.upstream = Some(up.stdout.trim().to_string());
                let counts = local(&root, &["rev-list", "--left-right", "--count", "HEAD...@{u}"]).await;
                let mut it = counts.stdout.split_whitespace().filter_map(|x| x.parse::<u32>().ok());
                if let (Some(a), Some(b)) = (it.next(), it.next()) {
                    s.ahead = a;
                    s.behind = b;
                }
            }
        }
        s
    };
    if s.upstream.is_some() {
        auto_fetch(&root);
    }
    Some(s)
}

pub async fn fetch(root: &Path) -> GitResult {
    mark_fetched(root);
    queued_run(root, &["fetch", "--prune"], NETWORK_TIMEOUT).await
}

pub async fn pull(root: &Path) -> GitResult {
    mark_fetched(root);
    // Plain `git pull` so the user's pull.rebase / pull.ff settings apply, as in VS Code.
    queued_run(root, &["pull"], NETWORK_TIMEOUT).await
}

pub async fn push(root: &Path) -> GitResult {
    let lock = repo_lock(root);
    let _g = lock.lock().await;
    let upstream = local(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).await;
    if upstream.code == 0 {
        return result(run(root, &["push"], NETWORK_TIMEOUT, true).await);
    }
    // No upstream yet: publish the branch to the first remote (usually "origin").
    let remotes_out = local(root, &["remote"]).await.stdout;
    let remotes: Vec<&str> = remotes_out.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let Some(first) = remotes.first() else {
        return GitResult { ok: false, output: "This repository has no remote to push to.".into() };
    };
    let remote = if remotes.contains(&"origin") { "origin" } else { first };
    result(run(root, &["push", "--set-upstream", remote, "HEAD"], NETWORK_TIMEOUT, true).await)
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum GitDiff {
    Text { original: String, modified: String },
    Binary,
    TooLarge,
}

/// The file as committed in HEAD (None = not in HEAD). The "before" side of a file Claude
/// changed without the Edit/Write tools (no copy was kept).
pub async fn head_text(root: &Path, rel_path: &str) -> Option<String> {
    let lock = repo_lock(root);
    let _g = lock.lock().await;
    show_blob(root, &format!("HEAD:{}", rel_path.replace('\\', "/"))).await
}

async fn show_blob(root: &Path, spec: &str) -> Option<String> {
    let r = local(root, &["show", spec]).await;
    (r.code == 0).then_some(r.stdout)
}

fn is_binary(s: &str) -> bool {
    s.bytes().take(8192).any(|b| b == 0)
}

/// Both sides of a change, as VS Code shows them: staged = HEAD -> index, changes = index -> working tree.
pub async fn diff(root: &Path, rel_path: &str, staged: bool) -> GitDiff {
    let lock = repo_lock(root);
    let _g = lock.lock().await;
    let git_path = rel_path.replace('\\', "/");
    let (original, modified);
    if staged {
        original = show_blob(root, &format!("HEAD:{git_path}")).await.unwrap_or_default();
        modified = show_blob(root, &format!(":{git_path}")).await.unwrap_or_default();
    } else {
        original = match show_blob(root, &format!(":{git_path}")).await {
            Some(s) => s,
            None => show_blob(root, &format!("HEAD:{git_path}")).await.unwrap_or_default(),
        };
        let full = root.join(rel_path);
        match std::fs::metadata(&full) {
            Ok(m) if m.len() > MAX_EDIT_BYTES => return GitDiff::TooLarge,
            Ok(_) => modified = std::fs::read(&full).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default(),
            // Deleted in the working tree.
            Err(_) => modified = String::new(),
        }
    }
    if original.len() as u64 > MAX_EDIT_BYTES || modified.len() as u64 > MAX_EDIT_BYTES {
        return GitDiff::TooLarge;
    }
    if is_binary(&original) || is_binary(&modified) {
        return GitDiff::Binary;
    }
    // Line endings differ between the index (often LF) and the working tree (often CRLF on
    // Windows); compare the text, not the line terminators.
    GitDiff::Text { original: original.replace("\r\n", "\n"), modified: modified.replace("\r\n", "\n") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_v2() {
        let out = "# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaa bbb src/my file.ts\0\
2 R. N... 100644 100644 100644 aaa bbb R100 new.ts\0old.ts\0\
? untracked.txt\0";
        let s = parse_status(Path::new("C:\\r"), out);
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert_eq!((s.ahead, s.behind), (2, 1));
        assert_eq!(s.files.len(), 3);
        assert_eq!(s.files[0].path, "src/my file.ts");
        assert_eq!(s.files[0].worktree, "M");
        assert_eq!(s.files[1].orig_path.as_deref(), Some("old.ts"));
        assert!(s.files[2].untracked);
    }

    #[test]
    fn repo_paths() {
        let root = Path::new("C:\\repo");
        assert!(assert_repo_paths(root, &["src/a.ts".into()]).is_ok());
        assert!(assert_repo_paths(root, &["-rf".into()]).is_err());
        assert!(assert_repo_paths(root, &["..\\x".into()]).is_err());
        assert!(assert_repo_paths(root, &["C:\\x".into()]).is_err());
    }
}
