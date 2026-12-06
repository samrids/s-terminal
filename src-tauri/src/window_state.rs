//! The main window's size, position and maximized state, kept across restarts in
//! %APPDATA%\s-terminal\window.json (owner decision 2026-12-06). Physical pixels. The bounds are
//! the window's last normal (not maximized, not minimized) ones, so a window closed maximized
//! opens maximized and un-maximizes to where it was. A saved position that is no longer on any
//! monitor (a screen was unplugged) is ignored and the window opens at the default size.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    pub bounds: Option<Bounds>,
    pub maximized: bool,
}

/// Sizes outside this range are not a real window (corrupt file, odd DPI change).
const MIN_SIDE: u32 = 100;
const MAX_SIDE: u32 = 16384;

impl Saved {
    /// The saved bounds, if their title bar is on one of `monitors` and their size is sane.
    pub fn usable_bounds(&self, monitors: &[Bounds]) -> Option<Bounds> {
        let b = self.bounds?;
        let sane = (MIN_SIDE..=MAX_SIDE).contains(&b.width) && (MIN_SIDE..=MAX_SIDE).contains(&b.height);
        // A point in the middle of the title bar must be on a screen, so the window can be grabbed.
        let (px, py) = (i64::from(b.x) + i64::from(b.width) / 2, i64::from(b.y) + 16);
        let on_screen = monitors.iter().any(|m| {
            let (left, top) = (i64::from(m.x), i64::from(m.y));
            px >= left && px < left + i64::from(m.width) && py >= top && py < top + i64::from(m.height)
        });
        (sane && on_screen).then_some(b)
    }
}

pub struct WindowState {
    path: PathBuf,
    current: Mutex<Saved>,
    /// Changed since the last save.
    changed: AtomicBool,
}

impl WindowState {
    pub fn new(dir: PathBuf) -> Self {
        let path = dir.join("window.json");
        let current = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        Self { path, current: Mutex::new(current), changed: AtomicBool::new(false) }
    }

    /// What was saved last time (read once at startup).
    pub fn saved(&self) -> Saved {
        *self.current.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Called on every move/resize. Minimized windows report nonsense positions: skipped.
    pub fn track(&self, minimized: bool, maximized: bool, bounds: Bounds) {
        if minimized {
            return;
        }
        let mut cur = self.current.lock().unwrap_or_else(|e| e.into_inner());
        let next = Saved { bounds: if maximized { cur.bounds } else { Some(bounds) }, maximized };
        if *cur != next {
            *cur = next;
            self.changed.store(true, Ordering::SeqCst);
        }
    }

    /// Saved now and then as well as on exit, so a window that is killed (e.g. by the installer
    /// updating s-terminal) still opens where it was.
    pub fn save_if_changed(&self) {
        if self.changed.swap(false, Ordering::SeqCst) {
            self.save();
        }
    }

    /// Written atomically (temp file, then rename), like the config. Errors are ignored: the
    /// window then opens at its default size next time.
    pub fn save(&self) {
        let saved = self.saved();
        let Some(dir) = self.path.parent() else { return };
        let Ok(text) = serde_json::to_string(&saved) else { return };
        let tmp = dir.join(format!("window.json.{}.tmp", std::process::id()));
        let ok = std::fs::create_dir_all(dir)
            .and_then(|_| std::fs::write(&tmp, text))
            .and_then(|_| std::fs::rename(&tmp, &self.path));
        if ok.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Bounds = Bounds { x: 0, y: 0, width: 1920, height: 1080 };
    const LEFT_SCREEN: Bounds = Bounds { x: -2560, y: 0, width: 2560, height: 1440 };

    fn saved(x: i32, y: i32, width: u32, height: u32) -> Saved {
        Saved { bounds: Some(Bounds { x, y, width, height }), maximized: false }
    }

    #[test]
    fn bounds_must_be_on_a_screen() {
        assert!(saved(100, 100, 1200, 800).usable_bounds(&[SCREEN]).is_some());
        // On a second screen to the left: fine while it is plugged in.
        assert!(saved(-2000, 50, 1200, 800).usable_bounds(&[SCREEN, LEFT_SCREEN]).is_some());
        assert!(saved(-2000, 50, 1200, 800).usable_bounds(&[SCREEN]).is_none());
        // Title bar above the top of the screen.
        assert!(saved(100, -40, 1200, 800).usable_bounds(&[SCREEN]).is_none());
        // Mostly off to the right, title bar centre off screen.
        assert!(saved(1800, 100, 1200, 800).usable_bounds(&[SCREEN]).is_none());
        assert!(saved(100, 100, 20, 800).usable_bounds(&[SCREEN]).is_none());
        assert!(Saved::default().usable_bounds(&[SCREEN]).is_none());
    }

    #[test]
    fn tracks_normal_bounds_and_saves() {
        let dir = std::env::temp_dir().join(format!("nterm-window-state-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let ws = WindowState::new(dir.clone());
        assert_eq!(ws.saved(), Saved::default());

        let normal = Bounds { x: 10, y: 20, width: 1200, height: 800 };
        ws.track(false, false, normal);
        // Maximizing keeps the normal bounds; a minimized window's position is ignored.
        ws.track(false, true, Bounds { x: -8, y: -8, width: 1936, height: 1048 });
        ws.track(true, false, Bounds { x: -32000, y: -32000, width: 160, height: 28 });
        assert_eq!(ws.saved(), Saved { bounds: Some(normal), maximized: true });

        ws.save_if_changed();
        assert_eq!(WindowState::new(dir.clone()).saved(), Saved { bounds: Some(normal), maximized: true });

        std::fs::write(dir.join("window.json"), "not json").unwrap();
        assert_eq!(WindowState::new(dir.clone()).saved(), Saved::default());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
