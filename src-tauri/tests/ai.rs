// AI control: the link between an AI app and the window, on real sockets, and
// what is said over MCP. Includes the module directly, so it runs without the
// app window.

#[path = "../src/ai.rs"]
#[allow(dead_code)]
mod ai;

use ai::{ask_window, serve, Link};
use serde_json::{json, Value};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::{thread, time::{Duration, Instant}};

fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("billdcam-ai-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    dir
}

fn echo(tool: &str, args: &Value) -> Value {
    json!({ "content": [{ "type": "text", "text": format!("{tool} {args}") }] })
}

fn text(v: &Value) -> &str {
    v["content"][0]["text"].as_str().unwrap()
}

/// Send these messages and return every answer.
fn talk(messages: &[Value]) -> Vec<Value> {
    let input: String = messages.iter().map(|m| format!("{m}\n")).collect();
    raw(&input)
}

fn raw(input: &str) -> Vec<Value> {
    let mut out = Vec::new();
    serve(Cursor::new(input.as_bytes().to_vec()), &mut out, echo).unwrap();
    String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

fn modern(id: i32, method: &str, mut params: Value) -> Value {
    params["_meta"] = json!({ "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} });
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

#[test]
fn passes_calls_only_while_on() {
    let dir = temp_dir("on");
    assert!(text(&ask_window(&dir, "draw", &json!({}))).contains("isn't taking instructions"));
    let link = Link::start(&dir, echo).unwrap();
    assert_eq!(text(&ask_window(&dir, "draw", &json!({ "a": "½\n\"" }))), "draw {\"a\":\"½\\n\\\"\"}");
    assert!(Link::start(&dir, echo).err().unwrap().contains("another BilldCAM window"));
    let old = fs::read_to_string(dir.join("session.json")).unwrap();
    drop(link);
    assert!(!dir.join("session.json").exists());
    // A leftover from a crash is not believed.
    fs::write(dir.join("session.json"), &old).unwrap();
    assert_eq!(ask_window(&dir, "draw", &json!({}))["isError"], true);
    // And it can be turned on again, with a new secret.
    let _link = Link::start(&dir, echo).unwrap();
    assert_ne!(fs::read_to_string(dir.join("session.json")).unwrap(), old);
    assert_eq!(text(&ask_window(&dir, "look", &json!(null))), "look null");
}

#[test]
fn strangers_get_nothing() {
    let dir = temp_dir("strangers");
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = calls.clone();
    let _link = Link::start(&dir, move |t, a| {
        seen.fetch_add(1, Ordering::SeqCst);
        echo(t, a)
    })
    .unwrap();
    let session: Value = serde_json::from_str(&fs::read_to_string(dir.join("session.json")).unwrap()).unwrap();
    let port = session["port"].as_u64().unwrap() as u16;
    let token = session["token"].as_str().unwrap();
    assert_eq!(token.len(), 64);
    let tries = [
        // What a web page could send.
        "POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n{\"token\":\"\",\"tool\":\"draw\"}\n".to_string(),
        "{\"tool\":\"draw\",\"arguments\":{}}\n".to_string(),
        format!("{{\"token\":\"{}\",\"tool\":\"draw\",\"arguments\":{{}}}}\n", &token[..63]),
        format!("{{\"token\":\"{}0\",\"tool\":\"draw\",\"arguments\":{{}}}}\n", &token[..63].replace('a', "b")),
        "\n".to_string(),
    ];
    for t in tries {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        s.write_all(t.as_bytes()).unwrap();
        let mut got = Vec::new();
        // Windows may report the hang-up as an error; either way nothing comes back.
        let _ = s.read_to_end(&mut got);
        assert!(got.is_empty(), "answered {t}");
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(dir.join("session.json")).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[test]
fn slow_senders_are_hung_up_on() {
    let dir = temp_dir("slow");
    let _link = Link::start(&dir, echo).unwrap();
    let session: Value = serde_json::from_str(&fs::read_to_string(dir.join("session.json")).unwrap()).unwrap();
    let port = session["port"].as_u64().unwrap() as u16;
    let start = Instant::now();
    // As many as are looked at at once, each sending a byte now and then.
    let mut slow: Vec<TcpStream> = (0..8).map(|_| TcpStream::connect(("127.0.0.1", port)).unwrap()).collect();
    while start.elapsed() < Duration::from_secs(6) {
        for s in &mut slow {
            let _ = s.write_all(b" ");
        }
        thread::sleep(Duration::from_millis(500));
    }
    assert_eq!(ask_window(&dir, "draw", &json!({}))["isError"], Value::Null, "still kept out after {:?}", start.elapsed());
}

#[test]
fn handshake_versions() {
    let init = |v: &str| json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": v, "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } } });
    for (asked, got) in [("2025-06-18", "2025-06-18"), ("2024-11-05", "2024-11-05"), ("1999-01-01", "2025-11-25")] {
        let out = talk(&[init(asked), json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), json!({ "jsonrpc": "2.0", "id": "p", "method": "ping" })]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["result"]["protocolVersion"], got);
        assert_eq!(out[1], json!({ "jsonrpc": "2.0", "id": "p", "result": {} }));
    }
    let out = talk(&[json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }), json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "look" } })]);
    assert!(out[0]["result"]["tools"].as_array().unwrap().iter().any(|t| t["name"] == "draw"));
    assert!(out[0]["result"].get("ttlMs").is_none());
    assert_eq!(text(&out[1]["result"]), "look {}");
}

#[test]
fn versions_without_a_handshake() {
    let out = talk(&[modern(1, "server/discover", json!({})), modern(2, "tools/list", json!({})), modern(3, "tools/call", json!({ "name": "undo", "arguments": {} })), modern(4, "ping", json!({}))]);
    let by = |id: i32| out.iter().find(|m| m["id"] == id).unwrap();
    assert_eq!(by(1)["result"]["supportedVersions"], json!(["2026-07-28"]));
    assert_eq!(by(2)["result"]["cacheScope"], "public");
    for id in 1..=3 {
        assert_eq!(by(id)["result"]["resultType"], "complete");
        assert_eq!(by(id)["result"]["_meta"]["io.modelcontextprotocol/serverInfo"]["name"], "billdcam");
    }
    assert_eq!(by(4)["error"]["code"], -32601);
    let mut other = modern(5, "tools/list", json!({}));
    other["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"] = json!("2030-01-01");
    let bare = json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/list", "params": { "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } });
    let out = talk(&[other, bare]);
    assert_eq!(out[0]["error"]["code"], -32022);
    assert_eq!(out[0]["error"]["data"]["supported"], json!(["2026-07-28"]));
    assert_eq!(out[1]["error"]["code"], -32602);
}

#[test]
fn bad_messages_get_an_error_and_the_next_one_still_works() {
    let out = raw("nonsense\n\n{\"id\":1}\n[]\n{\"jsonrpc\":\"2.0\",\"id\":null,\"method\":\"ping\"}\n{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"tools/call\",\"params\":{\"name\":\"save_gcode\"}}\n{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"ping\"}\n");
    let codes: Vec<_> = out.iter().map(|m| m["error"]["code"].as_i64()).collect();
    assert_eq!(codes, [Some(-32700), Some(-32600), Some(-32600), Some(-32600), Some(-32602), None]);
    let long = format!("\"{}\"\n{{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"ping\"}}\n", "x".repeat(5 << 20));
    assert_eq!(raw(&long).len(), 1);
}
