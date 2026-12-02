//! Syntax inside a note's markdown: `[[references]]`, `#tags`, headings and
//! the regions that hold secrets (`||value||` and ```` ```secret ```` blocks).

use crate::notes::Scope;
use std::ops::Range;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RefKind {
    Note,
    Request,
    Flow,
}

/// One `[[target#heading|alias]]`, not resolved yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteRef {
    pub kind: RefKind,
    /// Forced by a `global:` / `workspace:` prefix.
    pub scope: Option<Scope>,
    /// Target without prefix or alias. Still includes `#heading`, because `#`
    /// is also legal in note names; see [`name_candidates`].
    pub target: String,
    /// Alias as written, separator included (`|alias`, or `\|alias` in tables).
    pub alias_suffix: String,
    pub embed: bool,
    /// Byte range of the whole reference, `!` included.
    pub range: Range<usize>,
}

impl NoteRef {
    pub fn alias(&self) -> Option<&str> {
        let a = self.alias_suffix.trim_start_matches('\\');
        let a = a.strip_prefix('|')?.trim();
        (!a.is_empty()).then_some(a)
    }
}

/// `(name, heading)` readings of a target, the longest name first.
pub fn name_candidates(target: &str) -> Vec<(&str, Option<&str>)> {
    let mut out = vec![(target.trim(), None)];
    for (i, _) in target.rmatch_indices('#') {
        let (name, heading) = (target[..i].trim(), target[i + 1..].trim());
        if !name.is_empty() && !heading.is_empty() {
            out.push((name, Some(heading)));
        }
    }
    out
}

pub fn parse_refs(src: &str) -> Vec<NoteRef> {
    let scan = scan(src);
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = src[pos..].find("[[") {
        let open = pos + i;
        if let Some(skip) = covering(&scan.code, open).or_else(|| covering(&scan.secrets, open)) {
            pos = skip.end.max(open + 1);
            continue;
        }
        let body = open + 2;
        let Some(len) = src[body..].find("]]") else {
            break;
        };
        let inner = &src[body..body + len];
        if inner.contains(['\n', '[']) {
            pos = open + 1;
            continue;
        }
        let end = body + len + 2;
        let embed = src[..open].ends_with('!');
        let range = if embed { open - 1 } else { open }..end;
        if let Some(r) = parse_inner(inner, embed, range) {
            out.push(r);
        }
        pos = end;
    }
    out
}

fn parse_inner(inner: &str, embed: bool, range: Range<usize>) -> Option<NoteRef> {
    let (target, alias_suffix) = match inner.find('|') {
        Some(i) => {
            let cut = if inner[..i].ends_with('\\') { i - 1 } else { i };
            (&inner[..cut], &inner[cut..])
        }
        None => (inner, ""),
    };
    let mut target = target.trim();
    let mut kind = RefKind::Note;
    let mut scope = None;
    if let Some((prefix, rest)) = target.split_once(':') {
        match prefix.trim().to_ascii_lowercase().as_str() {
            "global" => scope = Some(Scope::Global),
            "workspace" => scope = Some(Scope::Workspace),
            "request" => kind = RefKind::Request,
            "flow" => kind = RefKind::Flow,
            _ => {}
        }
        if scope.is_some() || kind != RefKind::Note {
            target = rest.trim();
        }
    }
    // `[[#Heading]]` points inside the same note.
    if target.is_empty() || target.starts_with('#') {
        return None;
    }
    Some(NoteRef {
        kind,
        scope,
        target: target.to_string(),
        alias_suffix: alias_suffix.to_string(),
        embed,
        range,
    })
}

/// Unique `#tags` in order of appearance, without the `#`.
pub fn tags(src: &str) -> Vec<String> {
    let scan = scan(src);
    let refs = parse_refs(src);
    let mut out: Vec<String> = Vec::new();
    for (i, _) in src.match_indices('#') {
        let starts = src[..i]
            .chars()
            .next_back()
            .is_none_or(|c| c.is_whitespace() || c == '(' || c == ',');
        if !starts
            || covering(&scan.code, i).is_some()
            || covering(&scan.secrets, i).is_some()
            || refs.iter().any(|r| r.range.contains(&i))
        {
            continue;
        }
        let rest = &src[i + 1..];
        let end = rest
            .find(|c: char| !(c.is_alphanumeric() || matches!(c, '_' | '-' | '/')))
            .unwrap_or(rest.len());
        let tag = rest[..end].trim_end_matches('/');
        if tag.chars().any(char::is_alphabetic)
            && !out.iter().any(|t| t.to_lowercase() == tag.to_lowercase())
        {
            out.push(tag.to_string());
        }
    }
    out
}

/// Whether `tag` is `filter` or nested under it (`infra/k8s` is under
/// `infra`), ignoring case and a leading `#`.
pub fn tag_matches(tag: &str, filter: &str) -> bool {
    let (tag, filter) = (
        tag.to_lowercase(),
        filter.trim_start_matches('#').to_lowercase(),
    );
    tag == filter
        || tag
            .strip_prefix(&filter)
            .is_some_and(|r| r.starts_with('/'))
}

/// Text of the `# ATX` headings.
pub fn headings(src: &str) -> Vec<String> {
    let scan = scan(src);
    let mut out = Vec::new();
    for (start, line) in lines(src) {
        if covering(&scan.code, start).is_some() || covering(&scan.secrets, start).is_some() {
            continue;
        }
        let t = line.trim();
        let level = t.bytes().take_while(|b| *b == b'#').count();
        if (1..=6).contains(&level) && t[level..].starts_with([' ', '\t']) {
            let text = t[level..].trim().trim_end_matches('#').trim();
            if !text.is_empty() {
                out.push(text.to_string());
            }
        }
    }
    out
}

/// Byte ranges of secret values, sorted and disjoint. Deliberately wider than
/// what the preview masks: an extra masked value is harmless, a missed one is
/// not.
pub fn secret_ranges(src: &str) -> Vec<Range<usize>> {
    scan(src).secrets
}

pub fn merge_ranges(mut ranges: Vec<Range<usize>>) -> Vec<Range<usize>> {
    ranges.retain(|r| !r.is_empty());
    ranges.sort_by_key(|r| (r.start, r.end));
    let mut out: Vec<Range<usize>> = Vec::new();
    for r in ranges {
        match out.last_mut() {
            Some(last) if r.start < last.end => last.end = last.end.max(r.end),
            _ => out.push(r),
        }
    }
    out
}

struct Scan {
    code: Vec<Range<usize>>,
    secrets: Vec<Range<usize>>,
}

struct Fence {
    marker: char,
    len: usize,
    secret: bool,
    indent: usize,
    /// Surely a fence for the renderer too: not nested in a list or quote.
    certain: bool,
    body: usize,
}

fn covering(ranges: &[Range<usize>], pos: usize) -> Option<&Range<usize>> {
    ranges.iter().find(|r| r.contains(&pos))
}

fn lines(src: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut pos = 0;
    src.split_inclusive('\n').map(move |l| {
        let start = pos;
        pos += l.len();
        (start, l)
    })
}

/// `(prefix, marker, run length, info)` when the line can open or close a fence.
fn fence_line(line: &str) -> Option<(&str, char, usize, &str)> {
    let mut i = 0;
    loop {
        let rest = &line[i..];
        if rest.starts_with("```") || rest.starts_with("~~~") {
            break;
        }
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 && rest[digits..].starts_with(['.', ')']) {
            i += digits + 1;
        } else if rest.starts_with([' ', '\t', '>', '-', '*', '+']) {
            i += 1;
        } else {
            return None;
        }
    }
    let rest = &line[i..];
    let marker = rest.chars().next()?;
    let len = rest.chars().take_while(|c| *c == marker).count();
    let info = rest[len..].trim();
    if marker == '`' && info.contains('`') {
        return None;
    }
    Some((&line[..i], marker, len, info))
}

fn scan(src: &str) -> Scan {
    let mut code: Vec<Range<usize>> = Vec::new();
    let mut secrets: Vec<Range<usize>> = Vec::new();
    let mut open: Option<Fence> = None;

    for (start, line) in lines(src) {
        let fence = fence_line(line);
        let is_secret = |info: &str| {
            info.split_whitespace()
                .next()
                .is_some_and(|w| w.eq_ignore_ascii_case("secret"))
        };
        if let Some(f) = open.as_mut() {
            match fence {
                Some((_, m, len, "")) if m == f.marker && len >= f.len => {
                    if f.secret {
                        secrets.push(trimmed(src, f.body..start));
                    } else if f.certain {
                        code.push(f.body..start);
                    }
                    open = None;
                    continue;
                }
                Some((_, _, _, info)) if !f.secret && is_secret(info) => {}
                _ => {
                    let indent = line.len() - line.trim_start_matches(' ').len();
                    if !line.trim().is_empty() && indent < f.indent {
                        f.certain = false;
                    }
                    continue;
                }
            }
        }
        if let Some((prefix, marker, len, info)) = fence {
            open = Some(Fence {
                marker,
                len,
                secret: is_secret(info),
                indent: prefix.len(),
                certain: prefix.len() <= 3 && prefix.bytes().all(|b| b == b' '),
                body: start + line.len(),
            });
        }
    }
    if let Some(f) = open.filter(|f| f.secret) {
        secrets.push(trimmed(src, f.body..src.len()));
    }

    let blocks = [code.clone(), secrets.clone()].concat();
    for (start, line) in lines(src) {
        if !blocks.iter().any(|r| r.contains(&start)) {
            scan_inline(start, line, &mut code, &mut secrets);
        }
    }
    // `||tight||` counts as a secret even inside code; spaced `a || b || c` is
    // an ordinary expression there.
    for (start, line) in lines(src) {
        let mut i = 0;
        while let Some(p) = line[i..].find("||") {
            let at = i + p;
            match secret_at(line, at) {
                Some(v) if line[v.clone()].trim() == &line[v.clone()] => {
                    i = v.end + 2;
                    secrets.push(start + v.start..start + v.end);
                }
                _ => i = at + 1,
            }
        }
    }
    Scan {
        code,
        secrets: merge_ranges(secrets),
    }
}

fn trimmed(src: &str, r: Range<usize>) -> Range<usize> {
    let s = &src[r.clone()];
    let start = r.start + (s.len() - s.trim_start().len());
    start..(start + s.trim().len())
}

/// Value range of a `||value||` opening at `at`.
fn secret_at(line: &str, at: usize) -> Option<Range<usize>> {
    let body = at + 2;
    let rest = line.get(body..)?;
    let len = rest.find(['|', '\n'])?;
    (len > 0 && rest[len..].starts_with("||")).then_some(body..body + len)
}

fn scan_inline(
    start: usize,
    line: &str,
    code: &mut Vec<Range<usize>>,
    secrets: &mut Vec<Range<usize>>,
) {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if bytes.get(i + 1) == Some(&b'`') => i += 2,
            b'`' => {
                let run = bytes[i..].iter().take_while(|b| **b == b'`').count();
                let mut j = i + run;
                let mut close = None;
                while j < bytes.len() {
                    if bytes[j] != b'`' {
                        j += 1;
                        continue;
                    }
                    let r = bytes[j..].iter().take_while(|b| **b == b'`').count();
                    if r == run {
                        close = Some(j);
                        break;
                    }
                    j += r;
                }
                match close {
                    Some(c) => {
                        code.push(start + i..start + c + run);
                        i = c + run;
                    }
                    None => i += run,
                }
            }
            b'|' => match bytes
                .get(i + 1)
                .filter(|b| **b == b'|')
                .and_then(|_| secret_at(line, i))
            {
                Some(v) => {
                    i = v.end + 2;
                    secrets.push(start + v.start..start + v.end);
                }
                None => i += 1,
            },
            _ => i += 1,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn secrets(src: &str) -> Vec<&str> {
        secret_ranges(src).into_iter().map(|r| &src[r]).collect()
    }

    #[test]
    fn parses_reference_forms() {
        let src = "[[A]] ![[B#Sec]] [[global:C|see c]] [[request:users/create]] [[flow:signup]]";
        let r = parse_refs(src);
        assert_eq!(r.len(), 5);
        assert_eq!(&src[r[1].range.clone()], "![[B#Sec]]");
        assert!(r[1].embed);
        assert_eq!(r[2].scope, Some(Scope::Global));
        assert_eq!((r[2].target.as_str(), r[2].alias()), ("C", Some("see c")));
        assert_eq!(r[3].kind, RefKind::Request);
        assert_eq!(r[4].kind, RefKind::Flow);
    }

    #[test]
    fn refs_skip_code_secrets_and_self_headings() {
        let src = "`[[a]]`\n```\n[[b]]\n```\n||[[c]]||\n```secret\n[[d]]\n```\n[[#here]] [[e]]";
        let names: Vec<_> = parse_refs(src).into_iter().map(|r| r.target).collect();
        assert_eq!(names, ["e"]);
    }

    #[test]
    fn table_alias_and_hash_in_names() {
        let r = parse_refs("| [[A\\|alias]] |");
        assert_eq!((r[0].target.as_str(), r[0].alias()), ("A", Some("alias")));
        assert_eq!(
            name_candidates("C# tips#Async"),
            [
                ("C# tips#Async", None),
                ("C# tips", Some("Async")),
                ("C", Some("tips#Async")),
            ]
        );
    }

    #[test]
    fn unclosed_brackets_do_not_swallow_the_next_reference() {
        let r = parse_refs("[[oops\n[[B]] x [[y [[C]]");
        let names: Vec<_> = r.into_iter().map(|r| r.target).collect();
        assert_eq!(names, ["B", "C"]);
    }

    #[test]
    fn tags_ignore_headings_numbers_code_and_urls() {
        let src = "# Title\n#infra text #a/b #123 x#no `#code` https://x.io/#frag [[N#h]] #Infra";
        assert_eq!(tags(src), ["infra", "a/b"]);
        assert_eq!(headings(src), ["Title"]);
    }

    #[test]
    fn nested_tags_match_their_parents() {
        assert!(tag_matches("Infra/k8s", "#infra"));
        assert!(tag_matches("infra", "INFRA"));
        assert!(!tag_matches("infrastructure", "infra"));
        assert!(!tag_matches("infra", "infra/k8s"));
    }

    #[test]
    fn finds_inline_and_block_secrets() {
        assert_eq!(
            secrets("k ||abc|| and || with spaces || end"),
            ["abc", " with spaces "]
        );
        assert_eq!(secrets("```secret\nl1\nl2\n```\nx"), ["l1\nl2"]);
        assert_eq!(secrets("- a\n  ~~~ SECRET\n  v\n  ~~~"), ["v"]);
        assert_eq!(secrets("> ```secret\n> v"), ["> v"]);
        assert_eq!(secrets("```secret\r\nv\r\n```\r\n"), ["v"]);
    }

    #[test]
    fn code_expressions_are_not_secrets_but_tight_values_are() {
        assert!(secrets("```sh\na || b || c\n```").is_empty());
        assert!(secrets("`a || b || c`").is_empty());
        assert_eq!(secrets("```sh\necho ||tok||\n```"), ["tok"]);
    }

    #[test]
    fn doubtful_code_is_treated_as_text() {
        // Unclosed fence, a fence whose list item ended, an escaped backtick.
        assert_eq!(secrets("```\n|| s ||"), [" s "]);
        assert_eq!(secrets("- a\n  ```\n  x\n|| s ||\n```"), [" s "]);
        assert_eq!(secrets("\\`|| s || `"), [" s "]);
        assert_eq!(secrets("- ```\n  x\n  ```\n|| s ||\n"), [" s "]);
    }

    #[test]
    fn handles_multibyte_text() {
        assert_eq!(secrets("ñ||contraseña|| é"), ["contraseña"]);
        assert_eq!(parse_refs("día → [[Año]] ✓")[0].target, "Año");
        assert_eq!(tags("ok #diseño-2"), ["diseño-2"]);
    }
}
