use std::time::{SystemTime, UNIX_EPOCH};

/// Return the current UTC timestamp formatted as RFC 3339 (`YYYY-MM-DDTHH:MM:SS.nnnnnnnnnZ`).
pub fn utc_now_rfc3339() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_unix_rfc3339(dur.as_secs(), dur.subsec_nanos())
}

/// Format Unix epoch seconds + subsecond nanoseconds as an RFC 3339 UTC string.
pub fn format_unix_rfc3339(total_secs: u64, nanos: u32) -> String {
    let secs_of_day = total_secs % 86_400;
    let days = (total_secs / 86_400) as i64;

    // Civil calendar conversion from Unix epoch days (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if month <= 2 { 1 } else { 0 };

    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;
    let clamped_nanos = nanos % 1_000_000_000;

    if clamped_nanos == 0 {
        format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
    } else {
        format!(
            "{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{clamped_nanos:09}Z"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_unix_epoch() {
        assert_eq!(format_unix_rfc3339(0, 0), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn formats_leap_day_and_subseconds() {
        assert_eq!(
            format_unix_rfc3339(1_709_210_096, 789),
            "2024-02-29T12:34:56.000000789Z"
        );
    }

    #[test]
    fn formats_year_end() {
        assert_eq!(
            format_unix_rfc3339(1_735_689_599, 0),
            "2024-12-31T23:59:59Z"
        );
    }

    #[test]
    fn utc_now_is_valid_rfc3339() {
        let ts = utc_now_rfc3339();
        assert!(ts.ends_with('Z'), "timestamp must end with Z: {ts}");
        assert!(ts.contains('T'), "timestamp must contain T separator: {ts}");
        assert!(ts.len() >= 20, "timestamp too short: {ts}");
    }
}
