//! VS Code "Peacock" color support: the Rust port of src/main/peacock.ts. The color is stored as
//! `"peacock.color": "#rrggbb"` in `<project>/.vscode/settings.json` (a JSONC file).

use std::path::Path;

use serde_json::Value;

/// Removes // and /* */ comments and trailing commas (VS Code settings files are JSONC).
pub fn strip_jsonc(text: &str) -> String {
    let c: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut in_string = false;
    while i < c.len() {
        let ch = c[i];
        let next = c.get(i + 1).copied();
        if in_string {
            out.push(ch);
            if ch == '\\' {
                if let Some(n) = next {
                    out.push(n);
                }
                i += 2;
                continue;
            }
            if ch == '"' {
                in_string = false;
            }
            i += 1;
        } else if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
        } else if ch == '/' && next == Some('/') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
        } else if ch == '/' && next == Some('*') {
            i += 2;
            while i < c.len() && !(c[i] == '*' && c.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i += 2;
        } else {
            out.push(ch);
            i += 1;
        }
    }
    // Trailing commas before } or ] (outside strings, which no longer contain comments).
    let re = regex::Regex::new(r",(\s*[}\]])").expect("valid regex");
    re.replace_all(&out, "$1").into_owned()
}

/// "#abc" / "#aabbcc" / "#aabbccdd" -> "#AABBCC"; anything else -> None.
pub fn normalize_hex(value: &str) -> Option<String> {
    let v = value.trim();
    let hex = v.strip_prefix('#')?;
    if !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    match hex.len() {
        3 => Some(format!("#{}", hex.chars().flat_map(|c| [c, c]).collect::<String>()).to_uppercase()),
        6 | 8 => Some(format!("#{}", &hex[..6]).to_uppercase()),
        _ => None,
    }
}

#[derive(Debug)]
enum Tok {
    Str { start: usize, end: usize, text: String },
    Punct { ch: char, start: usize, end: usize },
    Lit { start: usize, end: usize },
}

impl Tok {
    fn start(&self) -> usize {
        match self {
            Tok::Str { start, .. } | Tok::Punct { start, .. } | Tok::Lit { start, .. } => *start,
        }
    }
    fn end(&self) -> usize {
        match self {
            Tok::Str { end, .. } | Tok::Punct { end, .. } | Tok::Lit { end, .. } => *end,
        }
    }
    fn is_punct(&self, c: char) -> bool {
        matches!(self, Tok::Punct { ch, .. } if *ch == c)
    }
}

/// Tokens of a JSONC document (char indices), skipping whitespace and comments.
fn tokenize(c: &[char]) -> Vec<Tok> {
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        if ch == '/' && c.get(i + 1) == Some(&'/') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
        } else if ch == '/' && c.get(i + 1) == Some(&'*') {
            let mut j = i + 2;
            while j + 1 < c.len() && !(c[j] == '*' && c[j + 1] == '/') {
                j += 1;
            }
            i = if j + 1 < c.len() { j + 2 } else { c.len() };
        } else if ch == '"' {
            let start = i;
            i += 1;
            while i < c.len() && c[i] != '"' {
                i += if c[i] == '\\' { 2 } else { 1 };
            }
            i = (i + 1).min(c.len());
            let raw: String = c[start..i].iter().collect();
            let text = serde_json::from_str::<String>(&raw).unwrap_or_default();
            tokens.push(Tok::Str { start, end: i, text });
        } else if "{}[]:,".contains(ch) {
            tokens.push(Tok::Punct { ch, start: i, end: i + 1 });
            i += 1;
        } else if ch.is_whitespace() {
            i += 1;
        } else {
            let start = i;
            while i < c.len() && !(c[i].is_whitespace() || "{}[]:,\"/".contains(c[i])) {
                i += 1;
            }
            tokens.push(Tok::Lit { start, end: i });
        }
    }
    tokens
}

fn slice(c: &[char], from: usize, to: usize) -> String {
    c[from.min(c.len())..to.min(c.len())].iter().collect()
}

/// Set a top-level string property in a JSONC object, editing only that spot so comments,
/// formatting and every other setting stay exactly as they were.
pub fn set_top_level_string(text: &str, key: &str, value: &str) -> Result<String, String> {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let literal = serde_json::to_string(value).unwrap_or_default();
    let key_lit = serde_json::to_string(key).unwrap_or_default();
    let c: Vec<char> = text.chars().collect();
    let tokens = tokenize(&c);
    if tokens.is_empty() {
        return Ok(format!("{{{eol}  {key_lit}: {literal}{eol}}}{eol}"));
    }
    if !tokens[0].is_punct('{') {
        return Err("settings.json is not a JSON object".into());
    }
    let mut depth = 0i32;
    let mut close_index: Option<usize> = None;
    for t in 0..tokens.len() {
        match &tokens[t] {
            Tok::Punct { ch: '{' | '[', .. } => depth += 1,
            Tok::Punct { ch: '}' | ']', .. } => {
                depth -= 1;
                if depth == 0 {
                    close_index = Some(t);
                    break;
                }
            }
            Tok::Str { text: k, .. } if depth == 1 => {
                if let (Some(colon), Some(val)) = (tokens.get(t + 1), tokens.get(t + 2)) {
                    if colon.is_punct(':') && k == key && !matches!(val, Tok::Punct { .. }) {
                        // Existing key with a scalar value: replace just the value.
                        return Ok(format!("{}{}{}", slice(&c, 0, val.start()), literal, slice(&c, val.end(), c.len())));
                    }
                }
            }
            _ => {}
        }
    }
    let close_index = close_index.ok_or("settings.json is not valid JSON")?;
    // Indent like the first member, or two spaces.
    let mut indent = "  ".to_string();
    if let Some(first_key) = tokens.iter().skip(1).find(|t| matches!(t, Tok::Str { .. })) {
        let line_start = c[..first_key.start()].iter().rposition(|&ch| ch == '\n').map_or(0, |p| p + 1);
        let lead = slice(&c, line_start, first_key.start());
        if lead.chars().all(|ch| ch == ' ' || ch == '\t') {
            indent = lead;
        }
    }
    let member = format!("{indent}{key_lit}: {literal}");
    let prev = &tokens[close_index - 1];
    let close = &tokens[close_index];
    if prev.is_punct('{') {
        return Ok(format!("{}{eol}{member}{eol}{}", slice(&c, 0, prev.end()), slice(&c, close.start(), c.len())));
    }
    let sep = if prev.is_punct(',') { "" } else { "," };
    Ok(format!("{}{sep}{eol}{member}{}", slice(&c, 0, prev.end()), slice(&c, prev.end(), c.len())))
}

/// Write the project color as Peacock's "peacock.color" (creating .vscode/settings.json if
/// needed). `None` writes an empty string, which makes Peacock remove its colors.
pub fn write_peacock_color(project_root: &Path, color: Option<&str>) -> Result<(), String> {
    let dir = project_root.join(".vscode");
    let file = dir.join("settings.json");
    let text = match std::fs::read_to_string(&file) {
        Ok(t) => t,
        Err(_) => {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            String::new()
        }
    };
    let (bom, body) = match text.strip_prefix('\u{FEFF}') {
        Some(rest) => (true, rest),
        None => (false, text.as_str()),
    };
    let value = color.and_then(normalize_hex).unwrap_or_default();
    let next = set_top_level_string(body, "peacock.color", &value)?;
    std::fs::write(&file, format!("{}{next}", if bom { "\u{FEFF}" } else { "" })).map_err(|e| e.to_string())
}

pub fn read_peacock_color(project_root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(project_root.join(".vscode").join("settings.json")).ok()?;
    let parsed: Value = serde_json::from_str(&strip_jsonc(text.trim_start_matches('\u{FEFF}'))).ok()?;
    parsed.get("peacock.color").and_then(Value::as_str).and_then(normalize_hex)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex() {
        assert_eq!(normalize_hex("#abc").as_deref(), Some("#AABBCC"));
        assert_eq!(normalize_hex(" #a1b2c3ff ").as_deref(), Some("#A1B2C3"));
        assert_eq!(normalize_hex("red"), None);
    }

    #[test]
    fn strips_comments_and_trailing_commas() {
        let t = "{\n // c\n \"a\": \"x//y\", /* b */\n \"b\": [1,2,],\n}";
        let v: Value = serde_json::from_str(&strip_jsonc(t)).unwrap();
        assert_eq!(v["a"], "x//y");
    }

    #[test]
    fn set_string_keeps_formatting() {
        let t = "{\n    // keep\n    \"editor.fontSize\": 14\n}\n";
        let out = set_top_level_string(t, "peacock.color", "#112233").unwrap();
        assert_eq!(out, "{\n    // keep\n    \"editor.fontSize\": 14,\n    \"peacock.color\": \"#112233\"\n}\n");
        let again = set_top_level_string(&out, "peacock.color", "").unwrap();
        assert!(again.contains("\"peacock.color\": \"\""));
        assert_eq!(set_top_level_string("", "k", "v").unwrap(), "{\n  \"k\": \"v\"\n}\n");
        assert_eq!(set_top_level_string("{}", "k", "v").unwrap(), "{\n  \"k\": \"v\"\n}");
    }
}
