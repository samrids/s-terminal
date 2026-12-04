#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    // Claude Code hook mode: forward one hook event to the running app and exit (claude_hook.rs).
    if std::env::args_os().nth(1).is_some_and(|a| a == "--claude-hook") {
        std::process::exit(n_terminal_lib::claude_hook_main());
    }
    n_terminal_lib::run()
}
