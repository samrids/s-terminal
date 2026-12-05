//! A system-wide shortcut that brings s-terminal forward from any app, or minimizes it when it
//! already has focus (owner decision 2026-12-05; like Windows Terminal's quake mode / Ghostty's
//! quick terminal). The page may only pick one of CHOICES (Settings).

use parking_lot::Mutex;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

/// What Settings offers ("" = off).
pub const CHOICES: [&str; 5] = ["", "Ctrl+Alt+T", "Ctrl+Alt+Space", "Win+Alt+T", "Win+`"];
pub const DEFAULT: &str = "Ctrl+Alt+T";

pub fn shortcut(name: &str) -> Option<Shortcut> {
    let (mods, code) = match name {
        "Ctrl+Alt+T" => (Modifiers::CONTROL | Modifiers::ALT, Code::KeyT),
        "Ctrl+Alt+Space" => (Modifiers::CONTROL | Modifiers::ALT, Code::Space),
        "Win+Alt+T" => (Modifiers::SUPER | Modifiers::ALT, Code::KeyT),
        "Win+`" => (Modifiers::SUPER, Code::Backquote),
        _ => return None,
    };
    Some(Shortcut::new(Some(mods), code))
}

/// The shortcut registered now.
#[derive(Default)]
pub struct Hotkey(Mutex<Option<Shortcut>>);

impl Hotkey {
    /// Registers `name` instead of the current one. Fails when another app already owns it (the
    /// old shortcut is then gone too, so the setting and reality match).
    pub fn set(&self, app: &AppHandle, name: &str) -> Result<(), String> {
        if !CHOICES.contains(&name) {
            return Err("Unknown shortcut".into());
        }
        let next = shortcut(name);
        let mut cur = self.0.lock();
        if *cur == next {
            return Ok(());
        }
        let gs = app.global_shortcut();
        if let Some(old) = cur.take() {
            let _ = gs.unregister(old);
        }
        if let Some(s) = next {
            gs.register(s).map_err(|_| format!("{name} is already used by another app. Pick another shortcut."))?;
            *cur = Some(s);
        }
        Ok(())
    }
}

/// Bring the window forward, or minimize it when it is already in front.
pub fn toggle_window(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let in_front =
        w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) && w.is_focused().unwrap_or(false);
    if in_front {
        let _ = w.minimize();
    } else {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_choice_maps_to_a_shortcut() {
        for c in CHOICES.iter().filter(|c| !c.is_empty()) {
            assert!(shortcut(c).is_some(), "{c}");
        }
        assert!(shortcut("").is_none());
        assert!(shortcut("Alt+F4").is_none());
        assert!(CHOICES.contains(&DEFAULT));
    }
}
