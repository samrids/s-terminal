//! The app's log file, %APPDATA%\s-terminal\logs\s-terminal.log (owner decision 2026-12-07). The
//! installed app has no console, so errors that used to go to stderr went nowhere; now they land
//! here, one line each with the local time. Rotated at 1 MB, keeping 3 older files.
//!
//! Never logged: file contents, prompts, terminal input or output, tokens. Messages are short
//! descriptions of what went wrong (they may contain a path). Only the app process logs; the
//! `--claude-hook` process never does (many of them run at once and it must stay silent).

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

const FILE_NAME: &str = "s-terminal.log";
const MAX_BYTES: u64 = 1024 * 1024;
/// Older files kept: s-terminal.1.log (newest) .. s-terminal.3.log.
const KEEP: usize = 3;
const MAX_LINE_CHARS: usize = 2000;
/// At most this many lines from the page per window (a render loop must not fill the disk).
const PAGE_BURST: u32 = 50;
const PAGE_WINDOW: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Level {
    Info,
    Warn,
    Error,
}

impl Level {
    fn tag(self) -> &'static str {
        match self {
            Level::Info => "INFO ",
            Level::Warn => "WARN ",
            Level::Error => "ERROR",
        }
    }

    /// Level names the page may send.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "info" => Some(Level::Info),
            "warn" => Some(Level::Warn),
            "error" => Some(Level::Error),
            _ => None,
        }
    }
}

struct Log {
    dir: PathBuf,
    file: Option<File>,
    size: u64,
    page_window_start: Instant,
    page_count: u32,
}

static LOG: OnceLock<Mutex<Log>> = OnceLock::new();

/// Opens the log (creating the folder) and logs panics too. Safe to call once at startup; if the
/// folder cannot be created the app runs without a log.
pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let (file, size) = open(&dir);
    let _ = LOG.set(Mutex::new(Log { dir, file, size, page_window_start: Instant::now(), page_count: 0 }));
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        write(Level::Error, "panic", &info.to_string());
        previous(info);
    }));
}

/// The log file's path (for "Open logs folder").
pub fn current_file() -> Option<PathBuf> {
    LOG.get().map(|l| l.lock().dir.join(FILE_NAME))
}

fn open(dir: &Path) -> (Option<File>, u64) {
    match OpenOptions::new().create(true).append(true).open(dir.join(FILE_NAME)) {
        Ok(f) => {
            let size = f.metadata().map(|m| m.len()).unwrap_or(0);
            (Some(f), size)
        }
        Err(_) => (None, 0),
    }
}

/// s-terminal.log -> .1.log -> .2.log -> .3.log (the oldest is dropped).
fn rotate(log: &mut Log) {
    log.file = None;
    let name = |i: usize| log.dir.join(if i == 0 { FILE_NAME.to_string() } else { format!("s-terminal.{i}.log") });
    let _ = std::fs::remove_file(name(KEEP));
    for i in (0..KEEP).rev() {
        let _ = std::fs::rename(name(i), name(i + 1));
    }
    let (file, size) = open(&log.dir);
    log.file = file;
    log.size = size;
}

/// One line: no line breaks inside, and not too long.
pub fn clean(msg: &str) -> String {
    let mut out: String = msg.trim().replace("\r\n", " | ").replace(['\r', '\n'], " | ").chars().take(MAX_LINE_CHARS).collect();
    if msg.chars().count() > MAX_LINE_CHARS {
        out.push('…');
    }
    out
}

fn line(level: Level, area: &str, msg: &str) -> String {
    format!("{} {} [{}] {}\n", timestamp(), level.tag(), area, clean(msg))
}

pub fn write(level: Level, area: &str, msg: &str) {
    // Not initialised = not the app process (e.g. the hook, which must never print): do nothing.
    let Some(lock) = LOG.get() else { return };
    let text = line(level, area, msg);
    // Still visible in `npm run dev`.
    if cfg!(debug_assertions) {
        eprint!("{text}");
    }
    let mut log = lock.lock();
    if log.size + text.len() as u64 > MAX_BYTES {
        rotate(&mut log);
    }
    if let Some(f) = log.file.as_mut() {
        if f.write_all(text.as_bytes()).is_ok() {
            log.size += text.len() as u64;
        }
    }
}

pub fn info(area: &str, msg: &str) {
    write(Level::Info, area, msg);
}

pub fn warn(area: &str, msg: &str) {
    write(Level::Warn, area, msg);
}

pub fn error(area: &str, msg: &str) {
    write(Level::Error, area, msg);
}

/// A line from the page (window.nterm.app.log), rate-limited. Returns false when dropped.
pub fn from_page(level: Level, msg: &str) -> bool {
    let Some(lock) = LOG.get() else { return false };
    {
        let mut log = lock.lock();
        if log.page_window_start.elapsed() > PAGE_WINDOW {
            log.page_window_start = Instant::now();
            log.page_count = 0;
        }
        log.page_count += 1;
        if log.page_count > PAGE_BURST {
            return false;
        }
    }
    write(level, "page", msg);
    true
}

/// Local time for file names, e.g. "20261208-091530".
pub fn file_stamp() -> String {
    let digits: String = timestamp().chars().filter(char::is_ascii_digit).collect();
    match (digits.get(..8), digits.get(8..14)) {
        (Some(day), Some(time)) => format!("{day}-{time}"),
        _ => digits,
    }
}

#[cfg(windows)]
fn timestamp() -> String {
    // SAFETY: GetLocalTime only fills in the returned struct.
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03}",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds
    )
}

#[cfg(not(windows))]
fn timestamp() -> String {
    let d = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    format!("{}.{:03}", d.as_secs(), d.subsec_millis())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_line_per_message() {
        assert_eq!(clean("  a\r\nb\nc  "), "a | b | c");
        let long = "x".repeat(MAX_LINE_CHARS + 10);
        let c = clean(&long);
        assert_eq!(c.chars().count(), MAX_LINE_CHARS + 1);
        assert!(c.ends_with('…'));
        let l = line(Level::Warn, "git", "bad\nthing");
        assert!(l.ends_with("WARN  [git] bad | thing\n"), "{l}");
        assert_eq!(l.matches('\n').count(), 1);
    }

    #[test]
    fn rotates_and_keeps_three() {
        let d = std::env::temp_dir().join(format!("nterm-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let (file, size) = open(&d);
        let mut log = Log { dir: d.clone(), file, size, page_window_start: Instant::now(), page_count: 0 };
        for i in 0..5 {
            if let Some(f) = log.file.as_mut() {
                writeln!(f, "generation {i}").unwrap();
            }
            rotate(&mut log);
        }
        let read = |n: &str| std::fs::read_to_string(d.join(n)).unwrap_or_default();
        assert_eq!(read("s-terminal.log"), "");
        assert_eq!(read("s-terminal.1.log"), "generation 4\n");
        assert_eq!(read("s-terminal.3.log"), "generation 2\n");
        assert!(!d.join("s-terminal.4.log").exists());
        drop(log);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn page_levels() {
        assert_eq!(Level::parse("error"), Some(Level::Error));
        assert_eq!(Level::parse("debug"), None);
    }
}
