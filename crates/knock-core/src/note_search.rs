//! Ranked search over the notes an agent can see: BM25 with more weight on
//! names, tags and headings, plus notes linked to the best matches.

use crate::note_graph::{Entry, Graph, NoteId};
use std::collections::{BTreeMap, HashMap, HashSet};

const K1: f64 = 1.2;
const B: f64 = 0.75;
const NAME_WEIGHT: f64 = 4.0;
const TAG_WEIGHT: f64 = 3.0;
const HEADING_WEIGHT: f64 = 2.0;
/// Share of its score a match passes on to the notes it is linked with.
const LINK_SHARE: f64 = 0.25;
const LINK_SOURCES: usize = 5;
const MIN_PREFIX: usize = 4;
const EXCERPT_CHARS: usize = 400;
const SNIPPET_CHARS: usize = 140;
/// Text of the line kept before the match in a snippet.
const SNIPPET_LEAD: usize = 30;
/// From here on two notes are about the same thing.
const SIMILAR: f64 = 0.5;

const STOPWORDS: &[&str] = &[
    "a", "al", "an", "and", "are", "as", "at", "be", "by", "como", "con", "de", "del", "do", "el",
    "en", "es", "esta", "este", "for", "from", "how", "in", "is", "it", "la", "las", "lo", "los",
    "mi", "no", "o", "of", "on", "or", "para", "por", "que", "se", "si", "sin", "su", "the",
    "this", "to", "un", "una", "with", "y",
];

pub struct Match<'a> {
    pub entry: &'a Entry,
    pub score: f64,
    pub excerpt: String,
    /// Found only because this note is linked with it.
    pub via: Option<NoteId>,
}

fn fold(c: char) -> char {
    match c {
        'á' | 'à' | 'ä' | 'â' | 'ã' => 'a',
        'é' | 'è' | 'ë' | 'ê' => 'e',
        'í' | 'ì' | 'ï' | 'î' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' | 'õ' => 'o',
        'ú' | 'ù' | 'ü' | 'û' => 'u',
        'ñ' => 'n',
        'ç' => 'c',
        c => c,
    }
}

/// Lowercase words without accents; stopwords dropped.
pub fn tokens(text: &str) -> Vec<String> {
    text.to_lowercase()
        .chars()
        .map(fold)
        .collect::<String>()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty() && !STOPWORDS.contains(w))
        .map(str::to_string)
        .collect()
}

/// Same word, or one starts with the other (`deploy` / `deploys`).
fn word_weight(query: &str, word: &str) -> f64 {
    if query == word {
        return 1.0;
    }
    let (short, long) = if query.len() < word.len() {
        (query, word)
    } else {
        (word, query)
    };
    if short.chars().count() >= MIN_PREFIX && long.starts_with(short) {
        short.len() as f64 / long.len() as f64
    } else {
        0.0
    }
}

struct Doc {
    weights: HashMap<String, f64>,
    len: f64,
}

fn doc(e: &Entry) -> Doc {
    let mut weights: HashMap<String, f64> = HashMap::new();
    let mut len = 0.0;
    let mut add = |text: &str, weight: f64| {
        for t in tokens(text) {
            *weights.entry(t).or_default() += weight;
            len += 1.0;
        }
    };
    add(&e.id.name, NAME_WEIGHT);
    for t in &e.tags {
        add(t, TAG_WEIGHT);
    }
    for h in &e.headings {
        add(h, HEADING_WEIGHT);
    }
    add(e.text.as_deref().unwrap_or(""), 1.0);
    Doc { weights, len }
}

pub fn search<'a>(
    graph: &'a Graph,
    query: &str,
    accept: impl Fn(&Entry) -> bool,
    limit: usize,
) -> Vec<Match<'a>> {
    let mut words = tokens(query);
    words.sort();
    words.dedup();
    let docs: Vec<(&Entry, Doc)> = graph.entries().iter().map(|e| (e, doc(e))).collect();
    if words.is_empty() || docs.is_empty() {
        return Vec::new();
    }
    let n = docs.len() as f64;
    let avg = (docs.iter().map(|(_, d)| d.len).sum::<f64>() / n).max(1.0);

    let mut scores: Vec<f64> = vec![0.0; docs.len()];
    for w in &words {
        let tf: Vec<f64> = docs
            .iter()
            .map(|(_, d)| {
                d.weights
                    .iter()
                    .map(|(t, weight)| word_weight(w, t) * weight)
                    .sum()
            })
            .collect();
        let df = tf.iter().filter(|x| **x > 0.0).count() as f64;
        let idf = ((n - df + 0.5) / (df + 0.5) + 1.0).ln();
        for (i, f) in tf.iter().enumerate() {
            let norm = K1 * (1.0 - B + B * docs[i].1.len / avg);
            scores[i] += idf * f * (K1 + 1.0) / (f + norm);
        }
    }

    let mut order: Vec<usize> = (0..docs.len()).filter(|i| scores[*i] > 0.0).collect();
    order.sort_by(|a, b| scores[*b].total_cmp(&scores[*a]));

    let mut linked: BTreeMap<NoteId, (f64, NoteId)> = BTreeMap::new();
    for i in order.iter().take(LINK_SOURCES) {
        let (e, _) = docs[*i];
        let out = graph.links(e).into_iter().filter_map(|l| {
            Some(NoteId {
                scope: l.scope?,
                name: l.target,
            })
        });
        let back = graph.backlinks(&e.id).into_iter().map(|b| NoteId {
            scope: b.scope,
            name: b.name,
        });
        for id in out.chain(back).collect::<HashSet<_>>() {
            let share = scores[*i] * LINK_SHARE;
            let best = linked.entry(id).or_insert((0.0, e.id.clone()));
            if share > best.0 {
                *best = (share, e.id.clone());
            }
        }
    }

    let mut out: Vec<Match> = docs
        .iter()
        .enumerate()
        .filter(|(_, (e, _))| accept(e))
        .filter_map(|(i, (e, _))| {
            let link = linked.get(&e.id).filter(|(_, from)| *from != e.id);
            let score = scores[i] + link.map_or(0.0, |(s, _)| *s);
            (score > 0.0).then(|| Match {
                entry: e,
                score,
                excerpt: excerpt(e.text.as_deref().unwrap_or(""), &words),
                via: link.filter(|_| scores[i] == 0.0).map(|(_, id)| id.clone()),
            })
        })
        .collect();
    out.sort_by(|a, b| b.score.total_cmp(&a.score));
    out.truncate(limit);
    out
}

/// The paragraph with most of the words.
fn excerpt(text: &str, words: &[String]) -> String {
    let mut best = (0, "");
    for p in text.split("\n\n").map(str::trim).filter(|p| !p.is_empty()) {
        let t = tokens(p);
        let hits = words
            .iter()
            .filter(|w| t.iter().any(|x| word_weight(w, x) > 0.0))
            .count();
        if best.1.is_empty() || hits > best.0 {
            best = (hits, p);
        }
    }
    let best = best.1;
    let mut out: String = best.chars().take(EXCERPT_CHARS).collect();
    if out.len() < best.len() {
        out.push('…');
    }
    out
}

/// Lowercase and without accents, one char for each char of `text`.
fn fold_text(text: &str) -> String {
    text.chars()
        .map(|c| fold(c.to_lowercase().next().unwrap_or(c)))
        .collect()
}

pub struct Found<'a> {
    pub entry: &'a Entry,
    /// Line of the text (from 1) with most of the words and a piece of it;
    /// `None` when they are only in the name or the tags.
    pub line: Option<(usize, String)>,
}

/// Notes with every word of the query in their name, tags or text. Unlike
/// [`search`] a piece of a word is enough: it serves a search box, whose query
/// is half written most of the time. Those named like the query go first, then
/// the latest.
pub fn find<'a>(graph: &'a Graph, query: &str, limit: usize) -> Vec<Found<'a>> {
    let query = fold_text(query);
    let words: Vec<&str> = query.split_whitespace().collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut found: Vec<(bool, Found)> = graph
        .entries()
        .iter()
        .filter_map(|e| {
            let name = fold_text(&e.id.name);
            let tags = fold_text(&e.tags.join(" "));
            let raw = e.text.as_deref().unwrap_or("");
            let text = fold_text(raw);
            words
                .iter()
                .all(|w| name.contains(w) || tags.contains(w) || text.contains(w))
                .then(|| {
                    let named = words.iter().all(|w| name.contains(w));
                    let line = best_line(raw, &text, &words);
                    (named, Found { entry: e, line })
                })
        })
        .collect();
    found.sort_by(|(a_named, a), (b_named, b)| {
        b_named
            .cmp(a_named)
            .then_with(|| b.entry.meta.modified.cmp(&a.entry.meta.modified))
    });
    found.truncate(limit);
    found.into_iter().map(|(_, f)| f).collect()
}

fn best_line(raw: &str, folded: &str, words: &[&str]) -> Option<(usize, String)> {
    let mut best: Option<(usize, usize, &str, &str)> = None;
    for (i, (line, folded)) in raw.split('\n').zip(folded.split('\n')).enumerate() {
        let hits = words.iter().filter(|w| folded.contains(**w)).count();
        if hits > best.map_or(0, |b| b.0) {
            best = Some((hits, i + 1, line, folded));
        }
    }
    let (_, number, line, folded) = best?;
    let at = words.iter().filter_map(|w| folded.find(w)).min()?;
    let before = folded[..at].chars().count();
    let start = if before > SNIPPET_LEAD {
        before - SNIPPET_LEAD
    } else {
        0
    };
    let mut snippet: String = line.chars().skip(start).take(SNIPPET_CHARS).collect();
    if line.chars().count() > start + SNIPPET_CHARS {
        snippet.push('…');
    }
    let snippet = snippet.trim();
    let lead = if start > 0 { "…" } else { "" };
    Some((number, format!("{lead}{snippet}")))
}

/// Share of the words of the smaller set found in the other one.
fn overlap(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    let small = a.len().min(b.len());
    if small == 0 {
        return 0.0;
    }
    a.intersection(b).count() as f64 / small as f64
}

fn jaccard(a: &HashSet<String>, b: &HashSet<String>) -> f64 {
    let union = a.union(b).count();
    if union == 0 {
        return 0.0;
    }
    a.intersection(b).count() as f64 / union as f64
}

/// Notes that already seem to be about this, the closest first.
pub fn similar<'a>(
    graph: &'a Graph,
    title: &str,
    content: &str,
    accept: impl Fn(&Entry) -> bool,
) -> Vec<&'a Entry> {
    let title: HashSet<String> = tokens(title).into_iter().collect();
    let content: HashSet<String> = tokens(content).into_iter().collect();
    let mut found: Vec<(f64, &Entry)> = graph
        .entries()
        .iter()
        .filter(|e| accept(e))
        .filter_map(|e| {
            let name: HashSet<String> = tokens(&e.id.name).into_iter().collect();
            // One shared word says little: "Deploy" vs "Deploy in staging".
            let by_name = if name.intersection(&title).count() >= 2 || name == title {
                overlap(&name, &title)
            } else {
                0.0
            };
            let text = tokens(e.text.as_deref().unwrap_or(""))
                .into_iter()
                .collect();
            let score = by_name.max(jaccard(&content, &text));
            (score >= SIMILAR).then_some((score, e))
        })
        .collect();
    found.sort_by(|a, b| b.0.total_cmp(&a.0));
    found.into_iter().map(|(_, e)| e).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::note_graph::Stores;
    use crate::notes::{self, Scope};

    fn graph(list: &[(&str, &str)]) -> (tempfile::TempDir, Graph) {
        let d = tempfile::tempdir().unwrap();
        for (name, text) in list {
            notes::save(d.path(), name, text, None).unwrap();
        }
        let g = Graph::load(
            &Stores {
                global: Some(d.path().to_path_buf()),
                workspace: None,
            },
            |t| t,
        )
        .unwrap();
        (d, g)
    }

    fn names(g: &Graph, q: &str) -> Vec<String> {
        search(g, q, |_| true, 10)
            .into_iter()
            .map(|m| m.entry.id.name.clone())
            .collect()
    }

    #[test]
    fn ranks_by_relevance_ignoring_accents_and_word_order() {
        let (_d, g) = graph(&[
            (
                "Postgres",
                "configuración de conexiones y pool\n\notra cosa",
            ),
            ("Cocina", "recetas de arroz"),
            (
                "Redis",
                "una conexion mencionada de pasada entre otras cosas",
            ),
        ]);
        assert_eq!(names(&g, "pool de conexión postgres")[0], "Postgres");
        assert!(!names(&g, "configuracion pool").contains(&"Cocina".to_string()));
        assert!(names(&g, "de la").is_empty());
        let m = search(&g, "pool", |_| true, 1);
        assert_eq!(m[0].excerpt, "configuración de conexiones y pool");
    }

    #[test]
    fn brings_notes_linked_to_the_best_match() {
        let (_d, g) = graph(&[
            ("Deploy", "pasos para publicar, ver [[Rollback]]"),
            ("Rollback", "volver atrás"),
            ("Otra", "nada"),
        ]);
        let m = search(&g, "publicar", |_| true, 10);
        assert_eq!(m.len(), 2);
        assert_eq!(m[1].entry.id.name, "Rollback");
        assert_eq!(m[1].via.as_ref().unwrap().name, "Deploy");
        assert_eq!(m[1].via.as_ref().unwrap().scope, Scope::Global);
    }

    #[test]
    fn finds_pieces_of_words_anywhere_in_the_note() {
        let (_d, g) = graph(&[
            ("Servidores", "# Lista\n\nla conexión con Postgres\notra"),
            ("Conexiones", "nada"),
            ("Vacía", "#redes/vpn"),
        ]);
        let q = |query: &str| -> Vec<(String, Option<(usize, String)>)> {
            find(&g, query, 10)
                .into_iter()
                .map(|f| (f.entry.id.name.clone(), f.line))
                .collect()
        };
        let found = q("CONEXIO");
        assert_eq!(found[0], ("Conexiones".to_string(), None));
        assert_eq!(
            found[1],
            (
                "Servidores".to_string(),
                Some((3, "la conexión con Postgres".to_string()))
            )
        );
        // Every word, wherever each one is.
        assert_eq!(q("servid postg").len(), 1);
        assert!(q("servid vpn").is_empty());
        assert_eq!(q("#redes")[0].0, "Vacía");
        assert!(q("  ").is_empty());
    }

    #[test]
    fn snippets_of_long_lines_start_near_the_match() {
        let text = format!("{} aguja {}", "ñ".repeat(200), "x".repeat(300));
        let (_d, g) = graph(&[("Larga", &text)]);
        let (line, snippet) = find(&g, "aguja", 1)[0].line.clone().unwrap();
        assert_eq!(line, 1);
        assert!(snippet.starts_with("…ñ") && snippet.ends_with("x…"));
        assert!(snippet.contains(" aguja "));
        assert!(snippet.chars().count() <= SNIPPET_CHARS + 2);
    }

    #[test]
    fn finds_notes_about_the_same_thing() {
        let (_d, g) = graph(&[
            ("Pool de conexiones Postgres", "x"),
            ("Deploy", "y"),
            ("Arroz", "lavar arroz hervir agua sal fuego lento"),
        ]);
        let sim = |t: &str, c: &str| -> Vec<String> {
            similar(&g, t, c, |_| true)
                .into_iter()
                .map(|e| e.id.name.clone())
                .collect()
        };
        assert_eq!(
            sim("Conexiones Postgres", "z"),
            ["Pool de conexiones Postgres"]
        );
        assert_eq!(sim("deploy", "z"), ["Deploy"]);
        assert!(sim("Deploy en staging", "z").is_empty());
        assert_eq!(
            sim("Receta", "lavar el arroz, hervir agua con sal a fuego"),
            ["Arroz"]
        );
    }
}
