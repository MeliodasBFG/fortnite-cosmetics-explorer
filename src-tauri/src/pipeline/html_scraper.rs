use crate::pipeline::build_detector::extract_build_version;
use crate::pipeline::key_resolver::{normalize_aes_key, normalize_pak_guid, DynamicAesKey};
use std::collections::HashMap;

/// Extracted AES payload from an HTML page such as `https://fnlookup.github.io/aes/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScrapedAesHtml {
    pub build: Option<String>,
    pub main_key: Option<String>,
    pub dynamic_keys: Vec<DynamicAesKey>,
}

/// Minimal structural DOM node for tolerant HTML querying without regexes.
#[derive(Debug, Clone)]
enum HtmlNode {
    Element {
        tag: String,
        attrs: HashMap<String, String>,
        children: Vec<HtmlNode>,
    },
    Text(String),
}

const VOID_TAGS: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];

/// Parses arbitrary HTML into a resilient DOM tree, tolerating unclosed tags,
/// changed class names, comments, and embedded scripts/styles.
fn parse_html_dom(html: &str) -> Vec<HtmlNode> {
    let bytes = html.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    let mut stack: Vec<(String, HashMap<String, String>, Vec<HtmlNode>)> = Vec::new();
    let mut roots: Vec<HtmlNode> = Vec::new();

    let push_node = |stack: &mut Vec<(String, HashMap<String, String>, Vec<HtmlNode>)>,
                     roots: &mut Vec<HtmlNode>,
                     node: HtmlNode| {
        if let Some(top) = stack.last_mut() {
            top.2.push(node);
        } else {
            roots.push(node);
        }
    };

    while i < len {
        if bytes[i] == b'<' {
            // Comment <!-- ... -->
            if html[i..].starts_with("<!--") {
                if let Some(end) = html[i + 4..].find("-->") {
                    i = i + 4 + end + 3;
                    continue;
                } else {
                    break;
                }
            }
            // Doctype or declaration <!...>
            if html[i..].starts_with("<!") || html[i..].starts_with("<?") {
                if let Some(end) = html[i..].find('>') {
                    i = i + end + 1;
                    continue;
                } else {
                    break;
                }
            }

            // Closing tag </tag>
            if i + 1 < len && bytes[i + 1] == b'/' {
                if let Some(gt_rel) = html[i + 2..].find('>') {
                    let close_tag = html[i + 2..i + 2 + gt_rel]
                        .trim()
                        .to_ascii_lowercase();
                    i = i + 2 + gt_rel + 1;
                    // Pop up to matching tag if present on stack
                    if let Some(pos) = stack.iter().rposition(|(t, _, _)| t == &close_tag) {
                        while stack.len() > pos {
                            if let Some((tag, attrs, children)) = stack.pop() {
                                push_node(
                                    &mut stack,
                                    &mut roots,
                                    HtmlNode::Element {
                                        tag,
                                        attrs,
                                        children,
                                    },
                                );
                            }
                        }
                    }
                    continue;
                } else {
                    break;
                }
            }

            // Opening tag <tag attr="val" ...>
            let tag_start = i + 1;
            let mut cursor = tag_start;
            while cursor < len
                && !bytes[cursor].is_ascii_whitespace()
                && bytes[cursor] != b'>'
                && bytes[cursor] != b'/'
            {
                cursor += 1;
            }
            let tag_name = html[tag_start..cursor].to_ascii_lowercase();
            if tag_name.is_empty() {
                i += 1;
                continue;
            }

            let mut attrs = HashMap::new();
            let mut self_closing = false;

            while cursor < len {
                while cursor < len && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }
                if cursor >= len {
                    break;
                }
                if bytes[cursor] == b'>' {
                    cursor += 1;
                    break;
                }
                if bytes[cursor] == b'/' && cursor + 1 < len && bytes[cursor + 1] == b'>' {
                    self_closing = true;
                    cursor += 2;
                    break;
                }

                // Attribute name
                let attr_start = cursor;
                while cursor < len
                    && !bytes[cursor].is_ascii_whitespace()
                    && bytes[cursor] != b'='
                    && bytes[cursor] != b'>'
                    && bytes[cursor] != b'/'
                {
                    cursor += 1;
                }
                let attr_name = html[attr_start..cursor].to_ascii_lowercase();
                while cursor < len && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }

                let mut attr_val = String::new();
                if cursor < len && bytes[cursor] == b'=' {
                    cursor += 1;
                    while cursor < len && bytes[cursor].is_ascii_whitespace() {
                        cursor += 1;
                    }
                    if cursor < len && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
                        let quote = bytes[cursor];
                        cursor += 1;
                        let val_start = cursor;
                        while cursor < len && bytes[cursor] != quote {
                            cursor += 1;
                        }
                        attr_val = decode_html_entities(&html[val_start..cursor]);
                        if cursor < len {
                            cursor += 1;
                        }
                    } else {
                        let val_start = cursor;
                        while cursor < len
                            && !bytes[cursor].is_ascii_whitespace()
                            && bytes[cursor] != b'>'
                        {
                            cursor += 1;
                        }
                        attr_val = decode_html_entities(&html[val_start..cursor]);
                    }
                }
                if !attr_name.is_empty() {
                    attrs.insert(attr_name, attr_val);
                }
            }

            i = cursor;

            // Skip raw text inside <script> and <style>
            if tag_name == "script" || tag_name == "style" {
                let end_marker = format!("</{}", tag_name);
                let lower_rest = html[i..].to_ascii_lowercase();
                if let Some(pos) = lower_rest.find(&end_marker) {
                    if let Some(gt) = html[i + pos..].find('>') {
                        i = i + pos + gt + 1;
                    } else {
                        i = len;
                    }
                } else {
                    i = len;
                }
                continue;
            }

            if self_closing || VOID_TAGS.contains(&tag_name.as_str()) {
                push_node(
                    &mut stack,
                    &mut roots,
                    HtmlNode::Element {
                        tag: tag_name,
                        attrs,
                        children: Vec::new(),
                    },
                );
            } else {
                // Auto-close implicit peers like <td> inside <td> or <tr> inside <tr>
                if matches!(tag_name.as_str(), "td" | "th" | "tr" | "li") {
                    if let Some((top_tag, _, _)) = stack.last() {
                        if top_tag == &tag_name {
                            if let Some((t, a, c)) = stack.pop() {
                                push_node(
                                    &mut stack,
                                    &mut roots,
                                    HtmlNode::Element {
                                        tag: t,
                                        attrs: a,
                                        children: c,
                                    },
                                );
                            }
                        }
                    }
                }
                stack.push((tag_name, attrs, Vec::new()));
            }
        } else {
            let text_start = i;
            while i < len && bytes[i] != b'<' {
                i += 1;
            }
            let decoded = decode_html_entities(&html[text_start..i]);
            if !decoded.trim().is_empty() {
                push_node(&mut stack, &mut roots, HtmlNode::Text(decoded));
            }
        }
    }

    while let Some((tag, attrs, children)) = stack.pop() {
        push_node(
            &mut stack,
            &mut roots,
            HtmlNode::Element {
                tag,
                attrs,
                children,
            },
        );
    }

    roots
}

fn decode_html_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn collect_text(node: &HtmlNode, out: &mut String) {
    match node {
        HtmlNode::Text(t) => {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(t.trim());
        }
        HtmlNode::Element { children, .. } => {
            for c in children {
                collect_text(c, out);
            }
        }
    }
}

fn node_text(node: &HtmlNode) -> String {
    let mut s = String::new();
    collect_text(node, &mut s);
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn collect_elements_by_tag<'a>(nodes: &'a [HtmlNode], tags: &[&str], out: &mut Vec<&'a HtmlNode>) {
    for node in nodes {
        if let HtmlNode::Element { tag, children, .. } = node {
            if tags.contains(&tag.as_str()) {
                out.push(node);
            }
            collect_elements_by_tag(children, tags, out);
        }
    }
}

fn find_first_aes_key_in_text(text: &str) -> Option<String> {
    for token in text.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
        if let Some(norm) = normalize_aes_key(token) {
            return Some(norm);
        }
    }
    None
}

fn find_pak_filename_in_text(text: &str) -> Option<String> {
    for token in text.split_whitespace() {
        let cleaned = token.trim_matches(|c: char| matches!(c, ',' | ';' | '"' | '\'' | '(' | ')'));
        let lower = cleaned.to_ascii_lowercase();
        if lower.ends_with(".pak") || lower.ends_with(".utoc") || lower.contains("pakchunk") {
            return Some(cleaned.to_string());
        }
    }
    None
}

fn find_guid_in_text(text: &str) -> Option<String> {
    for token in text.split(|c: char| !c.is_ascii_alphanumeric() && c != '-') {
        let stripped = token
            .trim_start_matches("0x")
            .trim_start_matches("0X")
            .replace('-', "");
        if stripped.len() == 32 && stripped.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Some(stripped.to_ascii_uppercase());
        }
    }
    None
}

/// Extracts main and dynamic AES keys from `fnlookup.github.io/aes/` HTML using
/// tolerant DOM queries (table rows, data-* attributes, code/card containers).
pub fn extract_aes_from_html(html: &str) -> ScrapedAesHtml {
    let dom = parse_html_dom(html);

    let mut build: Option<String> = None;
    let mut main_key: Option<String> = None;
    let mut dynamic_keys: Vec<DynamicAesKey> = Vec::new();
    let mut seen_dynamic: HashMap<String, usize> = HashMap::new();

    // 1. Inspect meta / headings / data-build attributes for page build identifier
    let mut all_elements: Vec<&HtmlNode> = Vec::new();
    collect_elements_by_tag(
        &dom,
        &[
            "h1", "h2", "h3", "h4", "p", "span", "div", "section", "article", "header", "main",
            "title", "code", "pre", "li", "dd", "dt",
        ],
        &mut all_elements,
    );

    for el in &all_elements {
        if let HtmlNode::Element { attrs, .. } = el {
            for attr_key in ["data-build", "data-version", "data-fn-build"] {
                if let Some(val) = attrs.get(attr_key) {
                    if let Some(b) = extract_build_version(val) {
                        build = Some(b);
                        break;
                    }
                }
            }
            if let Some(val) = attrs.get("data-main-key").or_else(|| attrs.get("data-aes-main")) {
                if let Some(k) = normalize_aes_key(val) {
                    main_key = Some(k);
                }
            }
            // Data-attribute dynamic entries (resilient to layout redesigns)
            if let Some(val) = attrs.get("data-aes-key").or_else(|| attrs.get("data-key")) {
                if let Some(k) = normalize_aes_key(val) {
                    let is_main = attrs
                        .get("data-kind")
                        .or_else(|| attrs.get("data-role"))
                        .map(|r| r.to_ascii_lowercase().contains("main"))
                        .unwrap_or(false);
                    if is_main && main_key.is_none() {
                        main_key = Some(k);
                    } else if !is_main {
                        let pak_file = attrs
                            .get("data-pak")
                            .or_else(|| attrs.get("data-filename"))
                            .cloned();
                        let guid = attrs
                            .get("data-guid")
                            .map(|g| normalize_pak_guid(g))
                            .unwrap_or_else(|| "00000000000000000000000000000000".to_string());
                        let dedup_key = format!("{}:{}", guid, k);
                        if !seen_dynamic.contains_key(&dedup_key) {
                            seen_dynamic.insert(dedup_key, dynamic_keys.len());
                            dynamic_keys.push(DynamicAesKey {
                                pak_filename: pak_file,
                                pak_guid: guid,
                                key: k,
                            });
                        }
                    }
                }
            }
        }
        if build.is_none() {
            if let HtmlNode::Element { tag, .. } = el {
                if matches!(tag.as_str(), "h1" | "h2" | "h3" | "title" | "header" | "p" | "span") {
                    let text = node_text(el);
                    let lower = text.to_ascii_lowercase();
                    if lower.contains("build")
                        || lower.contains("version")
                        || lower.contains("release-")
                        || lower.contains("fortnite")
                    {
                        if let Some(b) = extract_build_version(&text) {
                            build = Some(b);
                        }
                    }
                }
            }
        }
    }

    // 2. Inspect HTML tables (`tr` -> `td`/`th`) regardless of column order or class names
    let mut rows: Vec<&HtmlNode> = Vec::new();
    collect_elements_by_tag(&dom, &["tr"], &mut rows);
    for row in rows {
        let mut cells: Vec<&HtmlNode> = Vec::new();
        if let HtmlNode::Element { children, .. } = row {
            collect_elements_by_tag(children, &["td", "th"], &mut cells);
        }
        if cells.is_empty() {
            continue;
        }
        let cell_texts: Vec<String> = cells.iter().map(|c| node_text(c)).collect();
        let combined = cell_texts.join(" ");
        let lower = combined.to_ascii_lowercase();

        let key = match find_first_aes_key_in_text(&combined) {
            Some(k) => k,
            None => continue,
        };

        let pak_filename = find_pak_filename_in_text(&combined);
        let guid = find_guid_in_text(&combined);

        let is_main_row = (lower.contains("main") || lower.contains("primary"))
            && pak_filename.is_none();

        if is_main_row {
            if main_key.is_none() {
                main_key = Some(key);
            }
        } else {
            let norm_guid = guid
                .map(|g| normalize_pak_guid(&g))
                .unwrap_or_else(|| "00000000000000000000000000000000".to_string());
            let dedup_key = format!("{}:{}", norm_guid, key);
            if !seen_dynamic.contains_key(&dedup_key) {
                seen_dynamic.insert(dedup_key, dynamic_keys.len());
                dynamic_keys.push(DynamicAesKey {
                    pak_filename,
                    pak_guid: norm_guid,
                    key,
                });
            }
        }
    }

    // 3. Fallback structural scan over card/list/code containers for altered non-table layouts
    let mut containers: Vec<&HtmlNode> = Vec::new();
    collect_elements_by_tag(
        &dom,
        &["section", "article", "li", "div", "p", "code", "pre"],
        &mut containers,
    );
    for container in containers {
        let text = node_text(container);
        // Avoid whole-page wrapper divs by ignoring huge combined blocks
        if text.len() > 600 {
            continue;
        }
        let key = match find_first_aes_key_in_text(&text) {
            Some(k) => k,
            None => continue,
        };
        let lower = text.to_ascii_lowercase();
        let pak_filename = find_pak_filename_in_text(&text);
        let guid = find_guid_in_text(&text);

        if (lower.contains("main key") || lower.contains("main aes") || lower.contains("primary key"))
            && pak_filename.is_none()
        {
            if main_key.is_none() {
                main_key = Some(key);
            }
            continue;
        }

        if pak_filename.is_some() || guid.is_some() {
            let norm_guid = guid
                .map(|g| normalize_pak_guid(&g))
                .unwrap_or_else(|| "00000000000000000000000000000000".to_string());
            let dedup_key = format!("{}:{}", norm_guid, key);
            if !seen_dynamic.contains_key(&dedup_key) {
                seen_dynamic.insert(dedup_key, dynamic_keys.len());
                dynamic_keys.push(DynamicAesKey {
                    pak_filename,
                    pak_guid: norm_guid,
                    key,
                });
            }
        } else if main_key.is_none() && !dynamic_keys.iter().any(|d| d.key == key) {
            // Standalone key block when layout removed all labels
            main_key = Some(key);
        }
    }

    ScrapedAesHtml {
        build,
        main_key,
        dynamic_keys,
    }
}
