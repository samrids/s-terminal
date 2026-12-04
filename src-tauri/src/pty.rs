//! PTY sessions: the Rust port of src/main/pty-manager.ts.
//!
//! Spawn options, kill/spawn throttling, data-flush-before-kill and flow-control constants are
//! adapted from VS Code's src/vs/platform/terminal/node/terminalProcess.ts and
//! terminalDataBuffering.ts (tag 1.148.0, MIT). See THIRD_PARTY_NOTICES.md.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;

use crate::claude_hook;
use crate::conpty::{self, ConPty};
use crate::shell::{self, ShellKind};
use crate::sys;

/// VS Code ShutdownConstants.
const DATA_FLUSH_TIMEOUT: Duration = Duration::from_millis(250);
const MAXIMUM_SHUTDOWN_TIME: Duration = Duration::from_millis(5000);
/// VS Code terminalProcess Constants.
const KILL_SPAWN_THROTTLE_INTERVAL: Duration = Duration::from_millis(250);
const KILL_SPAWN_SPACING_DURATION: Duration = Duration::from_millis(50);
/// VS Code TerminalDataBufferer default throttle.
const DATA_BUFFER_THROTTLE: Duration = Duration::from_millis(5);
/// VS Code FlowControlConstants.
const HIGH_WATERMARK_CHARS: usize = 100_000;
const LOW_WATERMARK_CHARS: usize = 5_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyCreateOptions {
    pub cwd: Option<String>,
    pub shell: Option<ShellKind>,
    pub cols: u32,
    pub rows: u32,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WindowsPtyInfo {
    backend: &'static str,
    build_number: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyCreateResult {
    pub session_id: String,
    cwd: String,
    windows_pty: Option<WindowsPtyInfo>,
    use_conpty_dll: bool,
}

/// Everything the renderer hears about PTYs, in order, over one channel.
#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PtyEvent {
    Data { id: String, data: String },
    Exit { id: String, code: i64 },
}

enum Batch {
    Data(String),
    Exit(i64),
}

struct Flow {
    unacknowledged: usize,
    paused: bool,
    /// Set while the pseudoconsole is closing: the output must be drained, paused or not.
    draining: bool,
}

struct Session {
    id: String,
    pty: ConPty,
    use_conpty_dll: bool,
    input: mpsc::Sender<String>,
    batch: mpsc::Sender<Batch>,
    flow: Mutex<Flow>,
    flow_cv: Condvar,
    close_generation: AtomicU64,
    closing: AtomicBool,
    exited: AtomicBool,
    exit_code: Mutex<Option<i64>>,
}

/// Where PTY events go. Events that arrive before the renderer subscribes are kept.
#[derive(Default)]
struct Sink {
    channel: Option<Channel<PtyEvent>>,
    backlog: Vec<PtyEvent>,
}

pub struct PtyManager {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    sink: Arc<Mutex<Sink>>,
    conpty_dir: Option<PathBuf>,
    app_version: String,
    /// Named pipe of the Claude Code edit hook (passed to shells as NTERM_HOOK_PIPE).
    hook_pipe: Option<String>,
}

static LAST_KILL_OR_START: Mutex<Option<Instant>> = Mutex::new(None);

/// Only throttle on the system ConPTY (the bundled conpty.dll fixed the race VS Code works around).
fn throttle_kill_spawn(use_conpty_dll: bool) {
    if use_conpty_dll {
        return;
    }
    let mut last = LAST_KILL_OR_START.lock();
    if let Some(prev) = *last {
        let elapsed = prev.elapsed();
        if elapsed < KILL_SPAWN_THROTTLE_INTERVAL {
            std::thread::sleep(KILL_SPAWN_THROTTLE_INTERVAL - elapsed + KILL_SPAWN_SPACING_DURATION);
        }
    }
    *last = Some(Instant::now());
}

fn emit(sink: &Mutex<Sink>, event: PtyEvent) {
    let mut s = sink.lock();
    match &s.channel {
        Some(ch) => {
            let _ = ch.send(event);
        }
        None => s.backlog.push(event),
    }
}

/// Decodes a UTF-8 byte stream that may split characters across reads.
pub struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    pub fn new() -> Self {
        Self { pending: Vec::new() }
    }

    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(s) => {
                    out.push_str(s);
                    self.pending.clear();
                    return out;
                }
                Err(e) => {
                    let valid = e.valid_up_to();
                    out.push_str(unsafe { std::str::from_utf8_unchecked(&self.pending[..valid]) });
                    match e.error_len() {
                        // Incomplete sequence at the end: keep it for the next read.
                        None => {
                            self.pending.drain(..valid);
                            return out;
                        }
                        Some(bad) => {
                            out.push('\u{FFFD}');
                            self.pending.drain(..valid + bad);
                        }
                    }
                }
            }
        }
    }
}

impl PtyManager {
    pub fn new(conpty_dir: Option<PathBuf>, app_version: String, hook_pipe: Option<String>) -> Self {
        Self { sessions: Mutex::new(HashMap::new()), sink: Arc::new(Mutex::new(Sink::default())), conpty_dir, app_version, hook_pipe }
    }

    pub fn subscribe(&self, channel: Channel<PtyEvent>) {
        let mut s = self.sink.lock();
        for e in s.backlog.drain(..) {
            let _ = channel.send(e);
        }
        s.channel = Some(channel);
    }

    pub fn has(&self, id: &str) -> bool {
        self.sessions.lock().contains_key(id)
    }

    fn get(&self, id: &str) -> Option<Arc<Session>> {
        self.sessions.lock().get(id).cloned()
    }

    pub fn windows_pty() -> WindowsPtyInfo {
        WindowsPtyInfo { backend: "conpty", build_number: sys::windows_build_number() }
    }

    /// Runs on a blocking thread (spawning and throttling may sleep).
    pub fn create(
        self: &Arc<Self>,
        opts: PtyCreateOptions,
        default_shell: ShellKind,
        use_conpty_dll_setting: bool,
    ) -> Result<PtyCreateResult, String> {
        if opts.cols == 0 || opts.rows == 0 || opts.cols >= 10_000 || opts.rows >= 10_000 {
            return Err("Invalid cols/rows".into());
        }
        let cwd = match opts.cwd {
            Some(c) => c,
            None => std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into()),
        };
        if !Path::new(&cwd).is_dir() {
            return Err(format!("cwd is not a directory: {cwd}"));
        }
        let kind = opts.shell.unwrap_or(default_shell);
        let exe = shell::resolve_shell(kind);
        let id = uuid::Uuid::new_v4().to_string();
        let mut env = shell::build_env(&sys::user_locale(), &self.app_version);
        // Lets the Claude Code hook (claude_hook.rs) tell the app which terminal is editing.
        env.retain(|(k, _)| !k.eq_ignore_ascii_case(claude_hook::ENV_SESSION) && !k.eq_ignore_ascii_case(claude_hook::ENV_PIPE));
        if let Some(pipe) = &self.hook_pipe {
            env.push((claude_hook::ENV_SESSION.into(), id.clone()));
            env.push((claude_hook::ENV_PIPE.into(), pipe.clone()));
        }
        let launch = shell::launch(kind, &exe, env);

        let use_conpty_dll = use_conpty_dll_setting;
        let api = conpty::api(use_conpty_dll, self.conpty_dir.as_deref())?;
        throttle_kill_spawn(use_conpty_dll);
        let spawned = ConPty::spawn(api, &exe, &launch.args, &cwd, &launch.env, opts.cols as i16, opts.rows as i16)?;

        let (input_tx, input_rx) = mpsc::channel::<String>();
        let (batch_tx, batch_rx) = mpsc::channel::<Batch>();
        let session = Arc::new(Session {
            id: id.clone(),
            pty: spawned.pty,
            use_conpty_dll,
            input: input_tx,
            batch: batch_tx,
            flow: Mutex::new(Flow { unacknowledged: 0, paused: false, draining: false }),
            flow_cv: Condvar::new(),
            close_generation: AtomicU64::new(0),
            closing: AtomicBool::new(false),
            exited: AtomicBool::new(false),
            exit_code: Mutex::new(None),
        });
        self.sessions.lock().insert(id.clone(), session.clone());

        // Writer: keeps keyboard input in order and never blocks the IPC thread.
        let mut input = spawned.input;
        std::thread::Builder::new()
            .name(format!("pty-in-{id}"))
            .spawn(move || {
                for data in input_rx {
                    if input.write_all(data.as_bytes()).and_then(|_| input.flush()).is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;

        // Batcher: VS Code's TerminalDataBufferer (5 ms) in front of the renderer channel.
        let sink = self.sink.clone();
        let batch_id = id.clone();
        std::thread::Builder::new()
            .name(format!("pty-batch-{id}"))
            .spawn(move || {
                let mut buf = String::new();
                'outer: while let Ok(first) = batch_rx.recv() {
                    let mut exit: Option<i64> = None;
                    match first {
                        Batch::Data(d) => buf.push_str(&d),
                        Batch::Exit(c) => exit = Some(c),
                    }
                    if exit.is_none() {
                        let deadline = Instant::now() + DATA_BUFFER_THROTTLE;
                        loop {
                            let left = deadline.saturating_duration_since(Instant::now());
                            match batch_rx.recv_timeout(left) {
                                Ok(Batch::Data(d)) => buf.push_str(&d),
                                Ok(Batch::Exit(c)) => {
                                    exit = Some(c);
                                    break;
                                }
                                Err(RecvTimeoutError::Timeout) => break,
                                Err(RecvTimeoutError::Disconnected) => break,
                            }
                        }
                    }
                    if !buf.is_empty() {
                        emit(&sink, PtyEvent::Data { id: batch_id.clone(), data: std::mem::take(&mut buf) });
                    }
                    if let Some(code) = exit {
                        emit(&sink, PtyEvent::Exit { id: batch_id.clone(), code });
                        break 'outer;
                    }
                }
            })
            .map_err(|e| e.to_string())?;

        // Reader: ConPTY output must be read on its own thread, or close can deadlock.
        let mut output = spawned.output;
        let reader_session = session.clone();
        let mgr = self.clone();
        std::thread::Builder::new()
            .name(format!("pty-out-{id}"))
            .spawn(move || {
                let s = reader_session;
                let mut decoder = Utf8Stream::new();
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    {
                        let mut flow = s.flow.lock();
                        while flow.paused && !flow.draining {
                            s.flow_cv.wait(&mut flow);
                        }
                    }
                    let n = match output.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    };
                    let text = decoder.push(&buf[..n]);
                    if text.is_empty() {
                        continue;
                    }
                    {
                        // Flow control (VS Code terminalProcess.ts); counted in UTF-16 units like JS.
                        let mut flow = s.flow.lock();
                        flow.unacknowledged += text.encode_utf16().count();
                        if !flow.paused && flow.unacknowledged > HIGH_WATERMARK_CHARS {
                            flow.paused = true;
                        }
                    }
                    if s.exited.load(Ordering::SeqCst) {
                        continue;
                    }
                    let _ = s.batch.send(Batch::Data(text));
                    // Keep pushing back the kill while data is still flowing.
                    if s.closing.load(Ordering::SeqCst) {
                        mgr.queue_process_exit(&s);
                    }
                }
            })
            .map_err(|e| e.to_string())?;

        // Exit watcher.
        let exit_session = session.clone();
        let mgr = self.clone();
        std::thread::Builder::new()
            .name(format!("pty-wait-{id}"))
            .spawn(move || {
                let code = exit_session.pty.wait();
                *exit_session.exit_code.lock() = Some(code as i32 as i64);
                mgr.queue_process_exit(&exit_session);
            })
            .map_err(|e| e.to_string())?;

        Ok(PtyCreateResult { session_id: id, cwd, windows_pty: Some(Self::windows_pty()), use_conpty_dll })
    }

    pub fn write(&self, id: &str, data: String) {
        if let Some(s) = self.get(id) {
            let _ = s.input.send(data);
        }
    }

    pub fn resize(&self, id: &str, cols: u32, rows: u32) {
        if let Some(s) = self.get(id) {
            if !s.exited.load(Ordering::SeqCst) {
                let _ = s.pty.resize(cols.clamp(1, 9_999) as i16, rows.clamp(1, 9_999) as i16);
            }
        }
    }

    pub fn acknowledge(&self, id: &str, count: usize) {
        if let Some(s) = self.get(id) {
            let mut flow = s.flow.lock();
            flow.unacknowledged = flow.unacknowledged.saturating_sub(count);
            if flow.paused && flow.unacknowledged < LOW_WATERMARK_CHARS {
                flow.paused = false;
                s.flow_cv.notify_all();
            }
        }
    }

    /// Graceful shutdown like VS Code on Windows: flush data first, then kill.
    pub fn kill(self: &Arc<Self>, id: &str) {
        let Some(s) = self.get(id) else { return };
        if s.closing.load(Ordering::SeqCst) {
            return;
        }
        self.queue_process_exit(&s);
        let mgr = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(MAXIMUM_SHUTDOWN_TIME).await;
            mgr.final_kill(&s);
        });
    }

    /// Immediate kill of every session; used when the app quits.
    pub fn kill_all(&self) {
        let sessions: Vec<Arc<Session>> = self.sessions.lock().drain().map(|(_, s)| s).collect();
        for s in sessions {
            s.exited.store(true, Ordering::SeqCst);
            {
                let mut flow = s.flow.lock();
                flow.draining = true;
                s.flow_cv.notify_all();
            }
            s.pty.kill();
        }
    }

    fn queue_process_exit(self: &Arc<Self>, s: &Arc<Session>) {
        s.closing.store(true, Ordering::SeqCst);
        let generation = s.close_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let mgr = self.clone();
        let s = s.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(DATA_FLUSH_TIMEOUT).await;
            if s.close_generation.load(Ordering::SeqCst) == generation {
                mgr.final_kill(&s);
            }
        });
    }

    fn final_kill(&self, s: &Arc<Session>) {
        if s.exited.swap(true, Ordering::SeqCst) {
            return;
        }
        self.sessions.lock().remove(&s.id);
        // The batcher flushes what it holds, then reports the exit.
        let code = s.exit_code.lock().unwrap_or(0);
        let _ = s.batch.send(Batch::Exit(code));
        let s = s.clone();
        std::thread::spawn(move || {
            {
                let mut flow = s.flow.lock();
                flow.draining = true;
                s.flow_cv.notify_all();
            }
            throttle_kill_spawn(s.use_conpty_dll);
            // ClosePseudoConsole can block until the output is drained; the reader keeps reading.
            s.pty.kill();
        });
    }
}
