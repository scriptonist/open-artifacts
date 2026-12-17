use oa_core::OaError;
use owo_colors::{OwoColorize, Stream, Style};
use serde::Serialize;

pub fn print_json<T: Serialize>(value: &T) {
    match serde_json::to_string_pretty(value) {
        Ok(s) => println!("{s}"),
        Err(e) => eprintln!("failed to serialize JSON output: {e}"),
    }
}

pub fn print_error(err: &OaError, as_json: bool) {
    if as_json {
        let payload = serde_json::json!({
            "error": err.to_string(),
            "exitCode": err.exit_code() as u8,
            "diagnostics": err.diagnostics(),
        });
        eprintln!(
            "{}",
            serde_json::to_string_pretty(&payload).unwrap_or_else(|_| err.to_string())
        );
        return;
    }

    let err_style = Style::new().red().bold();
    eprintln!(
        "{} {}",
        "error:".if_supports_color(Stream::Stderr, |t| t.style(err_style)),
        err
    );
    for diag in err.diagnostics() {
        eprintln!(
            "  {} {}",
            "•".if_supports_color(Stream::Stderr, |t| t.yellow()),
            diag
        );
    }
}
