use crate::error::{OaError, Result};
use chrono::{DateTime, Duration, Utc};

/// Parses a relative duration (`30s`, `15m`, `24h`, `7d`, `2w`) or RFC3339/ISO-8601 timestamp
/// into an RFC3339 UTC timestamp string.
pub fn parse_relative_duration_to_iso(input: &str, now: DateTime<Utc>) -> Result<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(OaError::Validation {
            message: "duration cannot be empty".to_string(),
        });
    }

    if let Some((num_part, unit_char)) = split_duration(trimmed) {
        if let Ok(value) = num_part.parse::<i64>() {
            if value > 0 {
                let delta = match unit_char.to_ascii_lowercase() {
                    's' => Some(Duration::seconds(value)),
                    'm' => Some(Duration::minutes(value)),
                    'h' => Some(Duration::hours(value)),
                    'd' => Some(Duration::days(value)),
                    'w' => Some(Duration::weeks(value)),
                    _ => None,
                };
                if let Some(d) = delta {
                    let target = now + d;
                    return Ok(target.to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
                }
            }
        }
    }

    if let Ok(parsed) = DateTime::parse_from_rfc3339(trimmed) {
        return Ok(parsed
            .with_timezone(&Utc)
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true));
    }

    Err(OaError::Validation {
        message: format!(
            "invalid duration or ISO-8601 timestamp '{input}' (expected e.g. 7d, 24h, 30m, or 2027-01-01T00:00:00Z)"
        ),
    })
}

fn split_duration(s: &str) -> Option<(&str, char)> {
    let mut chars = s.chars();
    let unit = chars.next_back()?;
    let num = chars.as_str();
    if num.is_empty() || !num.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((num, unit))
}

#[cfg(test)]
mod tests {
    use super::parse_relative_duration_to_iso;
    use chrono::{TimeZone, Utc};
    use proptest::prelude::*;

    #[test]
    fn parses_relative_and_iso_durations() {
        let now = Utc.with_ymd_and_hms(2026, 6, 1, 12, 0, 0).unwrap();
        assert_eq!(
            parse_relative_duration_to_iso("7d", now).unwrap(),
            "2026-06-08T12:00:00.000Z"
        );
        assert_eq!(
            parse_relative_duration_to_iso("24h", now).unwrap(),
            "2026-06-02T12:00:00.000Z"
        );
        assert_eq!(
            parse_relative_duration_to_iso("2027-01-01T00:00:00Z", now).unwrap(),
            "2027-01-01T00:00:00.000Z"
        );
        assert!(parse_relative_duration_to_iso("0d", now).is_err());
        assert!(parse_relative_duration_to_iso("not-a-date", now).is_err());
    }

    proptest! {
        #[test]
        fn positive_relative_durations_always_produce_future_rfc3339(
            val in 1i64..1000,
            unit in prop_oneof![Just('s'), Just('m'), Just('h'), Just('d'), Just('w')]
        ) {
            let now = Utc.with_ymd_and_hms(2026, 1, 1, 0, 0, 0).unwrap();
            let spec = format!("{val}{unit}");
            let iso = parse_relative_duration_to_iso(&spec, now).unwrap();
            let parsed = chrono::DateTime::parse_from_rfc3339(&iso).unwrap().with_timezone(&Utc);
            prop_assert!(parsed > now);
        }
    }
}
