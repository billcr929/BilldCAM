// A bug report opens GitHub's new issue page and nothing else.

#[path = "../src/issue.rs"]
mod issue;

use issue::{is_new_issue, SUPPORT};

#[test]
fn only_the_new_issue_page_opens() {
    assert!(is_new_issue("https://github.com/billcr929/BilldCAM/issues/new?title=a%20b&body=c"));
    for url in ["https://example.com/", "https://github.com/billcr929/BilldCAM/issues/new", "https://github.com/billcr929/BilldCAM/issues/new?a\" & calc", "file:///C:/Windows/System32/calc.exe"] {
        assert!(!is_new_issue(url), "{url}");
    }
}

#[test]
fn the_support_link_is_a_web_page_or_nothing() {
    assert!(SUPPORT.is_empty() || (SUPPORT.starts_with("https://") && !SUPPORT.contains(char::is_whitespace)), "{SUPPORT}");
}
