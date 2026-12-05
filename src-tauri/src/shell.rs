//! Shell resolution, environment and shell integration (ports of pty-manager.ts helpers and
//! shell-integration.ts).

use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum ShellKind {
    Pwsh,
    Powershell,
    Cmd,
    Wsl,
}

impl ShellKind {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "pwsh" => Some(Self::Pwsh),
            "powershell" => Some(Self::Powershell),
            "cmd" => Some(Self::Cmd),
            "wsl" => Some(Self::Wsl),
            _ => None,
        }
    }
}

fn find_on_path(exe: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|d| d.join(exe))
        .find(|c| c.is_file())
        .map(|c| c.to_string_lossy().into_owned())
}

fn system_root() -> String {
    std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into())
}

pub fn resolve_shell(kind: ShellKind) -> String {
    let root = system_root();
    match kind {
        ShellKind::Pwsh => find_on_path("pwsh.exe").unwrap_or_else(|| resolve_shell(ShellKind::Powershell)),
        ShellKind::Powershell => format!("{root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
        ShellKind::Cmd => std::env::var("ComSpec").unwrap_or_else(|_| format!("{root}\\System32\\cmd.exe")),
        ShellKind::Wsl => format!("{root}\\System32\\wsl.exe"),
    }
}

/// Mirrors VS Code's getLangEnvVariable() fallback logic for the common cases.
fn lang_from_locale(locale: &str) -> String {
    let parts: Vec<&str> = locale.split('-').collect();
    if parts.len() >= 2 {
        format!("{}_{}.UTF-8", parts[0], parts[1].to_uppercase())
    } else {
        "en_US.UTF-8".into()
    }
}

/// Mirrors VS Code's addTerminalEnvironmentKeys(). TERM_PROGRAM is our own name rather than
/// 'vscode' so tools do not try to talk to a VS Code IDE integration that is not there.
pub fn build_env(locale: &str, app_version: &str) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = std::env::vars()
        .filter(|(k, _)| !k.starts_with("TAURI_") && !k.eq_ignore_ascii_case("RUST_BACKTRACE"))
        .collect();
    let mut set = |k: &str, v: String| {
        env.retain(|(name, _)| !name.eq_ignore_ascii_case(k));
        env.push((k.to_string(), v));
    };
    set("TERM_PROGRAM", "s-terminal".into());
    set("TERM_PROGRAM_VERSION", app_version.into());
    let lang = std::env::var("LANG").unwrap_or_default();
    let utf = lang.ends_with(".UTF-8") || lang.ends_with(".utf8") || lang.contains(".euc");
    if lang.is_empty() || !utf {
        set("LANG", lang_from_locale(locale));
    }
    set("COLORTERM", "truecolor".into());
    env
}

/// Wraps whatever prompt the user's profile defined (oh-my-posh etc. keep working) so it reports
/// the working directory with OSC 9;9 (the sequence Windows Terminal uses) on every prompt.
const POWERSHELL_SCRIPT: &str = r#"
if (-not $Global:__NTermPromptWrapped) {
  $Global:__NTermPromptWrapped = $true
  $Global:__NTermOriginalPrompt = $function:prompt
  function Global:prompt {
    $out = & $Global:__NTermOriginalPrompt
    $loc = $ExecutionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') {
      "$([char]27)]9;9;`"$($loc.ProviderPath)`"$([char]27)\" + $out
    } else {
      $out
    }
  }
}
"#;

pub struct ShellLaunch {
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

pub fn is_powershell(exe: &str) -> bool {
    let name = Path::new(exe).file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    name == "pwsh.exe" || name == "powershell.exe"
}

pub fn launch(kind: ShellKind, exe: &str, mut env: Vec<(String, String)>) -> ShellLaunch {
    if is_powershell(exe) {
        // Same pattern as VS Code (-noexit -command ...). -EncodedCommand avoids command-line quoting
        // issues and is not subject to the script execution policy. The user's profile still loads first.
        let utf16: Vec<u8> = POWERSHELL_SCRIPT.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        return ShellLaunch { args: vec!["-NoExit".into(), "-EncodedCommand".into(), base64(&utf16)], env };
    }
    if kind == ShellKind::Cmd {
        // $e = ESC, $P = current drive and path.
        let prev = env
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("PROMPT"))
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| "$P$G".into());
        env.retain(|(k, _)| !k.eq_ignore_ascii_case("PROMPT"));
        env.push(("PROMPT".into(), format!("$e]9;9;$P$e\\{prev}")));
    }
    ShellLaunch { args: vec![], env }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_known_values() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn lang() {
        assert_eq!(lang_from_locale("th-TH"), "th_TH.UTF-8");
        assert_eq!(lang_from_locale("en"), "en_US.UTF-8");
    }
}
