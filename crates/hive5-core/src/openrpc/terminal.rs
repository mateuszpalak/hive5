use serde_json::{json, Value};

use super::{method, nullable, obj, ok, param, s, sid};

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    let screen = obj(
        &[
            ("cols", s("integer")),
            ("rows", s("integer")),
            ("lines", json!({"type": "array", "items": {"type": "string"}})),
            ("cursor", obj(&[("row", s("integer")), ("col", s("integer")), ("visible", s("boolean"))], &["row", "col", "visible"])),
            ("title", nullable(s("string"))),
            ("outputSeq", s("integer")),
        ],
        &["cols", "rows", "lines", "cursor", "title", "outputSeq"],
    );
    vec![("Screen", screen)]
}

pub(super) fn methods() -> Vec<Value> {
    vec![
        method(
            "terminal.input",
            "Raw input (controller only, or anyone when nobody controls).",
            vec![
                sid(),
                param("data", s("string"), false),
                param("dataBase64", s("string"), false),
                param("keys", json!({"type": "array", "items": {"type": "string"}}), false),
            ],
            ok(),
            &["NotFound", "InvalidState"],
        ),
        method(
            "terminal.resize",
            "Resize the PTY.",
            vec![sid(), param("cols", s("integer"), true), param("rows", s("integer"), true)],
            ok(),
            &["NotFound", "InvalidState"],
        ),
    ]
}
