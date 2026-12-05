//! Terminal output kept across restarts (owner decision 2026-12-05; like VS Code's persistent
//! sessions, which revive a terminal with its serialized buffer). The renderer serializes each
//! project terminal with @xterm/addon-serialize; it is stored here, one file per tab:
//! %APPDATA%\s-terminal\scrollback\<tab id>.txt (plain text with escape sequences, never run).

use std::collections::HashSet;
use std::path::PathBuf;

/// Larger snapshots are refused (the renderer keeps far less: see SCROLLBACK_LINES there).
pub const MAX_BYTES: usize = 4 * 1024 * 1024;

pub struct Scrollback {
    dir: PathBuf,
}

/// Tab ids are what config.rs accepts: 1-64 of [A-Za-z0-9_-] (so never a path).
fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

impl Scrollback {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    fn path(&self, tab_id: &str) -> Result<PathBuf, String> {
        if valid_id(tab_id) {
            Ok(self.dir.join(format!("{tab_id}.txt")))
        } else {
            Err("Invalid tab id".into())
        }
    }

    /// Written atomically (temp file, then rename), like the config.
    pub fn save(&self, tab_id: &str, data: &str) -> Result<(), String> {
        let path = self.path(tab_id)?;
        if data.len() > MAX_BYTES {
            return Err("Terminal output too large to keep".into());
        }
        let tmp = self.dir.join(format!("{tab_id}.{}.tmp", std::process::id()));
        std::fs::create_dir_all(&self.dir)
            .and_then(|_| std::fs::write(&tmp, data))
            .and_then(|_| std::fs::rename(&tmp, &path))
            .map_err(|e| {
                let _ = std::fs::remove_file(&tmp);
                format!("Failed to keep terminal output: {e}")
            })
    }

    pub fn load(&self, tab_id: &str) -> Option<String> {
        let path = self.path(tab_id).ok()?;
        let meta = std::fs::metadata(&path).ok()?;
        if meta.len() as usize > MAX_BYTES {
            return None;
        }
        std::fs::read_to_string(path).ok()
    }

    pub fn delete(&self, tab_id: &str) {
        if let Ok(path) = self.path(tab_id) {
            let _ = std::fs::remove_file(path);
        }
    }

    /// Removes the files of tabs that no longer exist (and leftover temp files).
    pub fn prune(&self, keep: &HashSet<String>) {
        let Ok(entries) = std::fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let kept = name.strip_suffix(".txt").is_some_and(|id| valid_id(id) && keep.contains(id));
            if !kept && entry.file_type().is_ok_and(|t| t.is_file()) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }

    /// Forget every terminal's output (the setting was turned off).
    pub fn clear(&self) {
        self.prune(&HashSet::new());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_loads_and_prunes() {
        let dir = std::env::temp_dir().join(format!("nterm-scrollback-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let sb = Scrollback::new(dir.clone());
        sb.save("t1", "\u{1b}[32mสวัสดี\u{1b}[0m\r\nhi").unwrap();
        sb.save("t2", "two").unwrap();
        assert_eq!(sb.load("t1").as_deref(), Some("\u{1b}[32mสวัสดี\u{1b}[0m\r\nhi"));
        assert!(sb.save("../evil", "x").is_err());
        assert!(sb.save("a\\b", "x").is_err());
        assert!(sb.load("..").is_none());
        assert!(sb.save("big", &"x".repeat(MAX_BYTES + 1)).is_err());

        std::fs::write(dir.join("stray.tmp"), "x").unwrap();
        sb.prune(&HashSet::from(["t2".to_string()]));
        assert!(sb.load("t1").is_none());
        assert_eq!(sb.load("t2").as_deref(), Some("two"));
        assert!(!dir.join("stray.tmp").exists());

        sb.delete("t2");
        assert!(sb.load("t2").is_none());
        sb.save("t3", "x").unwrap();
        sb.clear();
        assert!(sb.load("t3").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
