use crate::error::{OaError, Result};
use crate::path_safety::normalize_safe_relative_path;
use std::fs;
use std::io::{Cursor, Read};
use std::path::Path;
use zip::ZipArchive;

/// Safely extracts a ZIP archive into `out_dir`, rejecting any entry with traversal
/// (`..`), absolute paths, backslashes, symlinks, or unsafe characters (zip-slip guard).
pub fn extract_zip_safely(zip_bytes: &[u8], out_dir: &Path) -> Result<Vec<String>> {
    let cursor = Cursor::new(zip_bytes);
    let mut archive = ZipArchive::new(cursor).map_err(|e| OaError::Validation {
        message: format!("invalid ZIP archive: {e}"),
    })?;

    // Two-pass extraction: validate EVERY entry before writing a single byte to disk
    let mut validated_indices: Vec<(usize, String)> = Vec::new();
    for i in 0..archive.len() {
        let file = archive.by_index(i).map_err(|e| OaError::Validation {
            message: format!("failed reading ZIP entry #{i}: {e}"),
        })?;
        if file.is_dir() {
            continue;
        }
        // Reject Unix symlinks inside ZIP archives
        if let Some(mode) = file.unix_mode() {
            if (mode & 0o170000) == 0o120000 {
                return Err(OaError::Validation {
                    message: format!("refusing symlink entry in ZIP: '{}'", file.name()),
                });
            }
        }
        let safe_rel =
            normalize_safe_relative_path(file.name()).ok_or_else(|| OaError::Validation {
                message: format!("refusing unsafe path in ZIP (zip-slip): '{}'", file.name()),
            })?;
        validated_indices.push((i, safe_rel));
    }

    fs::create_dir_all(out_dir)?;
    let abs_root = fs::canonicalize(out_dir)?;
    let mut extracted = Vec::with_capacity(validated_indices.len());

    for (idx, safe_rel) in validated_indices {
        let mut entry = archive.by_index(idx).map_err(|e| OaError::Validation {
            message: format!("failed reading ZIP entry #{idx}: {e}"),
        })?;
        let dest = abs_root.join(&safe_rel);
        if !dest.starts_with(&abs_root) {
            return Err(OaError::Validation {
                message: format!("ZIP entry escaped output directory: '{safe_rel}'"),
            });
        }
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf)?;
        fs::write(&dest, &buf)?;
        extracted.push(safe_rel);
    }

    extracted.sort();
    Ok(extracted)
}

#[cfg(test)]
mod tests {
    use super::extract_zip_safely;
    use std::io::{Cursor, Write};
    use zip::ZipWriter;
    use zip::write::SimpleFileOptions;

    fn make_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default();
            for (name, data) in entries {
                writer.start_file(*name, opts).unwrap();
                writer.write_all(data).unwrap();
            }
            writer.finish().unwrap();
        }
        cursor.into_inner()
    }

    #[test]
    fn extracts_valid_zip_cleanly() {
        let bytes = make_zip(&[
            ("index.html", b"<h1>hi</h1>"),
            ("assets/style.css", b"body{}"),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let files = extract_zip_safely(&bytes, dir.path()).unwrap();
        assert_eq!(files, vec!["assets/style.css", "index.html"]);
        assert_eq!(
            std::fs::read_to_string(dir.path().join("index.html")).unwrap(),
            "<h1>hi</h1>"
        );
    }

    #[test]
    fn blocks_zip_slip_without_writing_any_files() {
        let evil = make_zip(&[("good.txt", b"innocent"), ("../../escaped.txt", b"pwned")]);
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("out");
        let err = extract_zip_safely(&evil, &target).unwrap_err();
        assert!(err.to_string().contains("zip-slip"));
        assert!(!dir.path().join("escaped.txt").exists());
        assert!(!target.join("good.txt").exists());
    }
}
