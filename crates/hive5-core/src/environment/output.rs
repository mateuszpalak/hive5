use std::collections::BTreeMap;

const MAX_LINES: usize = 100;
const MAX_CHARS: usize = 4000;
const SHORTEST_REDACTED: usize = 4;

fn redact_one(text: &mut Vec<char>, name: &str, value: &str) {
    let wanted: Vec<char> = value.chars().filter(|c| !c.is_whitespace()).collect();
    if wanted.len() < SHORTEST_REDACTED {
        return;
    }
    let kept: Vec<usize> = (0..text.len()).filter(|i| !text[*i].is_whitespace()).collect();
    let mut out: Vec<char> = Vec::with_capacity(text.len());
    let (mut copied, mut at) = (0, 0);
    while at + wanted.len() <= kept.len() {
        if kept[at..at + wanted.len()].iter().zip(&wanted).all(|(i, c)| text[*i] == *c) {
            out.extend(&text[copied..kept[at]]);
            out.extend(format!("[{name}]").chars());
            at += wanted.len();
            copied = kept[at - 1] + 1;
        } else {
            at += 1;
        }
    }
    out.extend(&text[copied..]);
    *text = out;
}

pub(crate) fn shown(lines: &[String], values: &BTreeMap<String, String>) -> Option<String> {
    let mut text: Vec<char> = lines.join("\n").chars().collect();
    let mut longest_first: Vec<_> = values.iter().collect();
    longest_first.sort_by_key(|(_, value)| std::cmp::Reverse(value.len()));
    for (name, value) in longest_first {
        redact_one(&mut text, name, value);
    }
    let text: String = text.into_iter().collect();
    let filled: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let tail = filled[filled.len().saturating_sub(MAX_LINES)..].join("\n");
    let skip = tail.chars().count().saturating_sub(MAX_CHARS);
    let tail: String = tail.chars().skip(skip).collect();
    (!tail.is_empty()).then_some(tail)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn lines(text: &str) -> Vec<String> {
        text.lines().map(str::to_string).collect()
    }

    #[test]
    fn a_value_is_removed_also_when_the_terminal_wrapped_it() {
        let v = values(&[("TOKEN", "s3cr3t-value-123")]);
        assert_eq!(shown(&lines("using s3cr3t-value-123 now"), &v).unwrap(), "using [TOKEN] now");
        assert_eq!(shown(&lines("using s3cr3t-va\nlue-123 now"), &v).unwrap(), "using [TOKEN] now");
        assert_eq!(shown(&lines("s3cr3t-value-123s3cr3t-value-123"), &v).unwrap(), "[TOKEN][TOKEN]");
    }

    #[test]
    fn a_value_with_line_breaks_and_a_value_inside_another_are_removed() {
        let v = values(&[("KEY", "begin\nabcdef\nend"), ("PART", "abcdef")]);
        assert_eq!(shown(&lines("begin\nabcdef\nend\nabcdef"), &v).unwrap(), "[KEY]\n[PART]");
    }

    #[test]
    fn the_output_is_the_bounded_end() {
        let long: Vec<String> = (0..5000).map(|i| format!("line {i}")).collect();
        let text = shown(&long, &BTreeMap::new()).unwrap();
        assert!(text.ends_with("line 4999") && text.chars().count() <= MAX_CHARS);
        assert_eq!(shown(&lines("\n  \n"), &BTreeMap::new()), None);
    }
}
