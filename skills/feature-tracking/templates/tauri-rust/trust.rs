// feature-tracking template: tauri-rust/trust.rs v1
//! Which webview pages may call the tracking commands: the counterpart of `trustOrigins` in
//! `electron/main.ts`. A page is trusted only when its URL's origin equals one of the given
//! origins exactly, never by prefix.

/// An origin as `scheme://host[:port]`: scheme and host lowercased, a default port (80 for
/// `http`/`ws`, 443 for `https`/`wss`) dropped. Returns `(origin, rest)`, where `rest` is the
/// path, query and hash after the host. None when `url` has no host (`file:`, `data:`,
/// `about:blank`), has user info, or has a malformed scheme or port.
fn split_origin(url: &str) -> Option<(String, &str)> {
    let (scheme, after) = url.split_once("://")?;
    let mut chars = scheme.chars();
    if !chars.next()?.is_ascii_alphabetic() || !chars.all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
        return None;
    }
    let scheme = scheme.to_ascii_lowercase();
    let end = after.find(['/', '?', '#']).unwrap_or(after.len());
    let (authority, rest) = after.split_at(end);
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let (host, port) = if authority.starts_with('[') {
        let close = authority.find(']')?;
        let (host, tail) = authority.split_at(close + 1);
        match tail {
            "" => (host, None),
            _ => (host, Some(tail.strip_prefix(':')?)),
        }
    } else {
        match authority.rsplit_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (authority, None),
        }
    };
    if host.is_empty() {
        return None;
    }
    let port = match port {
        None | Some("") => None,
        Some(p) => {
            if !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let n: u32 = p.parse().ok()?;
            if n > 65_535 {
                return None;
            }
            let default = matches!((scheme.as_str(), n), ("http" | "ws", 80) | ("https" | "wss", 443));
            if default { None } else { Some(n) }
        }
    };
    let host = host.to_ascii_lowercase();
    let origin = match port {
        Some(n) => format!("{scheme}://{host}:{n}"),
        None => format!("{scheme}://{host}"),
    };
    Some((origin, rest))
}

/// The origins whose pages may call the tracking commands.
#[derive(Clone, Debug)]
pub struct TrustedOrigins {
    origins: Vec<String>,
}

impl TrustedOrigins {
    /// For example `TrustedOrigins::new(&["tauri://localhost", "http://tauri.localhost"])`. Each
    /// must be an origin only, with a host: one with a path other than `/`, a query, a hash, user
    /// info or a bad port is refused, rather than silently widened to its whole origin. At least
    /// one is required.
    pub fn new<S: AsRef<str>>(origins: &[S]) -> Result<TrustedOrigins, String> {
        if origins.is_empty() {
            return Err("feature-tracking: give at least one trusted origin".into());
        }
        let mut allowed = Vec::new();
        for origin in origins {
            let given = origin.as_ref();
            match split_origin(given) {
                Some((parsed, rest)) if rest.is_empty() || rest == "/" => allowed.push(parsed),
                _ => {
                    return Err(format!(
                        "feature-tracking: not an origin with a host and nothing more (no path, query, hash or user info): {given:?}"
                    ))
                }
            }
        }
        Ok(TrustedOrigins { origins: allowed })
    }

    /// Whether the page at `url` has exactly one of the trusted origins.
    pub fn is_trusted(&self, url: &str) -> bool {
        match split_origin(url) {
            Some((origin, _)) => self.origins.contains(&origin),
            None => false,
        }
    }
}
