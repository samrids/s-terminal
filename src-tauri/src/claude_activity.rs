//! What Claude is doing right now, per terminal (owner decision 2026-12-06).
//!
//! Read from the end of Claude Code's JSONL transcript (the same file as claude_context.rs), not
//! from a hook: a PreToolUse hook on every tool would start a process for every tool call, also in
//! Claude sessions outside the app (the hook settings are global).
//!
//! The transcript has one `assistant` line per content block of a reply; a `tool_use` block whose
//! `tool_result` (in a later `user` line) has not arrived yet is a tool that is still running.
//! Only the tool's name and a short subject reach the renderer: the file name for file tools,
//! the description Claude wrote for a shell command (never the command), the pattern of a search,
//! the host of a fetched URL. Never a tool's output or a prompt.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::Value;

/// Longest subject sent to the renderer.
const MAX_SUBJECT_CHARS: usize = 80;

/// What the renderer gets (event "claude:activity").
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    pub session_id: String,
    /// The running tool; None = Claude is thinking / writing (no tool running).
    pub tool: Option<String>,
    /// e.g. the file name, or the description of a shell command.
    pub subject: Option<String>,
    /// Other tools running at the same time (parallel tool calls).
    pub more: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Activity {
    Tool { tool: String, subject: Option<String>, more: u32 },
    Thinking,
}

/// One line of text, at most MAX_SUBJECT_CHARS characters.
fn clean(s: &str) -> Option<String> {
    let one_line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = one_line.chars().filter(|c| !c.is_control()).take(MAX_SUBJECT_CHARS).collect();
    if one_line.chars().count() > MAX_SUBJECT_CHARS {
        out.pop();
        out.push('…');
    }
    (!out.is_empty()).then_some(out)
}

fn file_name(p: &str) -> Option<String> {
    clean(p.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(p))
}

fn host(url: &str) -> Option<String> {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let h = rest.split(['/', '?', '#']).next().unwrap_or("");
    // Drop "user:password@".
    clean(h.rsplit('@').next().unwrap_or(h))
}

/// The tool's display name and subject. Shell commands are described only by Claude's own
/// description: the command line itself can hold anything.
pub fn describe(name: &str, input: &Value) -> (String, Option<String>) {
    let s = |k: &str| input.get(k).and_then(Value::as_str);
    // mcp__<server>__<tool>
    if let Some(rest) = name.strip_prefix("mcp__") {
        if let Some((server, tool)) = rest.split_once("__") {
            return (clean(tool).unwrap_or_else(|| "MCP".into()), clean(server));
        }
    }
    let subject = match name {
        "Read" | "Edit" | "MultiEdit" | "Write" | "NotebookEdit" | "NotebookRead" => {
            s("file_path").or_else(|| s("notebook_path")).and_then(file_name)
        }
        "Bash" | "PowerShell" | "Agent" | "Task" => s("description").and_then(clean),
        "Grep" | "Glob" => s("pattern").and_then(clean),
        "WebFetch" => s("url").and_then(host),
        "WebSearch" => s("query").and_then(clean),
        "Skill" => s("skill").and_then(clean),
        "TaskCreate" => s("subject").and_then(clean),
        _ => None,
    };
    (clean(name).unwrap_or_else(|| "Tool".into()), subject)
}

fn json_type(v: &Value) -> Option<&str> {
    v.get("type").and_then(Value::as_str)
}

/// Walks a transcript backwards (newest line first) and works out the activity.
#[derive(Default)]
pub struct Scanner {
    /// tool_use ids whose result came after the lines seen so far.
    results: HashSet<String>,
    /// Message id of the newest reply (its blocks are separate lines).
    reply: Option<String>,
    /// Tool calls of that reply, newest first: (id, name, subject).
    tools: Vec<(String, String, Option<String>)>,
}

impl Scanner {
    /// Feeds one line (newest first). Some = the answer is known, stop reading.
    pub fn line(&mut self, line: &[u8]) -> Option<Option<Activity>> {
        // Cheap filter before parsing: only conversation lines and compactions matter.
        let relevant = contains(line, b"\"assistant\"") || contains(line, b"\"user\"") || contains(line, b"compact_boundary");
        if !relevant {
            return None;
        }
        let v: Value = serde_json::from_slice(line).ok()?;
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            return None;
        }
        match json_type(&v) {
            Some("system") if v.get("subtype").and_then(Value::as_str) == Some("compact_boundary") => Some(self.finish()),
            Some("user") => {
                let content = v.get("message").and_then(|m| m.get("content"));
                let items = content.and_then(Value::as_array);
                let results: Vec<&str> = items
                    .map(|a| {
                        a.iter()
                            .filter(|i| json_type(i) == Some("tool_result"))
                            .filter_map(|i| i.get("tool_use_id").and_then(Value::as_str))
                            .collect()
                    })
                    .unwrap_or_default();
                if !results.is_empty() {
                    self.results.extend(results.into_iter().map(str::to_string));
                    return None;
                }
                if v.get("isMeta").and_then(Value::as_bool) == Some(true) {
                    return None;
                }
                // A prompt: with no reply after it Claude is thinking about it; otherwise it is
                // older than the newest reply.
                Some(if self.reply.is_none() { Some(Activity::Thinking) } else { self.finish() })
            }
            Some("assistant") => {
                let msg = v.get("message")?;
                if msg.get("model").and_then(Value::as_str) == Some("<synthetic>") {
                    return None;
                }
                let id = msg.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                match &self.reply {
                    None => self.reply = Some(id),
                    Some(r) if *r != id => return Some(self.finish()),
                    Some(_) => {}
                }
                for item in msg.get("content").and_then(Value::as_array).into_iter().flatten().rev() {
                    if json_type(item) != Some("tool_use") {
                        continue;
                    }
                    let (Some(id), Some(name)) =
                        (item.get("id").and_then(Value::as_str), item.get("name").and_then(Value::as_str))
                    else {
                        continue;
                    };
                    let (tool, subject) = describe(name, item.get("input").unwrap_or(&Value::Null));
                    self.tools.push((id.to_string(), tool, subject));
                }
                None
            }
            _ => None,
        }
    }

    /// The answer from what was read (also when the start of the file was reached).
    pub fn finish(&mut self) -> Option<Activity> {
        self.reply.as_ref()?;
        // Oldest first: the tool Claude started first is the one shown.
        let running: Vec<_> = self.tools.iter().rev().filter(|(id, _, _)| !self.results.contains(id)).collect();
        Some(match running.first() {
            Some((_, tool, subject)) => {
                Activity::Tool { tool: tool.clone(), subject: subject.clone(), more: (running.len() - 1) as u32 }
            }
            None => Activity::Thinking,
        })
    }
}

fn contains(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn run(lines: &[Value]) -> Option<Activity> {
        let mut s = Scanner::default();
        for l in lines.iter().rev() {
            if let Some(a) = s.line(serde_json::to_string(l).unwrap().as_bytes()) {
                return a;
            }
        }
        s.finish()
    }

    fn tool_use(msg: &str, id: &str, name: &str, input: Value) -> Value {
        json!({ "type": "assistant", "message": { "id": msg, "model": "claude-opus-5-5",
            "content": [{ "type": "tool_use", "id": id, "name": name, "input": input }] } })
    }

    fn result(id: &str) -> Value {
        json!({ "type": "user", "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": id, "content": "secret output" }] } })
    }

    fn thinking(msg: &str) -> Value {
        json!({ "type": "assistant", "message": { "id": msg, "model": "claude-opus-5-5", "content": [{ "type": "thinking", "thinking": "" }] } })
    }

    fn prompt(text: &str) -> Value {
        json!({ "type": "user", "message": { "role": "user", "content": text } })
    }

    #[test]
    fn running_tool_and_finished_tool() {
        let bash = tool_use("m1", "t1", "Bash", json!({ "command": "TOKEN=abc npm test", "description": "Run the tests" }));
        let a = run(&[prompt("hi"), thinking("m1"), bash.clone()]);
        assert_eq!(a, Some(Activity::Tool { tool: "Bash".into(), subject: Some("Run the tests".into()), more: 0 }));
        // Its result arrived: Claude is thinking about it.
        assert_eq!(run(&[prompt("hi"), thinking("m1"), bash, result("t1"), json!({ "type": "api-request" })]), Some(Activity::Thinking));
    }

    #[test]
    fn prompt_without_reply_is_thinking_and_nothing_is_nothing() {
        let old = tool_use("m0", "t0", "Read", json!({ "file_path": "D:\\p\\a.ts" }));
        assert_eq!(run(&[old, result("t0"), prompt("next question"), json!({ "type": "ai-title" })]), Some(Activity::Thinking));
        assert_eq!(run(&[json!({ "type": "mode" })]), None);
    }

    #[test]
    fn parallel_tools_show_the_first_still_running() {
        let lines = [
            prompt("go"),
            tool_use("m1", "a", "Read", json!({ "file_path": "D:\\p\\src\\App.tsx" })),
            tool_use("m1", "b", "Grep", json!({ "pattern": "useClaude" })),
            tool_use("m1", "c", "Glob", json!({ "pattern": "**/*.rs" })),
            result("a"),
        ];
        assert_eq!(run(&lines), Some(Activity::Tool { tool: "Grep".into(), subject: Some("useClaude".into()), more: 1 }));
    }

    #[test]
    fn older_replies_and_sidechains_do_not_count() {
        let lines = [
            tool_use("m0", "old", "Bash", json!({ "command": "sleep 100" })), // never got a result (interrupted)
            tool_use("m1", "t1", "Edit", json!({ "file_path": "/d/p/lib.rs" })),
            json!({ "type": "assistant", "isSidechain": true, "message": { "id": "x", "content": [{ "type": "tool_use", "id": "s", "name": "Bash", "input": {} }] } }),
        ];
        assert_eq!(run(&lines), Some(Activity::Tool { tool: "Edit".into(), subject: Some("lib.rs".into()), more: 0 }));
        let compacted = [tool_use("m0", "old", "Bash", json!({})), json!({ "type": "system", "subtype": "compact_boundary" })];
        assert_eq!(run(&compacted), None);
    }

    #[test]
    fn describes_tools_without_their_content() {
        let (t, s) = describe("Bash", &json!({ "command": "curl -H 'Authorization: x' ..." }));
        assert_eq!((t.as_str(), s), ("Bash", None));
        assert_eq!(describe("WebFetch", &json!({ "url": "https://user:pw@docs.rs/serde?x=1" })).1.as_deref(), Some("docs.rs"));
        assert_eq!(describe("Write", &json!({ "file_path": "C:\\a\\b\\.env" })).1.as_deref(), Some(".env"));
        assert_eq!(
            describe("mcp__example_db__run_sql", &json!({ "sql": "select 1" })),
            ("run_sql".to_string(), Some("example_db".to_string()))
        );
        let long = describe("Agent", &json!({ "description": format!("ค้นหา\n{}", "x".repeat(200)) })).1.unwrap();
        assert_eq!(long.chars().count(), MAX_SUBJECT_CHARS);
        assert!(long.starts_with("ค้นหา x") && long.ends_with('…'));
        assert_eq!(describe("SomethingNew", &json!({ "a": "b" })), ("SomethingNew".to_string(), None));
    }
}
