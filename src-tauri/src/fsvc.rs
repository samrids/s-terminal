//! File access limited to the sidebar's project folders: the Rust port of src/main/fs-service.ts.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;
use serde::Serialize;

/// Files larger than this are not opened in the editor.
pub const MAX_EDIT_BYTES: u64 = 5 * 1024 * 1024;
/// Folders never listed in the tree.
const HIDDEN_NAMES: [&str; 1] = [".git"];
const MAX_ENTRIES: usize = 5000;
const WATCH_DEBOUNCE: Duration = Duration::from_millis(80);

/// Lexical equivalent of node's path.resolve() for an absolute path (no disk access).
pub fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                if !matches!(out.components().next_back(), Some(Component::RootDir) | Some(Component::Prefix(_)) | None) {
                    out.pop();
                }
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn key(p: &Path) -> String {
    p.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase()
}

/// `child` is `root` or inside it (case-insensitive, like Windows paths).
pub fn is_within(root: &Path, child: &Path) -> bool {
    let (r, c) = (key(&normalize(root)), key(&normalize(child)));
    c == r || c.starts_with(&format!("{r}\\"))
}

/// Resolves `p` and checks that it lies inside one of the given project folders.
/// Every file operation from the renderer goes through this.
pub fn assert_in_project(p: &str, roots: &[String]) -> Result<PathBuf, String> {
    let path = Path::new(p);
    if p.is_empty() || p.len() > 4096 || !path.is_absolute() {
        return Err("Invalid path".into());
    }
    let full = normalize(path);
    if roots.iter().any(|r| is_within(Path::new(r), &full)) {
        Ok(full)
    } else {
        Err("Path is outside the project folders".into())
    }
}

/// Like `assert_in_project`, but for an item the user creates, renames or deletes: a project
/// folder itself is refused (it is not ours to rename or delete).
pub fn assert_project_item(p: &str, roots: &[String]) -> Result<PathBuf, String> {
    let full = assert_in_project(p, roots)?;
    if roots.iter().any(|r| key(&normalize(Path::new(r))) == key(&full)) {
        return Err("A project folder itself cannot be changed here".into());
    }
    Ok(full)
}

/// A file or folder name the user typed: one path segment Windows accepts.
pub fn valid_name(name: &str) -> Result<(), String> {
    const RESERVED: [&str; 22] = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2",
        "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if name.trim().is_empty() {
        return Err("A name is required".into());
    }
    if name.chars().count() > 255 {
        return Err("The name is too long".into());
    }
    if name == "." || name == ".." {
        return Err("This name is not allowed".into());
    }
    if let Some(c) = name.chars().find(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (*c as u32) < 32) {
        return Err(format!("A name cannot contain {}", if (c as u32) < 32 { "control characters".to_string() } else { format!("\"{c}\"") }));
    }
    if name.ends_with('.') || name.ends_with(' ') || name.starts_with(' ') {
        return Err("A name cannot start with a space or end with a space or a dot".into());
    }
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    if RESERVED.iter().any(|r| stem.eq_ignore_ascii_case(r)) {
        return Err(format!("\"{stem}\" is a reserved name in Windows"));
    }
    Ok(())
}

/// Creates an empty file or a folder called `name` in `dir`. Never overwrites. Returns its path.
pub fn create_entry(dir: &Path, name: &str, folder: bool) -> Result<PathBuf, String> {
    valid_name(name)?;
    if !dir.is_dir() {
        return Err("The folder no longer exists".into());
    }
    let target = dir.join(name);
    if std::fs::symlink_metadata(&target).is_ok() {
        return Err(format!("\"{name}\" already exists here"));
    }
    if folder {
        std::fs::create_dir(&target).map_err(|e| e.to_string())?;
    } else {
        std::fs::OpenOptions::new().write(true).create_new(true).open(&target).map_err(|e| e.to_string())?;
    }
    Ok(target)
}

/// Renames a file or folder in place (same parent folder). Never replaces another item; a change
/// of case only is allowed. Returns the new path.
pub fn rename_entry(path: &Path, new_name: &str) -> Result<PathBuf, String> {
    valid_name(new_name)?;
    std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    let parent = path.parent().ok_or("Cannot rename this item")?;
    let target = parent.join(new_name);
    let same_item = key(&target) == key(path);
    if !same_item && std::fs::symlink_metadata(&target).is_ok() {
        return Err(format!("\"{new_name}\" already exists here"));
    }
    std::fs::rename(path, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

/// Moves a file or folder to the Recycle Bin (Windows asks first only if it is too big for it).
#[cfg(windows)]
pub fn recycle(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING, FO_DELETE,
        SHFILEOPSTRUCTW,
    };
    std::fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    // pFrom is a list of paths, each ended by NUL, with one more NUL at the end.
    let mut from: Vec<u16> = path.as_os_str().encode_wide().collect();
    from.extend([0, 0]);
    let flags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING;
    let mut op = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: PCWSTR(from.as_ptr()),
        fFlags: flags.0 as u16,
        ..Default::default()
    };
    // SAFETY: `op` and the NUL-terminated `from` buffer live until the call returns.
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 {
        return Err(format!("Could not move it to the Recycle Bin (error {rc:#x})"));
    }
    if op.fAnyOperationsAborted.as_bool() {
        return Err("Cancelled".into());
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn recycle(_path: &Path) -> Result<(), String> {
    Err("Moving to the trash is not supported on this platform".into())
}

#[derive(Serialize)]
pub struct DirEntry {
    name: String,
    path: String,
    kind: &'static str,
}

pub fn list_dir(dir: &Path) -> Result<Vec<DirEntry>, String> {
    let mut entries = Vec::new();
    for it in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let Ok(it) = it else { continue };
        let name = it.file_name().to_string_lossy().into_owned();
        if HIDDEN_NAMES.contains(&name.as_str()) {
            continue;
        }
        let ft = it.file_type().map_err(|e| e.to_string())?;
        let mut is_dir = ft.is_dir();
        if ft.is_symlink() {
            is_dir = std::fs::metadata(it.path()).map(|m| m.is_dir()).unwrap_or(false);
        }
        entries.push(DirEntry { name, path: it.path().to_string_lossy().into_owned(), kind: if is_dir { "dir" } else { "file" } });
        if entries.len() >= MAX_ENTRIES {
            break;
        }
    }
    // Folders first, then files; case-insensitive like Explorer / VS Code.
    entries.sort_by(|a, b| (a.kind != "dir").cmp(&(b.kind != "dir")).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

/// At most this many files per project in Quick Open.
pub const MAX_QUICK_OPEN_FILES: usize = 20_000;
/// Folders a plain (non-git) walk never enters.
const WALK_SKIP: [&str; 2] = [".git", "node_modules"];

/// Files in a project for Quick Open (relative paths, Windows separators).
#[derive(Serialize)]
pub struct FileList {
    pub files: Vec<String>,
    /// More than MAX_QUICK_OPEN_FILES: the rest was left out.
    pub truncated: bool,
}

impl FileList {
    /// Keeps files that exist (git also lists tracked files that were deleted), up to the limit.
    pub fn from_git(root: &Path, files: Vec<String>) -> Self {
        let mut out = Vec::new();
        let mut truncated = false;
        for f in files {
            if out.len() >= MAX_QUICK_OPEN_FILES {
                truncated = true;
                break;
            }
            if root.join(&f).is_file() {
                out.push(f);
            }
        }
        Self { files: out, truncated }
    }
}

/// Every file under `root` (not a git repository), skipping .git and node_modules. Symlinked
/// folders are not followed (no loops).
pub fn walk_files(root: &Path) -> FileList {
    let mut files = Vec::new();
    let mut stack = vec![PathBuf::new()];
    while let Some(rel) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(root.join(&rel)) else { continue };
        for it in rd.flatten() {
            let name = it.file_name();
            let Ok(ft) = it.file_type() else { continue };
            let child = rel.join(&name);
            if ft.is_dir() {
                if !WALK_SKIP.iter().any(|s| name.to_string_lossy().eq_ignore_ascii_case(s)) {
                    stack.push(child);
                }
            } else if ft.is_file() || (ft.is_symlink() && it.path().is_file()) {
                if files.len() >= MAX_QUICK_OPEN_FILES {
                    return FileList { files, truncated: true };
                }
                files.push(child.to_string_lossy().into_owned());
            }
        }
    }
    FileList { files, truncated: false }
}

fn mtime_ms(meta: &std::fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReadFileResult {
    Text {
        content: String,
        #[serde(rename = "mtimeMs")]
        mtime_ms: f64,
    },
    Binary { size: u64 },
    TooLarge { size: u64 },
}

pub fn read_text_file(path: &Path) -> Result<ReadFileResult, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_EDIT_BYTES {
        return Ok(ReadFileResult::TooLarge { size: meta.len() });
    }
    let buf = std::fs::read(path).map_err(|e| e.to_string())?;
    // NUL byte in the first 8 KB = binary (same heuristic as git / VS Code).
    if buf.iter().take(8192).any(|b| *b == 0) {
        return Ok(ReadFileResult::Binary { size: meta.len() });
    }
    Ok(ReadFileResult::Text { content: String::from_utf8_lossy(&buf).into_owned(), mtime_ms: mtime_ms(&meta) })
}

/// Images larger than this are not previewed.
pub const MAX_IMAGE_BYTES: u64 = 30 * 1024 * 1024;
/// Raster formats WebView2 can show in an <img> (SVG opens as text, it is code).
const IMAGE_EXTENSIONS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif"];

pub fn is_image(path: &Path) -> bool {
    path.extension().is_some_and(|e| IMAGE_EXTENSIONS.iter().any(|x| e.eq_ignore_ascii_case(x)))
}

/// The bytes of an image file for the preview tab (only image extensions, at most MAX_IMAGE_BYTES).
pub fn read_image(path: &Path) -> Result<Vec<u8>, String> {
    if !is_image(path) {
        return Err("Not an image file".into());
    }
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Not a file".into());
    }
    if meta.len() > MAX_IMAGE_BYTES {
        return Err(format!("Image is too large to show ({:.1} MB)", meta.len() as f64 / 1048576.0));
    }
    std::fs::read(path).map_err(|e| e.to_string())
}

/// Writes in place (keeps the file's identity, permissions and hard links). Returns the new mtime.
pub fn write_text_file(path: &Path, content: &str) -> Result<f64, String> {
    std::fs::write(path, content).map_err(|e| e.to_string())?;
    std::fs::metadata(path).map(|m| mtime_ms(&m)).map_err(|e| e.to_string())
}

struct WatchEntry {
    _watcher: RecommendedWatcher,
    refs: usize,
}

/// (folder, file name) -> generation of its newest change, for debouncing.
type PendingChanges = Arc<Mutex<HashMap<(String, Option<String>), u64>>>;

/// Ref-counted directory watchers. Watching the parent folder (not the file itself) also catches
/// editors/tools that save by writing a temp file and renaming it over the original.
pub struct DirWatchers {
    watchers: Mutex<HashMap<String, WatchEntry>>,
    pending: PendingChanges,
    counter: Arc<AtomicU64>,
    on_change: Arc<dyn Fn(String, Option<String>) + Send + Sync>,
}

impl DirWatchers {
    pub fn new(on_change: impl Fn(String, Option<String>) + Send + Sync + 'static) -> Self {
        Self {
            watchers: Mutex::new(HashMap::new()),
            pending: Arc::new(Mutex::new(HashMap::new())),
            counter: Arc::new(AtomicU64::new(0)),
            on_change: Arc::new(on_change),
        }
    }

    pub fn add(&self, dir: &Path) {
        let k = key(dir);
        let mut map = self.watchers.lock();
        if let Some(w) = map.get_mut(&k) {
            w.refs += 1;
            return;
        }
        let dir_s = dir.to_string_lossy().into_owned();
        let (pending, counter, on_change) = (self.pending.clone(), self.counter.clone(), self.on_change.clone());
        let handler = move |res: notify::Result<notify::Event>| {
            let Ok(event) = res else { return };
            let names: Vec<Option<String>> = if event.paths.is_empty() {
                vec![None]
            } else {
                event.paths.iter().map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).collect()
            };
            for name in names {
                let generation = counter.fetch_add(1, Ordering::SeqCst);
                let pkey = (dir_s.clone(), name.clone());
                pending.lock().insert(pkey.clone(), generation);
                let (pending, on_change) = (pending.clone(), on_change.clone());
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(WATCH_DEBOUNCE).await;
                    let fire = {
                        let mut p = pending.lock();
                        if p.get(&pkey) == Some(&generation) {
                            p.remove(&pkey);
                            true
                        } else {
                            false
                        }
                    };
                    if fire {
                        on_change(pkey.0, pkey.1);
                    }
                });
            }
        };
        // Folder vanished or cannot be watched: the tree just won't auto-refresh.
        if let Ok(mut watcher) = notify::recommended_watcher(handler) {
            if watcher.watch(dir, RecursiveMode::NonRecursive).is_ok() {
                map.insert(k, WatchEntry { _watcher: watcher, refs: 1 });
            }
        }
    }

    pub fn remove(&self, dir: &str) {
        let k = key(Path::new(dir));
        let mut map = self.watchers.lock();
        if let Some(w) = map.get_mut(&k) {
            w.refs -= 1;
            if w.refs == 0 {
                map.remove(&k);
            }
        }
    }

    pub fn dispose_all(&self) {
        self.watchers.lock().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_boundaries() {
        let roots = vec!["C:\\Work\\app".to_string()];
        assert!(assert_in_project("C:\\work\\APP\\src\\a.ts", &roots).is_ok());
        assert!(assert_in_project("C:\\Work\\app", &roots).is_ok());
        assert!(assert_in_project("C:\\Work\\app\\..\\secret.txt", &roots).is_err());
        assert!(assert_in_project("C:\\Work\\apple\\x", &roots).is_err());
        assert!(assert_in_project("relative\\x", &roots).is_err());
        assert!(assert_in_project("C:\\Work\\app\\src\\..\\..\\app\\ok", &roots).is_ok());
    }

    #[test]
    fn names_windows_accepts() {
        for ok in ["a.txt", ".env", "New Folder", "ไฟล์.md", "console.log", "x..y"] {
            assert!(valid_name(ok).is_ok(), "{ok}");
        }
        for bad in ["", "  ", ".", "..", "a/b", "a\\b", "a:b", "a?", "end.", "end ", " start", "CON", "nul.txt", "con.d", "Com1", "a\u{1}"] {
            assert!(valid_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn project_folders_themselves_are_protected() {
        let roots = vec!["C:\\Work\\app".to_string()];
        assert!(assert_project_item("C:\\Work\\app", &roots).is_err());
        assert!(assert_project_item("C:\\work\\APP\\", &roots).is_err());
        assert!(assert_project_item("C:\\Work\\app\\src", &roots).is_ok());
        assert!(assert_project_item("C:\\Work\\other", &roots).is_err());
    }

    #[test]
    fn create_and_rename_never_overwrite() {
        let d = std::env::temp_dir().join(format!("nterm-entries-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let f = create_entry(&d, "a.txt", false).unwrap();
        assert!(f.is_file());
        assert!(create_entry(&d, "a.txt", false).is_err());
        assert!(create_entry(&d, "A.TXT", true).is_err());
        let sub = create_entry(&d, "sub", true).unwrap();
        assert!(sub.is_dir());
        std::fs::write(&f, "keep").unwrap();
        // Renaming onto an existing item is refused (Windows' rename would replace a file).
        create_entry(&d, "b.txt", false).unwrap();
        assert!(rename_entry(&d.join("b.txt"), "a.txt").is_err());
        assert_eq!(std::fs::read_to_string(&f).unwrap(), "keep");
        // A change of case only is fine.
        let upper = rename_entry(&f, "A.txt").unwrap();
        assert!(upper.ends_with("A.txt"));
        let moved = rename_entry(&upper, "c.txt").unwrap();
        assert_eq!(std::fs::read_to_string(moved).unwrap(), "keep");
        assert!(rename_entry(&d.join("c.txt"), "x/y").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn image_files() {
        assert!(is_image(Path::new("C:\\a\\logo.PNG")));
        assert!(is_image(Path::new("C:\\a\\photo.jpeg")));
        assert!(!is_image(Path::new("C:\\a\\icon.svg")));
        assert!(!is_image(Path::new("C:\\a\\.env")));
        assert!(!is_image(Path::new("C:\\a\\png")));
        assert!(read_image(Path::new("C:\\a\\secret.txt")).is_err());
    }

    #[test]
    fn lists_files_for_quick_open() {
        let d = std::env::temp_dir().join(format!("nterm-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        for sub in ["src", "node_modules\\dep", ".git"] {
            std::fs::create_dir_all(d.join(sub)).unwrap();
        }
        for f in ["README.md", "src\\main.rs", "node_modules\\dep\\index.js", ".git\\HEAD"] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        let mut walked = walk_files(&d).files;
        walked.sort();
        assert_eq!(walked, vec!["README.md".to_string(), "src\\main.rs".to_string()]);
        // git can list tracked files that were deleted: those are dropped.
        let from_git = FileList::from_git(&d, vec!["README.md".into(), "gone.txt".into(), "src\\main.rs".into()]);
        assert_eq!(from_git.files, vec!["README.md".to_string(), "src\\main.rs".to_string()]);
        assert!(!from_git.truncated);
        let _ = std::fs::remove_dir_all(&d);
    }
}
