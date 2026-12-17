use crate::error::{OaError, Result};
use crate::models::{ArtifactFormat, CollectedFile};
use crate::path_safety::normalize_safe_relative_path;
use ignore::WalkBuilder;
use std::fs;
use std::path::Path;

const TEXT_EXTENSIONS: &[&str] = &[
    "html", "htm", "css", "js", "mjs", "jsx", "ts", "tsx", "json", "svg", "md", "markdown", "mmd",
    "mermaid", "txt", "csv", "xml", "yaml", "yml",
];

pub fn is_text_extension(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let lower = ext.to_ascii_lowercase();
            TEXT_EXTENSIONS.iter().any(|candidate| *candidate == lower)
        })
        .unwrap_or(false)
}

pub fn infer_format(files: &[CollectedFile]) -> ArtifactFormat {
    let lower_paths: Vec<String> = files.iter().map(|f| f.path.to_ascii_lowercase()).collect();
    if lower_paths
        .iter()
        .any(|p| p.ends_with(".tsx") || p.ends_with(".jsx"))
    {
        return ArtifactFormat::React;
    }
    if lower_paths
        .iter()
        .any(|p| p.ends_with(".html") || p.ends_with(".htm"))
    {
        return ArtifactFormat::Html;
    }
    if lower_paths
        .iter()
        .any(|p| p.ends_with(".mmd") || p.ends_with(".mermaid"))
    {
        return ArtifactFormat::Mermaid;
    }
    if lower_paths.iter().any(|p| p.ends_with(".svg")) {
        return ArtifactFormat::Svg;
    }
    if lower_paths
        .iter()
        .any(|p| p.ends_with(".md") || p.ends_with(".markdown"))
    {
        return ArtifactFormat::Markdown;
    }
    ArtifactFormat::Html
}

pub fn default_entry_filename(format: ArtifactFormat) -> &'static str {
    match format {
        ArtifactFormat::Html => "index.html",
        ArtifactFormat::React => "App.tsx",
        ArtifactFormat::Markdown => "README.md",
        ArtifactFormat::Svg => "diagram.svg",
        ArtifactFormat::Mermaid => "diagram.mmd",
    }
}

pub fn collect_bundle_from_path(
    target: &Path,
    respect_gitignore: bool,
) -> Result<Vec<CollectedFile>> {
    let meta = fs::metadata(target).map_err(|e| OaError::Validation {
        message: format!("cannot read '{}': {e}", target.display()),
    })?;

    if meta.is_file() {
        let name =
            target
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| OaError::Validation {
                    message: format!("invalid file name '{}'", target.display()),
                })?;
        let safe_name = normalize_safe_relative_path(name).ok_or_else(|| OaError::Validation {
            message: format!("unsafe file name '{name}'"),
        })?;
        let bytes = fs::read(target)?;
        let is_text = is_text_extension(&safe_name);
        return Ok(vec![CollectedFile {
            path: safe_name,
            bytes,
            is_text,
            content_type: None,
        }]);
    }

    let mut builder = WalkBuilder::new(target);
    builder
        .hidden(false)
        .git_ignore(respect_gitignore)
        .git_global(false)
        .git_exclude(respect_gitignore)
        .ignore(respect_gitignore)
        .require_git(false)
        .filter_entry(|entry| {
            let name = entry.file_name().to_string_lossy();
            name != ".git" && name != "node_modules" && name != ".DS_Store"
        });

    let mut files = Vec::new();
    for entry_res in builder.build() {
        let entry = entry_res.map_err(|e| OaError::Validation {
            message: format!("failed walking '{}': {e}", target.display()),
        })?;
        if !entry.file_type().is_some_and(|ft| ft.is_file()) {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(target)
            .map_err(|_| OaError::Validation {
                message: format!("file escaped bundle root: {}", entry.path().display()),
            })?;
        let rel_posix = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        let safe = normalize_safe_relative_path(&rel_posix).ok_or_else(|| OaError::Validation {
            message: format!("unsafe relative path in bundle: '{rel_posix}'"),
        })?;
        let bytes = fs::read(entry.path())?;
        let is_text = is_text_extension(&safe);
        files.push(CollectedFile {
            path: safe,
            bytes,
            is_text,
            content_type: None,
        });
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    if files.is_empty() {
        return Err(OaError::Validation {
            message: format!("no files found in '{}'", target.display()),
        });
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn respects_gitignore_when_collecting_directory() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(".gitignore"), "ignored.txt\nsecret/\n").unwrap();
        fs::write(dir.path().join("index.html"), "<h1>ok</h1>").unwrap();
        fs::write(dir.path().join("ignored.txt"), "skip me").unwrap();
        fs::create_dir_all(dir.path().join("secret")).unwrap();
        fs::write(dir.path().join("secret/key.txt"), "nope").unwrap();

        let files = collect_bundle_from_path(dir.path(), true).unwrap();
        let names: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert!(names.contains(&"index.html"));
        assert!(!names.contains(&"ignored.txt"));
        assert!(!names.contains(&"secret/key.txt"));
    }
}
