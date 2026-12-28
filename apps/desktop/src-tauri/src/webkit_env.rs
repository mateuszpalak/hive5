use std::ffi::{OsStr, OsString};

const DISABLE_DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";

fn value_to_set(set_by_user: Option<&OsStr>) -> Option<&'static str> {
    set_by_user.is_none().then_some("1")
}

pub fn prepare_before_threads_and_gtk() {
    let set_by_user: Option<OsString> = std::env::var_os(DISABLE_DMABUF);
    if let Some(value) = value_to_set(set_by_user.as_deref()) {
        std::env::set_var(DISABLE_DMABUF, value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_dmabuf_renderer_is_off_when_the_user_says_nothing() {
        assert_eq!(value_to_set(None), Some("1"));
    }

    #[test]
    fn any_value_of_the_user_stays_also_an_empty_one() {
        for value in ["", "0", "1", "2"] {
            assert_eq!(value_to_set(Some(OsStr::new(value))), None, "{value:?}");
        }
    }

    #[test]
    fn the_app_prepares_the_environment_before_anything_else() {
        let source = include_str!("lib.rs");
        let body = source.split_once("pub fn run() {").unwrap().1;
        let first = body.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("#[")).unwrap();
        assert_eq!(first, "webkit_env::prepare_before_threads_and_gtk();");
    }
}
