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
/// the working directory with OSC 9;9 (the sequence Windows Terminal uses) on every prompt, and
/// marks commands like VS Code's shell integration (OSC 633: A prompt start, B input start,
/// E command line, C executed, D;<0|1> finished), which the renderer turns into command marks
/// (src/renderer/lib/command-marks.ts). Modelled on VS Code's shellIntegration.ps1 (MIT).
const POWERSHELL_SCRIPT: &str = r#"
if (-not $Global:__NTermPromptWrapped) {
  $Global:__NTermPromptWrapped = $true
  $Global:__NTermOriginalPrompt = $function:prompt
  $Global:__NTermLastHistoryId = -1
  function Global:prompt {
    # Read the last command's status before anything else changes $?.
    $failed = -not $Global:?
    Set-StrictMode -Off
    $e = [char]27
    $last = Get-History -Count 1
    $pre = ''
    if ($Global:__NTermLastHistoryId -ne -1) {
      if ($last -and $last.Id -ne $Global:__NTermLastHistoryId) {
        $pre = "$e]633;D;$([int]$failed)$e\"
      } else {
        # Nothing new ran (empty line, Ctrl+C at the prompt).
        $pre = "$e]633;D$e\"
      }
    }
    $Global:__NTermLastHistoryId = if ($last) { $last.Id } else { 0 }
    $out = & $Global:__NTermOriginalPrompt
    $loc = $ExecutionContext.SessionState.Path.CurrentLocation
    $cwd = ''
    if ($loc.Provider.Name -eq 'FileSystem') {
      $cwd = "$e]9;9;`"$($loc.ProviderPath)`"$e\"
    }
    "$pre$e]633;A$e\$cwd" + $out + "$e]633;B$e\"
  }
  if (Get-Command PSConsoleHostReadLine -ErrorAction SilentlyContinue) {
    $Global:__NTermOriginalReadLine = $function:PSConsoleHostReadLine
    function Global:PSConsoleHostReadLine {
      $line = & $Global:__NTermOriginalReadLine
      $e = [char]27
      $sb = New-Object System.Text.StringBuilder
      foreach ($ch in ([string]$line).ToCharArray()) {
        if ($ch -eq '\') { [void]$sb.Append('\\') }
        elseif ($ch -eq ';') { [void]$sb.Append('\x3b') }
        elseif ([int]$ch -lt 32) { [void]$sb.Append(('\x{0:x2}' -f [int]$ch)) }
        else { [void]$sb.Append($ch) }
      }
      [Console]::Write("$e]633;E;$($sb.ToString())$e\$e]633;C$e\")
      $line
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

/// cmd's PROMPT ($e = ESC, $P = current drive and path): the working directory (OSC 9;9) and the
/// prompt / input marks (OSC 633 A / B). cmd cannot report exit codes or when a command starts.
fn cmd_prompt(prev: &str) -> String {
    format!("$e]633;A$e\\$e]9;9;$P$e\\{prev}$e]633;B$e\\")
}

pub fn launch(kind: ShellKind, exe: &str, mut env: Vec<(String, String)>) -> ShellLaunch {
    if is_powershell(exe) {
        // Same pattern as VS Code (-noexit -command ...). -EncodedCommand avoids command-line quoting
        // issues and is not subject to the script execution policy. The user's profile still loads first.
        let utf16: Vec<u8> = POWERSHELL_SCRIPT.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        return ShellLaunch { args: vec!["-NoExit".into(), "-EncodedCommand".into(), base64(&utf16)], env };
    }
    if kind == ShellKind::Cmd {
        let prev = env
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("PROMPT"))
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| "$P$G".into());
        env.retain(|(k, _)| !k.eq_ignore_ascii_case("PROMPT"));
        env.push(("PROMPT".into(), cmd_prompt(&prev)));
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
    fn cmd_prompt_marks_the_prompt() {
        assert_eq!(cmd_prompt("$P$G"), "$e]633;A$e\\$e]9;9;$P$e\\$P$G$e]633;B$e\\");
        let env = launch(ShellKind::Cmd, "C:\\Windows\\System32\\cmd.exe", vec![("Prompt".into(), "$N$G".into())]).env;
        assert_eq!(env, vec![("PROMPT".to_string(), cmd_prompt("$N$G"))]);
    }

    #[test]
    fn lang() {
        assert_eq!(lang_from_locale("th-TH"), "th_TH.UTF-8");
        assert_eq!(lang_from_locale("en"), "en_US.UTF-8");
    }
}
