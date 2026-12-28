// A report only counts as sent when the website says it has it.

#[path = "../src/send.rs"]
mod send;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::thread;

/// Send "PK report" to a stand-in website that gives this answer. Returns what came of it, and what the website got.
fn sent_to(status: &str, body: &str) -> (Result<(), String>, String) {
    let site = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/report", site.local_addr().unwrap());
    let answer = format!("HTTP/1.1 {status}\r\nlocation: /elsewhere\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
    let got = thread::spawn(move || {
        let mut stream = BufReader::new(site.accept().unwrap().0);
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            assert!(stream.read_line(&mut head).unwrap() > 0);
        }
        let mut report = [0; 9];
        stream.read_exact(&mut report).unwrap();
        stream.get_mut().write_all(answer.as_bytes()).unwrap();
        head.to_lowercase() + std::str::from_utf8(&report).unwrap()
    });
    (send::send(&url, b"PK report", "pat%40example.com"), got.join().unwrap())
}

#[test]
fn sent_once_the_website_has_it() {
    let (result, got) = sent_to("200 OK", r#"{"ok":true,"id":7}"#);
    assert_eq!(result, Ok(()));
    assert!(got.starts_with("post /report ") && got.contains("x-billdcam-email: pat%40example.com") && got.ends_with("PK report"), "{got}");
}

#[test]
fn anything_else_is_not_sent() {
    let (result, _) = sent_to("429 Too Many Requests", r#"{"code":"billdcam_report","message":"Try again later."}"#);
    assert_eq!(result, Err("Not sent: Try again later.".into()));
    for (status, body) in [("200 OK", "<html>Are you a robot?</html>"), ("202 Accepted", ""), ("301 Moved", ""), ("404 Not Found", r#"{"code":"rest_no_route","message":"No route"}"#)] {
        let (result, _) = sent_to(status, body);
        assert!(result.as_ref().is_err_and(|e| e.contains("didn’t take it")), "{status}: {result:?}");
    }
}

#[test]
fn no_website_there() {
    let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    assert!(send::send(&format!("http://{free}/"), b"PK", "").unwrap_err().starts_with("Not sent: "));
    assert!(send::REPORTS.starts_with("https://ibilldthis.com/"));
}
