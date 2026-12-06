//! Minimal ConPTY wrapper, modelled on node-pty's src/win/conpty.cc (MIT):
//! - the pseudoconsole comes either from kernel32 (`CreatePseudoConsole`) or from the bundled
//!   conpty.dll (`ConptyCreatePseudoConsole`, with OpenConsole.exe next to it), as VS Code's
//!   `terminal.integrated.windowsUseConptyDll` does;
//! - flags are 0 (VS Code never sets PSEUDOCONSOLE_INHERIT_CURSOR without initial text);
//! - the child is created with bInheritHandles = false and a Unicode environment block;
//! - with conpty.dll, `ConptyReleasePseudoConsole` is called after spawn so the output pipe
//!   closes when the shell exits.

use std::ffi::c_void;
use std::fs::File;
use std::os::windows::io::FromRawHandle;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use windows::core::{HRESULT, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HMODULE, WAIT_OBJECT_0};
use windows::Win32::System::Console::{COORD, HPCON};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::Win32::System::Pipes::CreatePipe;
use windows::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess, InitializeProcThreadAttributeList,
    TerminateProcess, UpdateProcThreadAttribute, WaitForSingleObject, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, INFINITE, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

type CreateFn = unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut HPCON) -> HRESULT;
type ResizeFn = unsafe extern "system" fn(HPCON, COORD) -> HRESULT;
type CloseFn = unsafe extern "system" fn(HPCON);
type ReleaseFn = unsafe extern "system" fn(HPCON);

/// The pseudoconsole functions of one library (kernel32 or the bundled conpty.dll).
pub struct ConptyApi {
    create: CreateFn,
    resize: ResizeFn,
    close: CloseFn,
    release: Option<ReleaseFn>,
}

// Function pointers into a library that is never unloaded.
unsafe impl Send for ConptyApi {}
unsafe impl Sync for ConptyApi {}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// What GetProcAddress returns; cast to the real signature below.
type RawProc = unsafe extern "system" fn() -> isize;

unsafe fn proc_addr(module: HMODULE, name: &str) -> Option<RawProc> {
    let cname = std::ffi::CString::new(name).ok()?;
    GetProcAddress(module, windows::core::PCSTR(cname.as_ptr() as *const u8))
}

unsafe fn load(path: &str, prefix: &str, is_dll: bool) -> Result<ConptyApi, String> {
    let w = wide(path);
    let module = LoadLibraryW(PCWSTR(w.as_ptr())).map_err(|e| format!("Cannot load {path}: {e}"))?;
    let get = |n: &str| proc_addr(module, &format!("{prefix}{n}"));
    let (Some(c), Some(r), Some(cl)) = (get("CreatePseudoConsole"), get("ResizePseudoConsole"), get("ClosePseudoConsole")) else {
        return Err(format!("{path} has no pseudoconsole API (Windows 10 1809+ is required)"));
    };
    Ok(ConptyApi {
        create: std::mem::transmute::<RawProc, CreateFn>(c),
        resize: std::mem::transmute::<RawProc, ResizeFn>(r),
        close: std::mem::transmute::<RawProc, CloseFn>(cl),
        release: if is_dll {
            proc_addr(module, "ConptyReleasePseudoConsole").map(|f| std::mem::transmute::<RawProc, ReleaseFn>(f))
        } else {
            None
        },
    })
}

static KERNEL: OnceLock<Result<ConptyApi, String>> = OnceLock::new();
static BUNDLED: OnceLock<Result<ConptyApi, String>> = OnceLock::new();

/// kernel32's ConPTY, or the bundled conpty.dll from `dll_dir` (OpenConsole.exe must sit next to it).
pub fn api(use_dll: bool, dll_dir: Option<&Path>) -> Result<&'static ConptyApi, String> {
    let r = if use_dll {
        BUNDLED.get_or_init(|| {
            let dir = dll_dir.ok_or("conpty.dll folder is unknown")?;
            let dll: PathBuf = dir.join("conpty.dll");
            if !dll.is_file() {
                return Err(format!("Cannot find conpty.dll at {}", dll.display()));
            }
            unsafe { load(&dll.to_string_lossy(), "Conpty", true) }
        })
    } else {
        KERNEL.get_or_init(|| unsafe { load("kernel32.dll", "", false) })
    };
    r.as_ref().map_err(|e| e.clone())
}

#[derive(Clone, Copy)]
struct SendHandle(HANDLE);
unsafe impl Send for SendHandle {}
unsafe impl Sync for SendHandle {}

/// A running shell attached to a pseudoconsole.
pub struct ConPty {
    api: &'static ConptyApi,
    hpc: parking_lot::Mutex<Option<HPCON>>,
    process: SendHandle,
}

unsafe impl Send for ConPty {}
unsafe impl Sync for ConPty {}

/// MSVCRT/CommandLineToArgvW quoting (same rules as node-pty's argsToCommandLine).
pub fn quote_arg(arg: &str) -> String {
    let needs = arg.is_empty() || arg.contains([' ', '\t', '"']);
    if !needs {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat_n('\\', backslashes));
                out.push(ch);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat_n('\\', backslashes * 2));
    out.push('"');
    out
}

fn env_block(env: &[(String, String)]) -> Vec<u16> {
    let mut vars: Vec<&(String, String)> = env.iter().collect();
    // CreateProcess wants the block sorted (case-insensitively, by name).
    vars.sort_by_key(|(k, _)| k.to_uppercase());
    let mut block = Vec::new();
    for (k, v) in vars {
        block.extend(format!("{k}={v}").encode_utf16());
        block.push(0);
    }
    block.push(0);
    block
}

pub struct Spawned {
    pub pty: ConPty,
    /// Shell output (read it on its own thread, always, or ConPTY can deadlock).
    pub output: File,
    /// Keyboard input to the shell.
    pub input: File,
}

impl ConPty {
    pub fn spawn(
        api: &'static ConptyApi,
        exe: &str,
        args: &[String],
        cwd: &str,
        env: &[(String, String)],
        cols: i16,
        rows: i16,
    ) -> Result<Spawned, String> {
        unsafe {
            // in_read/out_write go to the pseudoconsole; we keep in_write/out_read.
            let (mut in_read, mut in_write, mut out_read, mut out_write) =
                (HANDLE::default(), HANDLE::default(), HANDLE::default(), HANDLE::default());
            CreatePipe(&mut in_read, &mut in_write, None, 0).map_err(|e| format!("CreatePipe: {e}"))?;
            CreatePipe(&mut out_read, &mut out_write, None, 0).map_err(|e| format!("CreatePipe: {e}"))?;

            let mut hpc = HPCON::default();
            let hr = (api.create)(COORD { X: cols, Y: rows }, in_read, out_write, 0, &mut hpc);
            // The pseudoconsole duplicated these; close our copies so EOF works.
            let _ = CloseHandle(in_read);
            let _ = CloseHandle(out_write);
            if hr.is_err() {
                let _ = CloseHandle(in_write);
                let _ = CloseHandle(out_read);
                return Err(format!("CreatePseudoConsole failed: {hr:?}"));
            }

            let mut size = 0usize;
            let _ = InitializeProcThreadAttributeList(None, 1, None, &mut size);
            let mut attr_buf = vec![0u8; size];
            let attrs = LPPROC_THREAD_ATTRIBUTE_LIST(attr_buf.as_mut_ptr() as *mut c_void);
            let cleanup_fail = |msg: String| {
                (api.close)(hpc);
                let _ = CloseHandle(in_write);
                let _ = CloseHandle(out_read);
                msg
            };
            if let Err(e) = InitializeProcThreadAttributeList(Some(attrs), 1, None, &mut size) {
                return Err(cleanup_fail(format!("InitializeProcThreadAttributeList: {e}")));
            }
            if let Err(e) = UpdateProcThreadAttribute(
                attrs,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                Some(hpc.0 as *const c_void),
                std::mem::size_of::<HPCON>(),
                None,
                None,
            ) {
                DeleteProcThreadAttributeList(attrs);
                return Err(cleanup_fail(format!("UpdateProcThreadAttribute: {e}")));
            }

            let mut si = STARTUPINFOEXW::default();
            si.StartupInfo.cb = std::mem::size_of::<STARTUPINFOEXW>() as u32;
            si.StartupInfo.dwFlags |= STARTF_USESTDHANDLES;
            si.lpAttributeList = attrs;

            let mut cmdline: Vec<u16> = {
                let mut parts = vec![quote_arg(exe)];
                parts.extend(args.iter().map(|a| quote_arg(a)));
                wide(&parts.join(" "))
            };
            let cwd_w = wide(cwd);
            let env_w = env_block(env);
            let mut pi = PROCESS_INFORMATION::default();
            let ok = CreateProcessW(
                PCWSTR::null(),
                Some(PWSTR(cmdline.as_mut_ptr())),
                None,
                None,
                false, // bInheritHandles: must be false (node-pty: "VERY IMPORTANT")
                EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                Some(env_w.as_ptr() as *const c_void),
                PCWSTR(cwd_w.as_ptr()),
                &si.StartupInfo,
                &mut pi,
            );
            DeleteProcThreadAttributeList(attrs);
            if let Err(e) = ok {
                return Err(cleanup_fail(format!("Cannot create process {exe}: {e}")));
            }
            let _ = CloseHandle(pi.hThread);
            if let Some(release) = api.release {
                release(hpc);
            }

            Ok(Spawned {
                pty: ConPty { api, hpc: parking_lot::Mutex::new(Some(hpc)), process: SendHandle(pi.hProcess) },
                output: File::from_raw_handle(out_read.0),
                input: File::from_raw_handle(in_write.0),
            })
        }
    }

    pub fn resize(&self, cols: i16, rows: i16) -> Result<(), String> {
        let guard = self.hpc.lock();
        let Some(hpc) = *guard else { return Err("closed".into()) };
        let hr = unsafe { (self.api.resize)(hpc, COORD { X: cols, Y: rows }) };
        if hr.is_err() {
            Err(format!("ResizePseudoConsole: {hr:?}"))
        } else {
            Ok(())
        }
    }

    /// Blocks until the shell exits; returns its exit code.
    pub fn wait(&self) -> u32 {
        unsafe {
            if WaitForSingleObject(self.process.0, INFINITE) != WAIT_OBJECT_0 {
                return 1;
            }
            let mut code = 0u32;
            let _ = GetExitCodeProcess(self.process.0, &mut code);
            code
        }
    }

    /// Close the pseudoconsole (this ends the console's processes) and terminate the shell.
    /// May block until the output pipe is drained, so never call it from the output reader.
    pub fn kill(&self) {
        let hpc = self.hpc.lock().take();
        unsafe {
            if let Some(hpc) = hpc {
                (self.api.close)(hpc);
            }
            let _ = TerminateProcess(self.process.0, 1);
        }
    }
}

impl Drop for ConPty {
    fn drop(&mut self) {
        self.kill();
        unsafe {
            let _ = CloseHandle(self.process.0);
        }
    }
}
