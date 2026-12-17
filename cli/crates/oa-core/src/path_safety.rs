/// Normalizes and validates a relative path inside an artifact bundle or ZIP archive.
/// Matches `normalizeSafeRelativePath` in `packages/domain/src/ids.ts` 1-for-1:
/// rejects traversal (`..`), absolute paths, backslashes, null bytes, Windows drive
/// prefixes, ASCII control characters, URL-encoded separators, and empty segments.
pub fn normalize_safe_relative_path(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 512 {
        return None;
    }
    if raw.contains('\0') || raw.contains('\\') || raw.contains("..") {
        return None;
    }
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }
    let lowered = raw.to_ascii_lowercase();
    if lowered.contains("%2e") || lowered.contains("%2f") || lowered.contains("%5c") {
        return None;
    }
    let mut cleaned = raw;
    while let Some(rest) = cleaned.strip_prefix("./") {
        cleaned = rest;
    }
    if cleaned.is_empty() || cleaned.ends_with('/') || cleaned.starts_with('/') {
        return None;
    }
    let bytes = cleaned.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return None;
    }

    let segments: Vec<&str> = cleaned.split('/').collect();
    for seg in &segments {
        if seg.is_empty() || *seg == "." || *seg == ".." {
            return None;
        }
    }

    Some(segments.join("/"))
}

#[cfg(test)]
mod tests {
    use super::normalize_safe_relative_path;
    use proptest::prelude::*;

    #[test]
    fn normalizes_clean_paths() {
        assert_eq!(
            normalize_safe_relative_path("index.html").as_deref(),
            Some("index.html")
        );
        assert_eq!(
            normalize_safe_relative_path("./assets/app.js").as_deref(),
            Some("assets/app.js")
        );
        assert_eq!(
            normalize_safe_relative_path("a/b/c.css").as_deref(),
            Some("a/b/c.css")
        );
    }

    #[test]
    fn rejects_adversarial_paths() {
        let bad = [
            "",
            "/",
            "/etc/passwd",
            "../secret.txt",
            "a/../../secret.txt",
            ".. ",
            "a\\b.js",
            "C:foo.html",
            "./A:",
            "./C:foo.html",
            "././C:/windows",
            "foo%2e%2e/bar",
            "foo%2fbar",
            "index.html\0.png",
            "dir/",
            "a//b.html",
            ".",
        ];
        for p in bad {
            assert!(
                normalize_safe_relative_path(p).is_none(),
                "expected rejection for {p:?}"
            );
        }
    }

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(2000))]
        #[test]
        fn fuzz_safe_relative_path(raw in ".*") {
            if let Some(norm) = normalize_safe_relative_path(&raw) {
                prop_assert!(!norm.is_empty());
                prop_assert!(!norm.starts_with('/'));
                prop_assert!(!norm.ends_with('/'));
                prop_assert!(!norm.contains(".."));
                prop_assert!(!norm.contains('\\'));
                prop_assert!(!norm.contains('\0'));
                // Idempotent
                prop_assert_eq!(normalize_safe_relative_path(&norm), Some(norm));
            }
        }
    }
}
