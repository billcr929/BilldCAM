// Which page a bug report may open. On its own, so it can be tested without the app window.

/// Where people can support BilldCAM. Empty until there is a page.
pub const SUPPORT: &str = include_str!("../../support-link.txt").trim_ascii();

const NEW_ISSUE: &str = "https://github.com/billcr929/BilldCAM/issues/new?";

/// The one page the app may open, with its text filled in and nothing a shell could read as more.
pub fn is_new_issue(url: &str) -> bool {
    url.strip_prefix(NEW_ISSUE)
        .is_some_and(|rest| rest.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.!~*'()%=&".contains(&b)))
}
