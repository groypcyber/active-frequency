//! Source polling and show-verdict classification.
//!
//! Endpoints used by the poller:
//!
//! * `https://t.me/s/nickjfuentes`
//! * `https://fxtwitter.com/`
//! * `https://nitter.perennialte.ch`
//! * `https://syndication.twitter.com/srv/timeline-profile/screen-name/`
//! * `https://r.jina.ai/https://x.com/`
//! * `https://rumble.com/api/Media/oembed.json?url=`
//! * `https://rumble.com/c/nickjfuentes/livestreams`
//! * `https://active-frequency.pages.dev/pip-state`
//!
//! Each source can fail independently; the verdict falls back through whatever
//! signals are available on that pass. Parsing is intentionally tolerant of
//! markup changes.

use crate::model::{BroadcastStatus, ParsedPost};
use chrono::Utc;
use regex::Regex;
use std::time::Duration;

pub const TELEGRAM_FEED: &str = "https://t.me/s/nickjfuentes";
/// Endpoint set. The poller currently uses Telegram and Rumble; the X/Twitter
/// fallbacks are kept here for reference.
#[allow(dead_code)]
pub const TELEGRAM_CHANNEL: &str = "https://t.me/nickjfuentes";
pub const RUMBLE_CHANNEL: &str = "https://rumble.com/c/nickjfuentes";
pub const RUMBLE_LIVESTREAMS: &str = "https://rumble.com/c/nickjfuentes/livestreams";
pub const RUMBLE_OEMBED: &str =
    "https://rumble.com/api/Media/oembed.json?url=https://rumble.com/c/nickjfuentes";
#[allow(dead_code)]
pub const X_PROFILE: &str = "https://x.com/nickjfuentes";
#[allow(dead_code)]
pub const X_ALT_PROFILE: &str = "https://x.com/wapawapa";
#[allow(dead_code)]
pub const FX_TWITTER: &str = "https://fxtwitter.com/NickJFuentes";
#[allow(dead_code)]
pub const NITTER_RSS: &str = "https://nitter.perennialte.ch/NickJFuentes/rss";
#[allow(dead_code)]
pub const SYNDICATION: &str =
    "https://syndication.twitter.com/srv/timeline-profile/screen-name/NickJFuentes";

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        )
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .unwrap_or_default()
}

/// One polling pass. Never panics; failures are folded into `*_ok` flags.
pub async fn poll(client: &reqwest::Client) -> BroadcastStatus {
    let (telegram, rumble_html, oembed) = tokio::join!(
        fetch_text(client, TELEGRAM_FEED),
        fetch_text(client, RUMBLE_LIVESTREAMS),
        fetch_json(client, RUMBLE_OEMBED),
    );

    let mut status = BroadcastStatus {
        checked_at_utc: Utc::now().to_rfc3339(),
        ..Default::default()
    };

    if let Some(html) = telegram {
        status.latest_posts = parse_telegram(&html);
        status.telegram_ok = true;
        status.signal_source = Some("telegram".into());
    }

    if let Some(html) = rumble_html {
        status.rumble_ok = true;
        if let Some(id) = extract_rumble_embed_id(&html) {
            status.embed_url = Some(format!("https://rumble.com/embed/{id}/"));
            status.stream_url = Some(format!("https://rumble.com/v{id}"));
        }
        status.is_live_stream = html.to_ascii_lowercase().contains("watching now")
            || html.to_ascii_lowercase().contains("\"islivestream\":true");
    }

    if let Some(json) = oembed {
        if let Some(title) = json.get("title").and_then(|v| v.as_str()) {
            status.stream_title = Some(title.to_string());
        }
        if let Some(thumb) = json.get("thumbnail_url").and_then(|v| v.as_str()) {
            status.thumb_url = Some(thumb.to_string());
        }
        if let Some(author) = json.get("author_name").and_then(|v| v.as_str()) {
            if status.stream_title.is_none() {
                status.stream_title = Some(author.to_string());
            }
        }
    }

    if status.stream_url.is_none() {
        status.stream_url = Some(RUMBLE_CHANNEL.into());
    }
    if status.embed_url.is_none() {
        status.embed_url = None;
    }

    classify(&mut status);
    status
}

async fn fetch_text(client: &reqwest::Client, url: &str) -> Option<String> {
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.text().await.ok()
}

async fn fetch_json(client: &reqwest::Client, url: &str) -> Option<serde_json::Value> {
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<serde_json::Value>().await.ok()
}

/// Parse the public Telegram web preview (`t.me/s/<channel>`).
pub fn parse_telegram(html: &str) -> Vec<ParsedPost> {
    let block =
        Regex::new(r#"(?s)<div class="tgme_widget_message_text[^"]*"[^>]*>(.*?)</div>\s*</div>"#)
            .ok();
    let datetime = Regex::new(r#"datetime="([^"]+)""#).ok();
    let post = Regex::new(r#"data-post="([^/]+/[0-9]+)""#).ok();

    let mut out = Vec::new();
    let Some(block) = block else { return out };

    for cap in block.captures_iter(html).take(8) {
        let raw_text = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let text = strip_html(raw_text);
        if text.is_empty() {
            continue;
        }
        let start = cap.get(0).unwrap().start().saturating_sub(600);
        let end = (cap.get(0).unwrap().end() + 600).min(html.len());
        let window = safe_slice(html, start, end);
        let ts = datetime
            .as_ref()
            .and_then(|re| re.captures(window))
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string());
        let slug = post
            .as_ref()
            .and_then(|re| re.captures(window))
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string());

        out.push(ParsedPost {
            source: "telegram".into(),
            author: "@nickjfuentes".into(),
            text,
            url: slug.map(|s| format!("https://t.me/{s}")),
            timestamp_utc: ts.clone(),
            parsed_time_utc: ts,
            parsed_time_label: Some("Telegram".into()),
            is_today_broadcast: false,
            signal: Some("telegram".into()),
        });
    }
    out
}

pub fn extract_rumble_embed_id(html: &str) -> Option<String> {
    let re = Regex::new(r#"https://rumble\.com/embed/([a-zA-Z0-9_-]+)/?"#).ok()?;
    re.captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

fn strip_html(input: &str) -> String {
    let tag = Regex::new(r"<[^>]+>").unwrap();
    let text = tag.replace_all(input, " ");
    let entities = [
        ("&amp;", "&"),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&quot;", "\""),
        ("&#39;", "'"),
        ("&nbsp;", " "),
    ];
    let mut out = text.to_string();
    for (from, to) in entities {
        out = out.replace(from, to);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Slice on UTF-8 boundaries so the ±600-byte context window cannot panic.
fn safe_slice(s: &str, start: usize, end: usize) -> &str {
    let mut a = start.min(s.len());
    let mut b = end.min(s.len());
    while a > 0 && !s.is_char_boundary(a) {
        a -= 1;
    }
    while b < s.len() && !s.is_char_boundary(b) {
        b += 1;
    }
    &s[a..b.max(a)]
}

/// Classify the signals into one of the six UI verdicts.
pub fn classify(status: &mut BroadcastStatus) {
    let corpus = status
        .latest_posts
        .iter()
        .map(|p| p.text.to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join("\n");

    let (verdict, label, state) = if status.is_live_stream {
        ("live", "LIVE NOW", "live")
    } else if corpus.contains("no show")
        || corpus.contains("not tonight")
        || corpus.contains("off tonight")
    {
        ("no", "NO SHOW TONIGHT", "no_show")
    } else if corpus.contains("members only") || corpus.contains("americafirst") {
        ("members_only", "SUBSCRIBERS ONLY", "members_only")
    } else if corpus.contains("going live")
        || corpus.contains("starting soon")
        || corpus.contains("pre-show")
        || corpus.contains("preshow")
        || corpus.contains("in 15 minutes")
        || corpus.contains("in 10 minutes")
    {
        ("pre_live", "STARTING SOON", "pre_live")
    } else if corpus.contains("tonight")
        || corpus.contains("live at")
        || corpus.contains("stream at")
    {
        ("yes", "SHOW TONIGHT", "scheduled")
    } else {
        ("unconfirmed", "TONIGHT: UNCONFIRMED", "unconfirmed")
    };

    status.show_verdict = verdict.into();
    status.show_tonight_label = label.into();
    status.state = Some(state.into());

    if verdict == "live" {
        status.verdict_reason = "Rumble reports an active livestream.".into();
        status.subline = "Stream is live — open the player.".into();
        status.watching_now = status.watching_now.or(Some(0));
    } else if verdict == "unconfirmed" {
        status.verdict_reason = "No definitive signal from Telegram or Rumble yet.".into();
        status.subline = "Watching X, Telegram and Rumble…".into();
    }

    // Newest first.
    status
        .latest_posts
        .sort_by(|a, b| b.timestamp_utc.cmp(&a.timestamp_utc));
}
