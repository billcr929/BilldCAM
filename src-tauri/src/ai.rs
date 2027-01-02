// Lets an AI app on this computer draw in the open window, over MCP
// (modelcontextprotocol.io). Two halves, both this same program:
//
//   AI app  <-stdin/stdout, MCP->  BilldCAM.exe --mcp  <-this computer only->  BilldCAM's window
//
// `Link` is the window's half. It exists only while the user has AI control
// turned on. It listens on the loopback address, which nothing outside this
// computer can reach, and answers only to a secret made fresh each time and
// written in the user's own data folder.
//
// `run` is the other half: it speaks MCP and passes each tool call on. It can
// be started before the window, and says so when there is nobody to ask.
//
// What the tools are and do is in the app: src/ai/tools.json and tools.ts.

use serde_json::{json, Value};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// In BilldCAM's own data folder.
pub const FOLDER: &str = "ai";
const APP_FOLDER: &str = "com.billdcam.app";
const SESSION: &str = "session.json";
const LOCK: &str = "session.lock";

/// The longest message taken, bytes.
const MAX_MESSAGE: u64 = 4 << 20;
/// Connections looked at at once; more are dropped.
const MAX_OPEN: usize = 8;
/// For the whole first message, so a slow sender can't keep others out.
const HELLO_WAIT: Duration = Duration::from_secs(5);
/// Longer than the window ever takes to answer.
const ANSWER_WAIT: Duration = Duration::from_secs(150);

const OFF: &str = "BilldCAM isn't taking instructions. Ask the user to open BilldCAM and turn on File > AI control.";

/// A tool's answer that says why nothing was done.
pub fn refusal(why: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": why }], "isError": true })
}

/// Reads from a connection until a set moment, however slowly the other end sends.
struct Until<'a> {
    stream: &'a TcpStream,
    end: Instant,
}

impl Read for Until<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let left = self.end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.stream.set_read_timeout(Some(left))?;
        let mut stream = self.stream;
        stream.read(buf)
    }
}

/// One line, or an error if it is too long, cut off or empty.
fn read_line(from: impl Read) -> io::Result<String> {
    let mut line = String::new();
    BufReader::new(from.take(MAX_MESSAGE)).read_line(&mut line)?;
    if line.ends_with('\n') {
        Ok(line)
    } else {
        Err(io::ErrorKind::InvalidData.into())
    }
}

// ---- The window's half ----

pub struct Link {
    session: PathBuf,
    address: SocketAddr,
    stopped: Arc<AtomicBool>,
    /// Held for as long as this window takes instructions. The system lets go of it however the program ends.
    _lock: File,
}

fn private_file(path: &Path) -> io::Result<File> {
    let mut o = OpenOptions::new();
    o.write(true).create(true).truncate(true);
    // On Windows the user's data folder is already closed to other users.
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
    o.open(path)
}

fn new_token() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(e.to_string()))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Compares without giving away how much of it was right.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

impl Link {
    /// Start listening. `answer` is given each tool call: the tool's name and its arguments.
    pub fn start(dir: &Path, answer: impl Fn(&str, &Value) -> Value + Send + Sync + 'static) -> Result<Self, String> {
        let io = |e: io::Error| format!("AI control could not start: {e}");
        fs::create_dir_all(dir).map_err(io)?;
        let lock = private_file(&dir.join(LOCK)).map_err(io)?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err("AI control is on in another BilldCAM window".into()),
            Err(TryLockError::Error(e)) => return Err(io(e)),
        }
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(io)?;
        let address = listener.local_addr().map_err(io)?;
        let token = new_token().map_err(io)?;
        let session = dir.join(SESSION);
        // A leftover file could have been left open to others; start with a new one.
        let _ = fs::remove_file(&session);
        private_file(&session)
            .and_then(|mut f| f.write_all(json!({ "port": address.port(), "token": token }).to_string().as_bytes()))
            .map_err(io)?;

        let stopped = Arc::new(AtomicBool::new(false));
        let stop = stopped.clone();
        let answer = Arc::new(answer);
        let token: Arc<str> = token.into();
        let open = Arc::new(AtomicUsize::new(0));
        thread::spawn(move || {
            for stream in listener.incoming() {
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                let Ok(stream) = stream else { continue };
                if open.fetch_add(1, Ordering::SeqCst) >= MAX_OPEN {
                    open.fetch_sub(1, Ordering::SeqCst);
                    continue;
                }
                let (answer, token, open, stop) = (answer.clone(), token.clone(), open.clone(), stop.clone());
                thread::spawn(move || {
                    // Anyone without the secret just gets hung up on.
                    let _ = serve_one(&stream, &token, |tool, args| if stop.load(Ordering::SeqCst) { refusal(OFF) } else { answer(tool, args) });
                    let _ = stream.shutdown(Shutdown::Both);
                    open.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
        Ok(Self { session, address, stopped, _lock: lock })
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = fs::remove_file(&self.session);
        // Wake the listener so it sees that it should stop.
        let _ = TcpStream::connect_timeout(&self.address, Duration::from_secs(1));
    }
}

fn serve_one(stream: &TcpStream, token: &str, answer: impl Fn(&str, &Value) -> Value) -> io::Result<()> {
    let call: Value = serde_json::from_str(&read_line(Until { stream, end: Instant::now() + HELLO_WAIT })?)?;
    if !call["token"].as_str().is_some_and(|t| same(t, token)) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let got = answer(call["tool"].as_str().unwrap_or_default(), &call["arguments"]);
    let mut out = stream;
    out.write_all(format!("{got}\n").as_bytes())
}

// ---- The AI app's half ----

/// Pass one tool call to the window that has AI control on.
pub fn ask_window(dir: &Path, tool: &str, args: &Value) -> Value {
    // With nobody holding the lock, the session file is a leftover, and its port may be someone else's by now.
    let on = File::open(dir.join(LOCK)).is_ok_and(|f| matches!(f.try_lock(), Err(TryLockError::WouldBlock)));
    let session = fs::read_to_string(dir.join(SESSION)).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let Some((session, port)) = session.filter(|_| on).and_then(|s| s["port"].as_u64().and_then(|p| u16::try_from(p).ok()).map(|p| (s, p))) else {
        return refusal(OFF);
    };
    let ask = || -> io::Result<Value> {
        let mut stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), HELLO_WAIT)?;
        stream.set_read_timeout(Some(ANSWER_WAIT))?;
        let call = json!({ "token": session["token"], "tool": tool, "arguments": args });
        stream.write_all(format!("{call}\n").as_bytes())?;
        // Pictures are bigger than anything sent the other way.
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line)?;
        Ok(serde_json::from_str(&line)?)
    };
    ask().unwrap_or_else(|_| refusal("BilldCAM stopped answering. Ask the user whether it is still open with AI control on."))
}

/// Requests carry their own version from this one on.
const MODERN: &str = "2026-07-28";
/// Versions that start with an `initialize` handshake, newest first.
const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY: &str = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY: &str = "io.modelcontextprotocol/clientCapabilities";

fn error(id: &Value, code: i32, message: &str, data: Option<Value>) -> Value {
    let mut e = json!({ "code": code, "message": message });
    if let Some(d) = data {
        e["data"] = d;
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": e })
}

/// What to do with a message.
enum Reply {
    Nothing,
    Now(Value),
    /// A tool call, which can take a while.
    Call { id: Value, tool: String, args: Value, modern: bool },
}

struct Mcp {
    instructions: Value,
    tools: Value,
}

impl Mcp {
    fn new() -> Self {
        let mut list: Value = serde_json::from_str(include_str!("../../src/ai/tools.json")).expect("tools.json is part of the program");
        Self { instructions: list["instructions"].take(), tools: list["tools"].take() }
    }

    fn info() -> Value {
        json!({ "name": "billdcam", "title": "BilldCAM", "version": env!("CARGO_PKG_VERSION") })
    }

    fn result(id: &Value, mut result: Value, modern: bool) -> Value {
        if modern {
            result["resultType"] = json!("complete");
            result["_meta"] = json!({ "io.modelcontextprotocol/serverInfo": Self::info() });
        }
        json!({ "jsonrpc": "2.0", "id": id, "result": result })
    }

    fn handle(&self, m: &Value) -> Reply {
        let id = &m["id"];
        let Some(method) = m["method"].as_str().filter(|_| m["jsonrpc"] == "2.0") else {
            // An answer to something never asked, or not a message at all.
            return if m.get("result").or(m.get("error")).is_some() { Reply::Nothing } else { Reply::Now(error(&Value::Null, -32600, "Not a JSON-RPC 2.0 request", None)) };
        };
        if m.get("id").is_none() {
            return Reply::Nothing;
        }
        if !(id.is_string() || id.is_number()) {
            return Reply::Now(error(&Value::Null, -32600, "id must be a string or a number", None));
        }
        let params = &m["params"];
        let meta = &params["_meta"];
        let modern = meta.get(VERSION_KEY).is_some();
        if modern {
            if meta[VERSION_KEY] != MODERN {
                return Reply::Now(error(id, -32022, "Unsupported protocol version", Some(json!({ "supported": [MODERN], "requested": meta[VERSION_KEY] }))));
            }
            if !meta[CAPABILITIES_KEY].is_object() {
                return Reply::Now(error(id, -32602, &format!("_meta needs {CAPABILITIES_KEY}"), None));
            }
        }
        // The tools only change with the program.
        let keep = |mut r: Value| {
            if modern {
                r["ttlMs"] = json!(3_600_000);
                r["cacheScope"] = json!("public");
            }
            r
        };
        let result = match method {
            "initialize" if !modern => {
                let asked = params["protocolVersion"].as_str().unwrap_or_default();
                let version = LEGACY.iter().find(|v| **v == asked).unwrap_or(&LEGACY[0]);
                json!({ "protocolVersion": version, "capabilities": { "tools": {} }, "serverInfo": Self::info(), "instructions": self.instructions })
            }
            "ping" if !modern => json!({}),
            "server/discover" if modern => keep(json!({ "supportedVersions": [MODERN], "capabilities": { "tools": {} }, "instructions": self.instructions })),
            "server/discover" => return Reply::Now(error(id, -32602, &format!("_meta needs {VERSION_KEY}"), None)),
            "tools/list" => keep(json!({ "tools": self.tools })),
            "tools/call" => {
                let tool = params["name"].as_str().unwrap_or_default();
                if !self.tools.as_array().is_some_and(|l| l.iter().any(|t| t["name"] == tool)) {
                    return Reply::Now(error(id, -32602, &format!("Unknown tool: {tool}"), None));
                }
                let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                return Reply::Call { id: id.clone(), tool: tool.into(), args, modern };
            }
            _ => return Reply::Now(error(id, -32601, "Method not found", None)),
        };
        Reply::Now(Self::result(id, result, modern))
    }
}

/// Speak MCP until the input ends. Tool calls run one at a time, in order; anything else is answered meanwhile.
pub fn serve(mut input: impl BufRead, output: impl Write + Send, call: impl Fn(&str, &Value) -> Value + Sync) -> io::Result<()> {
    let mcp = Mcp::new();
    let output = Mutex::new(output);
    let send = |v: &Value| -> io::Result<()> {
        let mut out = output.lock().map_err(|_| io::ErrorKind::Other)?;
        out.write_all(format!("{v}\n").as_bytes())?;
        out.flush()
    };
    // Calls the AI app no longer wants; they are skipped if they haven't started, and never answered.
    let cancelled = Mutex::new(Vec::<Value>::new());
    let is_cancelled = |id: &Value| cancelled.lock().is_ok_and(|c| c.contains(id));
    let (queue, calls) = mpsc::channel::<(Value, String, Value, bool)>();
    thread::scope(|scope| {
        // Let go of when the input ends, which lets the calls already asked for finish and the worker stop.
        let queue = queue;
        let (send, call, is_cancelled) = (&send, &call, &is_cancelled);
        scope.spawn(move || {
            for (id, tool, args, modern) in calls {
                if is_cancelled(&id) {
                    continue;
                }
                let answer = call(&tool, &args);
                if !is_cancelled(&id) && send(&Mcp::result(&id, answer, modern)).is_err() {
                    return;
                }
            }
        });
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            if (&mut input).take(MAX_MESSAGE).read_until(b'\n', &mut bytes)? == 0 {
                return Ok(());
            }
            if bytes.len() as u64 == MAX_MESSAGE && bytes.last() != Some(&b'\n') {
                // Leave the rest of it unread rather than take it for new messages.
                send(&error(&Value::Null, -32600, "Message is too long", None))?;
                return Ok(());
            }
            if bytes.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let Ok(message) = serde_json::from_slice::<Value>(&bytes) else {
                send(&error(&Value::Null, -32700, "Not JSON", None))?;
                continue;
            };
            // Version 2025-03-26 may send several at once. Each gets its own answer.
            let messages = match message {
                Value::Array(list) if !list.is_empty() => list,
                one => vec![one],
            };
            for m in messages {
                if m["method"] == "notifications/cancelled" {
                    if let Ok(mut c) = cancelled.lock() {
                        c.push(m["params"]["requestId"].clone());
                    }
                    continue;
                }
                match mcp.handle(&m) {
                    Reply::Nothing => {}
                    Reply::Now(v) => send(&v)?,
                    Reply::Call { id, tool, args, modern } => {
                        let _ = queue.send((id, tool, args, modern));
                    }
                }
            }
        }
    })
}

/// `BilldCAM.exe --mcp`
pub fn run() {
    let Some(data) = dirs::data_local_dir() else { return };
    let dir = data.join(APP_FOLDER).join(FOLDER);
    let _ = serve(io::stdin().lock(), io::stdout(), |tool, args| ask_window(&dir, tool, args));
}
