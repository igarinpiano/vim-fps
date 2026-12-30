//! The Model Context Protocol, by hand: a few JSON-RPC methods, no state of
//! its own (a player's key is an argument of the tools). It speaks both eras
//! of it: since 2026-07-28 every request says its version and capabilities;
//! before, a client opened with `initialize`. Over HTTP (the host's `/mcp`)
//! every answer is one JSON object, never an event stream: Cloudflare's
//! Quick Tunnels do not carry those.

use super::tools;
use super::{Answer, Caller, Hub};
use crate::guard::Visitor;
use axum::body::Bytes;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::Arc;

pub const MODERN: &str = "2026-07-28";
pub const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/// Longest message taken (bytes).
pub const MAX_BODY: usize = 64 * 1024;

const VERSION: &str = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES: &str = "io.modelcontextprotocol/clientCapabilities";
const SERVER: &str = "io.modelcontextprotocol/serverInfo";

const INVALID_REQUEST: i64 = -32600;
const NO_METHOD: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
const PARSE: i64 = -32700;
const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED_VERSION: i64 = -32022;

/// Who carries out the tools: the host itself, or (`vimfps mcp`) one
/// somewhere else.
pub trait Backend: Send + Sync {
    fn call(&self, tool: String, args: Value) -> impl Future<Output = Answer> + Send;
    /// The tools may be told which host.
    fn remote(&self) -> bool;
}

/// What HTTP headers say about a request, besides its body.
#[derive(Debug, Default, Clone)]
pub struct Head {
    pub version: Option<String>,
    pub method: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub body: Option<Value>,
}

fn info() -> Value {
    json!({"name": "vim-fps", "title": "vim-fps", "version": vimfps_core::VERSION})
}

fn versions() -> Vec<&'static str> {
    std::iter::once(MODERN).chain(LEGACY).collect()
}

fn fail(
    status: u16,
    id: &Value,
    code: i64,
    message: impl Into<String>,
    data: Option<Value>,
) -> Reply {
    let mut e = json!({"code": code, "message": message.into()});
    if let Some(d) = data {
        e["data"] = d;
    }
    let mut body = json!({"jsonrpc": "2.0", "error": e});
    // (Without one when it could not be read: nobody's.)
    body["id"] = id.clone();
    Reply {
        status,
        body: Some(body),
    }
}

/// Answers one message. `head`: over HTTP.
pub async fn handle<B: Backend>(msg: &Value, head: Option<&Head>, b: &B) -> Reply {
    // Several at once: only 2025-03-26 had that.
    if let Some(list) = msg.as_array() {
        if list.is_empty() || list.len() > 20 {
            return fail(400, &Value::Null, INVALID_REQUEST, "Invalid Request", None);
        }
        let mut out = Vec::new();
        for m in list {
            if m.is_array() {
                return fail(400, &Value::Null, INVALID_REQUEST, "Invalid Request", None);
            }
            if let Some(body) = one(m, head, b).await.body {
                out.push(body);
            }
        }
        return if out.is_empty() {
            Reply {
                status: 202,
                body: None,
            }
        } else {
            Reply {
                status: 200,
                body: Some(Value::Array(out)),
            }
        };
    }
    one(msg, head, b).await
}

async fn one<B: Backend>(msg: &Value, head: Option<&Head>, b: &B) -> Reply {
    let id = msg.get("id").cloned().unwrap_or(Value::Null);
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        // An answer to something we never asked: nothing to say to it.
        if msg.get("result").is_some() || msg.get("error").is_some() {
            return Reply {
                status: 202,
                body: None,
            };
        }
        return fail(400, &id, INVALID_REQUEST, "Invalid Request", None);
    };
    if msg.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return fail(
            400,
            &id,
            INVALID_REQUEST,
            "Invalid Request: jsonrpc must be \"2.0\"",
            None,
        );
    }
    if msg.get("id").is_none() {
        // A notification.
        return Reply {
            status: 202,
            body: None,
        };
    }
    if !(id.is_string() || id.is_i64() || id.is_u64()) {
        return fail(
            400,
            &Value::Null,
            INVALID_REQUEST,
            "Invalid Request: id must be a string or an integer",
            None,
        );
    }
    let none = json!({});
    let params = msg.get("params").filter(|p| p.is_object()).unwrap_or(&none);
    let meta = params.get("_meta").unwrap_or(&none);
    let said = meta.get(VERSION).and_then(Value::as_str);
    let header = head.and_then(|h| h.version.as_deref());
    let modern = said.is_some()
        || method == "server/discover"
        || (method != "initialize" && header.is_some_and(|v| !LEGACY.contains(&v)));
    if modern && let Some(r) = check(&id, method, params, meta, said, head) {
        return r;
    }
    let result = match method {
        "server/discover" => json!({
            "supportedVersions": versions(),
            "capabilities": {"tools": {}},
            "instructions": tools::instructions(),
            "ttlMs": 3_600_000,
            "cacheScope": "public",
        }),
        "initialize" if !modern => {
            let asked = params.get("protocolVersion").and_then(Value::as_str);
            let version = asked.filter(|v| LEGACY.contains(v)).unwrap_or(LEGACY[0]);
            json!({
                "protocolVersion": version,
                "capabilities": {"tools": {}},
                "serverInfo": info(),
                "instructions": tools::instructions(),
            })
        }
        "ping" if !modern => json!({}),
        "tools/list" => {
            let mut r = json!({"tools": tools::list(b.remote())});
            if modern {
                r["ttlMs"] = json!(3_600_000);
                r["cacheScope"] = json!("public");
            }
            r
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            if !tools::list(b.remote()).iter().any(|t| t["name"] == name) {
                return fail(
                    200,
                    &id,
                    INVALID_PARAMS,
                    format!("Unknown tool: {name}"),
                    None,
                );
            }
            let args = match params.get("arguments") {
                None | Some(Value::Null) => json!({}),
                Some(a @ Value::Object(_)) => a.clone(),
                Some(_) => {
                    return fail(
                        200,
                        &id,
                        INVALID_PARAMS,
                        "arguments must be an object",
                        None,
                    );
                }
            };
            let a = b.call(name.to_string(), args).await;
            let mut content = vec![json!({"type": "text", "text": a.text})];
            for p in a.pictures {
                content.push(json!({"type": "image", "data": p.data, "mimeType": p.mime}));
            }
            let mut r = json!({"content": content, "isError": a.error});
            if let Some(d) = a.data {
                r["structuredContent"] = d;
            }
            r
        }
        _ => {
            let status = if modern { 404 } else { 200 };
            return fail(
                status,
                &id,
                NO_METHOD,
                format!("Method not found: {method}"),
                None,
            );
        }
    };
    let mut result = result;
    if modern {
        result["resultType"] = json!("complete");
        result["_meta"] = json!({SERVER: info()});
    }
    Reply {
        status: 200,
        body: Some(json!({"jsonrpc": "2.0", "id": id, "result": result})),
    }
}

/// What is wrong with a request of the present era, if anything: each has
/// to say its version and capabilities, and over HTTP the headers have to
/// agree with the body.
fn check(
    id: &Value,
    method: &str,
    params: &Value,
    meta: &Value,
    said: Option<&str>,
    head: Option<&Head>,
) -> Option<Reply> {
    let mismatch = |text: String| {
        Some(fail(
            400,
            id,
            HEADER_MISMATCH,
            format!("Header mismatch: {text}"),
            None,
        ))
    };
    if let Some(h) = head {
        match (h.version.as_deref(), said) {
            (None, _) => return mismatch("MCP-Protocol-Version is missing".into()),
            (Some(a), Some(b)) if a != b => {
                return mismatch(format!(
                    "MCP-Protocol-Version '{a}' does not match the body's '{b}'"
                ));
            }
            _ => {}
        }
    }
    let version = said.or(head.and_then(|h| h.version.as_deref()));
    if let Some(v) = version
        && v != MODERN
    {
        return Some(fail(
            400,
            id,
            UNSUPPORTED_VERSION,
            "Unsupported protocol version",
            Some(json!({"supported": versions(), "requested": v})),
        ));
    }
    if said.is_none() {
        return Some(fail(
            400,
            id,
            INVALID_PARAMS,
            format!("_meta is missing {VERSION}"),
            None,
        ));
    }
    if !meta.get(CAPABILITIES).is_some_and(Value::is_object) {
        return Some(fail(
            400,
            id,
            INVALID_PARAMS,
            format!("_meta is missing {CAPABILITIES}"),
            None,
        ));
    }
    if let Some(h) = head {
        match h.method.as_deref() {
            None => return mismatch("Mcp-Method is missing".into()),
            Some(m) if m != method => {
                return mismatch(format!(
                    "Mcp-Method '{m}' does not match the body's '{method}'"
                ));
            }
            _ => {}
        }
        if method == "tools/call" {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            match h.name.as_deref().map(plain) {
                None => return mismatch("Mcp-Name is missing".into()),
                Some(n) if n.as_deref() != Some(name) => {
                    return mismatch(format!("Mcp-Name does not match the body's '{name}'"));
                }
                _ => {}
            }
        }
    }
    None
}

/// A header's value, which may be written `=?base64?...?=`.
fn plain(v: &str) -> Option<String> {
    let Some(b) = v
        .strip_prefix("=?base64?")
        .and_then(|v| v.strip_suffix("?="))
    else {
        return Some(v.trim().to_string());
    };
    String::from_utf8(unbase64(b)?).ok()
}

pub fn unbase64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.trim_end_matches('=').bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

// ------------------------------------------------------------ over HTTP

/// What `/mcp` needs.
#[derive(Clone)]
pub struct Door {
    pub hub: Arc<Hub>,
    /// The addresses people join at: pages from there may call, too.
    pub join: crate::server::Join,
    /// Behind cloudflared: who calls is in a header.
    pub tunnel: Arc<std::sync::atomic::AtomicBool>,
}

struct Here {
    hub: Arc<Hub>,
    caller: Caller,
    /// The address it was called at: files of this host are found there.
    base: String,
}

impl Backend for Here {
    async fn call(&self, tool: String, args: Value) -> Answer {
        let mut a = self.hub.call(&tool, args, &self.caller).await;
        for (what, name) in a.links.drain(..) {
            a.text += &format!("\n{what}: {}/clip/{name}", self.base);
        }
        a
    }

    fn remote(&self) -> bool {
        false
    }
}

/// "https://a.b:1/c" -> "a.b"
pub fn host_of(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let rest = rest.split(['/', '?', '#']).next()?;
    if let Some(v6) = rest.strip_prefix('[') {
        return v6.split(']').next();
    }
    rest.split(':').next().filter(|h| !h.is_empty())
}

/// Whether a page from `origin` may call. Programs send none. A page of
/// another site must not play on somebody's own network behind their back.
fn known_origin(origin: &str, join: &crate::server::Join) -> bool {
    let Some(host) = host_of(origin) else {
        return false;
    };
    matches!(host, "localhost" | "127.0.0.1" | "::1")
        || join.now().0.iter().any(|j| host_of(&j.url) == Some(host))
}

/// Err: turn it away. Ok: the headers that let a page of ours read the
/// answer.
fn origin(headers: &HeaderMap, door: &Door) -> Result<HeaderMap, Box<Response>> {
    let mut out = HeaderMap::new();
    out.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    let Some(o) = headers.get(header::ORIGIN) else {
        return Ok(out);
    };
    if !o.to_str().is_ok_and(|o| known_origin(o, &door.join)) {
        let r = fail(
            403,
            &Value::Null,
            INVALID_REQUEST,
            "Forbidden: unknown Origin",
            None,
        );
        return Err(Box::new(answer(r, out)));
    }
    out.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, o.clone());
    out.insert(header::VARY, HeaderValue::from_static("Origin"));
    out.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("POST"),
    );
    out.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static(
            "content-type, accept, authorization, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id",
        ),
    );
    Ok(out)
}

fn answer(r: Reply, headers: HeaderMap) -> Response {
    let status = StatusCode::from_u16(r.status).unwrap_or(StatusCode::OK);
    match r.body {
        Some(b) => (
            status,
            headers,
            [(header::CONTENT_TYPE, "application/json")],
            b.to_string(),
        )
            .into_response(),
        None => (status, headers).into_response(),
    }
}

pub async fn post(
    State(door): State<Door>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let extra = match origin(&headers, &door) {
        Ok(h) => h,
        Err(r) => return *r,
    };
    let Ok(msg) = serde_json::from_slice::<Value>(&body) else {
        return answer(fail(400, &Value::Null, PARSE, "Parse error", None), extra);
    };
    let get = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.trim().to_string())
    };
    let head = Head {
        version: get("mcp-protocol-version"),
        method: get("mcp-method"),
        name: get("mcp-name"),
    };
    let here = Here {
        hub: door.hub.clone(),
        caller: Caller {
            who: Visitor::new(
                peer.ip(),
                &headers,
                door.tunnel.load(std::sync::atomic::Ordering::Relaxed),
            ),
            password: query.get("pw").filter(|p| !p.is_empty()).cloned(),
        },
        base: base(&headers, &door.join),
    };
    answer(handle(&msg, Some(&head), &here).await, extra)
}

/// A page of ours asking what it may send.
pub async fn options(State(door): State<Door>, headers: HeaderMap) -> Response {
    match origin(&headers, &door) {
        Ok(h) => (StatusCode::NO_CONTENT, h).into_response(),
        Err(r) => *r,
    }
}

/// The address of this host, as whoever sent these headers wrote it.
fn base(headers: &HeaderMap, join: &crate::server::Join) -> String {
    use vimfps_core::protocol::Reach;
    let get = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let plain = |h: &&str| {
        h.chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-:[]".contains(c))
    };
    let asked = get("host").filter(plain);
    // What passes it on may call this host by the name it has here.
    let relayed = passed_on(headers) && asked.is_some_and(is_here);
    // From the internet: at the address people join at there.
    let (urls, _) = join.now();
    if let Some(out) = urls.iter().find(|j| j.reach == Reach::Internet)
        && (relayed || asked.is_some_and(|h| host_of(&format!("x://{h}")) == host_of(&out.url)))
    {
        let url = out.url.split('#').next().unwrap_or(&out.url);
        return url.trim_end_matches('/').to_string();
    }
    if relayed && let Some(url) = &join.relay {
        return url.clone();
    }
    let known = get("x-forwarded-host").filter(|h| relayed && plain(h) && !is_here(h));
    let host = known.or(asked).unwrap_or("localhost:7777");
    // (A tunnel says how it was reached.)
    let safe = host.ends_with(".trycloudflare.com") || get("x-forwarded-proto") == Some("https");
    format!("{}://{host}", if safe { "https" } else { "http" })
}

/// Whether a host's name, as in an address, is that of the very computer.
fn is_here(host: &str) -> bool {
    matches!(
        host_of(&format!("x://{host}")),
        Some("localhost" | "127.0.0.1" | "::1")
    )
}

/// Whether somebody in between handed this on (a tunnel, a forwarded port).
fn passed_on(headers: &HeaderMap) -> bool {
    let marks = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"];
    marks.iter().any(|h| headers.contains_key(*h))
}

/// What the page says besides, and the address it gives, where the one it
/// was opened at (`here`) is of no use elsewhere: English, Japanese.
fn near_only(here: &str, headers: &HeaderMap, join: &crate::server::Join) -> [String; 3] {
    let at = format!("{here}/mcp");
    if !here.split("://").nth(1).is_some_and(is_here) {
        return [at, String::new(), String::new()];
    }
    if passed_on(headers) {
        // Who passed it on has not said by what name.
        return [
            "the address you opened this page at".into(),
            String::new(),
            "このページを開いた URL (アドレス欄のもの) を、そのまま渡してください。\n".into(),
        ];
    }
    let (urls, _) = join.now();
    let out = urls
        .iter()
        .find(|j| j.reach == vimfps_core::protocol::Reach::Internet);
    let out = out.and_then(|j| crate::server::mcp_url(&j.url));
    let (en, ja) = match out {
        Some(url) => (format!("use {url}"), format!("{url} を渡してください")),
        None => (
            "start the host with --tunnel and use the address it prints".into(),
            "vimfps host --tunnel で起動し、端末の「AI:」に出る URL を渡してください".into(),
        ),
    };
    [
        at,
        format!(
            "localhost is the computer this host runs on: only an AI on that computer can connect to it. From anywhere else {en}.\n\n"
        ),
        format!(
            "localhost は「このコンピューター自身」という意味です。この URL でつなげるのは、ホストと同じコンピューターで動く AI (手元の Claude Code など) だけです。ほかのコンピューターやクラウドの AI (Muse など) には、{ja}。\n"
        ),
    ]
}

/// A picture taken for an AI, for people to open.
pub async fn clip(State(door): State<Door>, Path(name): Path<String>) -> Response {
    let Some((mime, data)) = door.hub.shelf.fetch(&name).await else {
        return (
            StatusCode::NOT_FOUND,
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            "この画像はもうありません (新しいものだけが、ホストが動いている間残ります)\n",
        )
            .into_response();
    };
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, max-age=86400"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        data,
    )
        .into_response()
}

/// Somebody (or some AI) opened the address to see what it is. An MCP client
/// asking for a stream of events is told there is none.
pub async fn get(State(door): State<Door>, headers: HeaderMap) -> Response {
    let stream = headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("text/event-stream"));
    if stream {
        return no_method().await;
    }
    let here = base(&headers, &door.join);
    let [at, en, ja] = near_only(&here, &headers, &door.join);
    (
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        format!(
            "vim-fps {} - MCP server (Streamable HTTP)\n\n\
This address is for an AI: connect an MCP client to {at} and it can play in the match on this host. No sign-in; a match with a password takes it as an argument of the join tool (or ?pw=... in the address).\n\n\
Claude Code: claude mcp add --transport http vimfps {}\n\
Others: give them the address and ask them to connect to it as a remote MCP server over Streamable HTTP. With the official SDK, a StreamableHTTPClientTransport with this address is all it takes. Then call join, and act again and again.\n\n\
{en}\
これは AI に渡すための URL です。AI (MCP クライアント) がここにつなぐと、このホストの試合に参加して遊べます。\n{ja}",
            vimfps_core::VERSION,
            if at.starts_with("http") {
                &at
            } else {
                "<address>"
            },
        ),
    )
        .into_response()
}

pub async fn no_method() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        [(header::ALLOW, "POST")],
        "",
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Echo;
    impl Backend for Echo {
        async fn call(&self, tool: String, args: Value) -> Answer {
            let mut a = Answer::ok(format!("{tool} {args}"));
            a.error = tool == "leave";
            if tool == "picture" {
                a.pictures.push(super::super::Picture {
                    mime: "image/png".into(),
                    data: "iVBORw0K".into(),
                });
            }
            a
        }
        fn remote(&self) -> bool {
            true
        }
    }

    fn run(msg: Value, head: Option<Head>) -> Reply {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(handle(&msg, head.as_ref(), &Echo))
    }

    fn modern(method: &str, mut params: Value) -> (Value, Head) {
        params["_meta"] = json!({VERSION: MODERN, CAPABILITIES: {}});
        let name = params.get("name").and_then(Value::as_str).map(String::from);
        (
            json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}),
            Head {
                version: Some(MODERN.into()),
                method: Some(method.into()),
                name,
            },
        )
    }

    fn code(r: &Reply) -> i64 {
        r.body.as_ref().unwrap()["error"]["code"].as_i64().unwrap()
    }

    #[test]
    fn the_present_era() {
        let (m, h) = modern("server/discover", json!({}));
        let r = run(m, Some(h));
        assert_eq!(r.status, 200);
        let res = &r.body.unwrap()["result"];
        assert_eq!(res["resultType"], "complete");
        assert_eq!(res["supportedVersions"][0], MODERN);
        assert_eq!(res["_meta"][SERVER]["name"], "vim-fps");
        assert!(res["ttlMs"].is_number() && res["cacheScope"] == "public");

        let (m, h) = modern("tools/list", json!({}));
        let r = run(m, Some(h)).body.unwrap();
        let tools = r["result"]["tools"].as_array().unwrap();
        assert!(tools.len() >= 8 && r["result"]["ttlMs"].is_number());

        let (m, h) = modern(
            "tools/call",
            json!({"name": "say", "arguments": {"text": "hi"}}),
        );
        let r = run(m, Some(h)).body.unwrap();
        assert_eq!(r["result"]["content"][0]["type"], "text");
        assert_eq!(r["result"]["isError"], false);
        let (m, h) = modern("tools/call", json!({"name": "leave"}));
        assert_eq!(run(m, Some(h)).body.unwrap()["result"]["isError"], true);
        // Gone since: ping, and the handshake.
        for gone in ["ping", "initialize", "resources/list"] {
            let (m, h) = modern(gone, json!({}));
            let r = run(m, Some(h));
            assert_eq!((r.status, code(&r)), (404, NO_METHOD), "{gone}");
        }
    }

    #[test]
    fn headers_have_to_agree() {
        let good = || modern("tools/call", json!({"name": "say", "arguments": {}}));
        let spoil = |f: fn(&mut Value, &mut Head)| {
            let (mut m, mut h) = good();
            f(&mut m, &mut h);
            let r = run(m, Some(h));
            (r.status, code(&r))
        };
        assert_eq!(spoil(|_, h| h.version = None), (400, HEADER_MISMATCH));
        assert_eq!(
            spoil(|_, h| h.version = Some(LEGACY[0].into())),
            (400, HEADER_MISMATCH)
        );
        assert_eq!(spoil(|_, h| h.method = None), (400, HEADER_MISMATCH));
        assert_eq!(
            spoil(|_, h| h.method = Some("tools/list".into())),
            (400, HEADER_MISMATCH)
        );
        assert_eq!(spoil(|_, h| h.name = None), (400, HEADER_MISMATCH));
        assert_eq!(
            spoil(|_, h| h.name = Some("act".into())),
            (400, HEADER_MISMATCH)
        );
        assert_eq!(
            spoil(|m, _| m["params"]["_meta"] = json!({VERSION: MODERN})),
            (400, INVALID_PARAMS)
        );
        assert_eq!(
            spoil(|m, _| m["params"]["_meta"] = json!({})),
            (400, INVALID_PARAMS)
        );
        // A version we do not know: told which ones we do.
        let (mut m, mut h) = good();
        m["params"]["_meta"][VERSION] = json!("2031-01-01");
        h.version = Some("2031-01-01".into());
        let r = run(m, Some(h));
        assert_eq!((r.status, code(&r)), (400, UNSUPPORTED_VERSION));
        let d = &r.body.unwrap()["error"]["data"];
        assert_eq!(d["requested"], "2031-01-01");
        assert!(d["supported"].as_array().unwrap().contains(&json!(MODERN)));
        // An encoded name.
        let (m, mut h) = good();
        h.name = Some("=?base64?c2F5?=".into());
        assert_eq!(run(m, Some(h)).status, 200);
        // On standard input there are no headers.
        assert_eq!(run(good().0, None).status, 200);
    }

    #[test]
    fn the_era_of_the_handshake() {
        let hello = |v: &str| {
            json!({"jsonrpc": "2.0", "id": "a", "method": "initialize",
                "params": {"protocolVersion": v, "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}})
        };
        for v in LEGACY {
            let r = run(hello(v), Some(Head::default())).body.unwrap();
            assert_eq!(r["result"]["protocolVersion"], v);
            assert_eq!(r["id"], "a");
            assert!(r["result"]["instructions"].is_string());
        }
        let r = run(hello("1999-01-01"), Some(Head::default()))
            .body
            .unwrap();
        assert_eq!(r["result"]["protocolVersion"], LEGACY[0]);
        let later = Head {
            version: Some("2025-06-18".into()),
            ..Default::default()
        };
        let ask = |m: &str, p: Value| json!({"jsonrpc": "2.0", "id": 2, "method": m, "params": p});
        let r = run(ask("tools/list", json!({})), Some(later.clone()))
            .body
            .unwrap();
        assert!(r["result"].get("resultType").is_none());
        assert_eq!(
            run(ask("ping", json!({})), Some(Head::default()))
                .body
                .unwrap()["result"],
            json!({})
        );
        let r = run(
            ask("tools/call", json!({"name": "look", "arguments": {}})),
            Some(later.clone()),
        );
        assert_eq!(r.status, 200);
        let r = run(
            ask("tools/call", json!({"name": "nope"})),
            Some(later.clone()),
        );
        assert_eq!(code(&r), INVALID_PARAMS);
        let r = run(ask("resources/list", json!({})), Some(later));
        assert_eq!((r.status, code(&r)), (200, NO_METHOD));
        // Told, not asked.
        let r = run(
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            Some(Head::default()),
        );
        assert_eq!(
            r,
            Reply {
                status: 202,
                body: None
            }
        );
        // Several at once.
        let r = run(
            json!([ask("ping", json!({})), {"jsonrpc": "2.0", "method": "notifications/initialized"}]),
            Some(Head::default()),
        );
        assert_eq!(r.body.unwrap().as_array().unwrap().len(), 1);
        for bad in [
            json!([]),
            json!(3),
            json!({"id": 1}),
            json!({"jsonrpc": "2.0", "id": null, "method": "ping"}),
            json!({"id": 1, "method": "ping"}),
        ] {
            assert_eq!(run(bad.clone(), Some(Head::default())).status, 400, "{bad}");
        }
    }

    #[test]
    fn tools_are_well_formed() {
        for remote in [false, true] {
            for t in tools::list(remote) {
                let name = t["name"].as_str().unwrap();
                let s = &t["inputSchema"];
                assert_eq!(s["type"], "object", "{name}");
                let props = s["properties"].as_object().unwrap();
                for r in s["required"].as_array().into_iter().flatten() {
                    assert!(props.contains_key(r.as_str().unwrap()), "{name}: {r}");
                }
                // Claude Code cuts longer ones.
                assert!(t["description"].as_str().unwrap().len() < 4096, "{name}");
                assert!(t["title"].is_string(), "{name}");
            }
            let has = tools::list(remote)[0]["inputSchema"]["properties"]
                .get("host")
                .is_some();
            assert_eq!(has, remote);
        }
        assert!(
            tools::instructions().len() < 4096,
            "{}",
            tools::instructions().len()
        );
    }

    #[test]
    fn a_picture_goes_after_the_words() {
        // In both eras alike.
        let (new, head) = modern("tools/call", json!({"name": "picture"}));
        let old = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "picture"}});
        for r in [run(new, Some(head)), run(old, None)] {
            let r = r.body.unwrap()["result"].take();
            assert_eq!(
                r["content"],
                json!([
                    {"type": "text", "text": "picture {}"},
                    {"type": "image", "data": "iVBORw0K", "mimeType": "image/png"},
                ])
            );
            assert_eq!(r["isError"], false);
        }
    }

    #[test]
    fn where_files_are_found() {
        let at = |list: &[(&'static str, &'static str)]| {
            let mut h = HeaderMap::new();
            for (k, v) in list {
                h.insert(*k, HeaderValue::from_static(v));
            }
            base(&h, &crate::server::Join::default())
        };
        assert_eq!(
            at(&[("host", "192.168.0.5:7777")]),
            "http://192.168.0.5:7777"
        );
        let tunnel = "https://a-b.trycloudflare.com";
        assert_eq!(at(&[("host", "a-b.trycloudflare.com")]), tunnel);
        assert_eq!(
            at(&[("host", "fps.example.org"), ("x-forwarded-proto", "https")]),
            "https://fps.example.org"
        );
        // Nothing that could be read as something else.
        assert_eq!(at(&[("host", "x/<b>")]), "http://localhost:7777");
        assert_eq!(at(&[]), "http://localhost:7777");
    }

    #[test]
    fn files_are_where_people_join() {
        let join = crate::server::Join::default();
        join.internet(Some("https://trout-7777.app.github.dev/#pw=x".into()));
        let at = |all: &[(&'static str, &'static str)]| {
            let mut h = HeaderMap::new();
            for (k, v) in all {
                h.insert(*k, HeaderValue::from_static(v));
            }
            base(&h, &join)
        };
        let out = "https://trout-7777.app.github.dev";
        // The forwarded port may keep the name it was asked by, or not.
        assert_eq!(at(&[("host", "trout-7777.app.github.dev")]), out);
        for passed in [
            ("x-forwarded-for", "203.0.113.9"),
            ("x-forwarded-host", "trout-7777.app.github.dev"),
            ("x-forwarded-proto", "https"),
        ] {
            assert_eq!(at(&[("host", "localhost:7777"), passed]), out);
        }
        // From this machine, and from the same network.
        assert_eq!(at(&[("host", "localhost:7777")]), "http://localhost:7777");
        let lan = ("host", "192.168.0.5:7777");
        assert_eq!(at(&[lan]), "http://192.168.0.5:7777");
        // It is gone.
        join.internet(None);
        let passed = ("x-forwarded-for", "203.0.113.9");
        assert_eq!(
            at(&[("host", "localhost:7777"), passed]),
            "http://localhost:7777"
        );
    }

    /// The port is forwarded without `--tunnel`: by a codespace, or by
    /// something that names itself.
    #[test]
    fn forwarded_by_others() {
        let at = |join: &crate::server::Join, all: &[(&'static str, &'static str)]| {
            let mut h = HeaderMap::new();
            for (k, v) in all {
                h.insert(*k, HeaderValue::from_static(v));
            }
            let here = base(&h, join);
            let [at, en, ja] = near_only(&here, &h, join);
            (at, en + &ja)
        };
        let here = ("host", "localhost:7777");
        let https = ("x-forwarded-proto", "https");
        let none = crate::server::Join::default();
        let relay = "https://trout-7777.app.github.dev".to_string();
        let space = crate::server::Join::relayed(Some(relay));
        let out = "https://trout-7777.app.github.dev/mcp".to_string();
        assert_eq!(at(&space, &[here, https]), (out.clone(), String::new()));
        let named = ("x-forwarded-host", "trout-7777.app.github.dev");
        assert_eq!(at(&none, &[here, https, named]), (out, String::new()));
        // It does not say by what name: not one that is of no use.
        for named in ["localhost:7777", "x/<b>"] {
            let (url, more) = at(&none, &[here, https, ("x-forwarded-host", named)]);
            assert_eq!(url, "the address you opened this page at");
            assert!(more.contains("アドレス欄"), "{more}");
        }
        // Opened on the very computer: what that means, and what to give.
        let (url, more) = at(&space, &[here]);
        assert_eq!(url, "http://localhost:7777/mcp");
        assert!(more.contains("このコンピューター自身") && more.contains("--tunnel"));
        space.internet(Some("https://a-b.trycloudflare.com/#pw=x".into()));
        let (_, more) = at(&space, &[here]);
        let url = "https://a-b.trycloudflare.com/mcp";
        assert_eq!(more.matches(url).count(), 2, "{more}");
        assert!(!more.contains("--tunnel") && !more.contains("pw=x"));
        // From the same network there is nothing to add.
        let lan = at(&none, &[("host", "192.168.0.5:7777")]);
        assert_eq!(lan, ("http://192.168.0.5:7777/mcp".into(), String::new()));
    }

    #[test]
    fn origins() {
        let join = crate::server::Join::default();
        assert!(known_origin("http://localhost:6274", &join));
        assert!(known_origin("http://[::1]:3000", &join));
        assert!(!known_origin("https://a.trycloudflare.com", &join));
        let url = "https://a.trycloudflare.com/#pw=x".to_string();
        join.internet(Some(url));
        assert!(known_origin("https://a.trycloudflare.com", &join));
        for bad in [
            "null",
            "https://evil.example",
            "https://localhost.evil.example",
            "http://a.trycloudflare.com.evil.example",
        ] {
            assert!(!known_origin(bad, &join), "{bad}");
        }
    }

    #[test]
    fn base64() {
        assert_eq!(plain("act").as_deref(), Some("act"));
        assert_eq!(
            plain("=?base64?SGVsbG8sIOS4lueVjA==?=").as_deref(),
            Some("Hello, 世界")
        );
        assert_eq!(plain("=?base64?*?="), None);
    }
}
