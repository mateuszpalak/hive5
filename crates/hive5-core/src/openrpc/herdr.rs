use serde_json::{json, Value};

use super::{enum_of, method, nullable, obj, ok, param, r, s};

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    vec![
        ("HerdrSettings", obj(&[("export", s("boolean")), ("import", s("boolean"))], &["export", "import"])),
        ("HerdrStatus", status()),
        ("LocalSession", local_session()),
        (
            "HerdrLiveAttach",
            obj(
                &[
                    ("attachmentId", s("string")),
                    ("sessionId", s("string")),
                    ("mode", enum_of(&["observe", "control"])),
                    ("flavor", enum_of(&["core", "legacy"])),
                    ("cols", nullable(s("integer"))),
                    ("rows", nullable(s("integer"))),
                    ("resizable", s("boolean")),
                ],
                &["attachmentId", "sessionId", "mode", "flavor", "cols", "rows", "resizable"],
            ),
        ),
    ]
}

fn status() -> Value {
    obj(
        &[
            ("settings", r("HerdrSettings")),
            ("available", s("boolean")),
            (
                "endpoints",
                json!({"type": "array", "items": obj(&[("name", s("string")), ("socket", s("string")), ("default", s("boolean")), ("flavor", enum_of(&["core", "legacy"]))], &["name", "socket", "default", "flavor"])}),
            ),
            (
                "probes",
                json!({"type": "array", "items": obj(
                    &[("name", s("string")), ("flavor", enum_of(&["core", "legacy"])), ("socket", s("string")), ("ok", s("boolean")), ("version", nullable(s("string"))), ("error", nullable(s("string")))],
                    &["name", "flavor", "socket", "ok", "version", "error"],
                )}),
            ),
            ("exportTarget", nullable(s("string"))),
            ("searched", json!({"type": "array", "items": s("string")})),
            ("exported", s("integer")),
            ("imported", s("integer")),
            ("lastError", nullable(s("string"))),
        ],
        &["settings", "available", "endpoints", "probes", "exportTarget", "searched", "exported", "imported", "lastError"],
    )
}

fn local_session() -> Value {
    obj(
        &[
            ("id", s("string")),
            ("source", enum_of(&["herdr"])),
            ("workspace", s("string")),
            ("herdrSession", s("string")),
            ("paneId", s("string")),
            ("workspaceId", s("string")),
            ("tabId", s("string")),
            ("agent", nullable(s("string"))),
            ("title", nullable(s("string"))),
            ("status", enum_of(&["idle", "working", "blocked", "done", "unknown"])),
            ("cwd", nullable(s("string"))),
            ("focused", s("boolean")),
        ],
        &["id", "source", "workspace", "herdrSession", "paneId", "workspaceId", "tabId", "agent", "title", "status", "cwd", "focused"],
    )
}

pub(super) fn methods() -> Vec<Value> {
    let mut out = read_methods();
    out.extend(live_methods());
    out
}

fn read_methods() -> Vec<Value> {
    vec![
        method(
            "herdr.status",
            "herdr integration state (§17): opt-in, reachable herdr servers, exported / imported counts.",
            vec![],
            obj(&[("herdr", r("HerdrStatus"))], &["herdr"]),
            &[],
        ),
        method(
            "herdr.sessions",
            "Agents of the user's herdr (herdr core terminals that report a status, herdr TUI agent panes; import must be on).",
            vec![],
            obj(
                &[("available", s("boolean")), ("sessions", json!({"type": "array", "items": r("LocalSession")})), ("error", nullable(s("string")))],
                &["available", "sessions", "error"],
            ),
            &[],
        ),
        method(
            "herdr.read",
            "Recent text of an imported herdr agent (hc terminal.read / herdr pane.read).",
            vec![param("sessionId", s("string"), true), param("lines", s("integer"), false)],
            obj(&[("text", s("string"))], &["text"]),
            &["InvalidState"],
        ),
    ]
}

fn live_methods() -> Vec<Value> {
    vec![
        method(
            "herdr.attach",
            "Live view of an imported herdr session (§17.8, PLQ-470): hc terminal.attach (framed stream) or, for the herdr TUI, its visible screen polled every 250 ms. Output arrives as terminal.output notifications, the end as session.detached. `control` lets this connection type (herdr.input) and, on herdr core, sizes the terminal to the viewer (its previous size is restored when the view ends) unless `keepSize`; the import must be on and the id must be one herdr.sessions listed.",
            vec![
                param("sessionId", s("string"), true),
                param("mode", enum_of(&["observe", "control"]), false),
                param("cols", s("integer"), false),
                param("rows", s("integer"), false),
                param("keepSize", s("boolean"), false),
            ],
            r("HerdrLiveAttach"),
            &["NotFound", "InvalidState", "InvalidParams", "Limit"],
        ),
        method(
            "herdr.input",
            "Keys a person typed into a live herdr attachment (control mode only; at most 16 KiB per call and 64 KiB / 200 calls per second). hc: DATA on the stream; herdr TUI: pane.send_text.",
            vec![
                param("attachmentId", s("string"), true),
                param("data", s("string"), false),
                param("dataBase64", s("string"), false),
                param("keys", json!({"type": "array", "items": {"type": "string"}}), false),
            ],
            ok(),
            &["NotFound", "InvalidState", "InvalidParams", "Limit"],
        ),
        method(
            "herdr.resize",
            "The viewer's size for a control attachment (hc only; the herdr TUI keeps its layout and ignores it).",
            vec![param("attachmentId", s("string"), true), param("cols", s("integer"), true), param("rows", s("integer"), true)],
            ok(),
            &["NotFound"],
        ),
        method("herdr.detach", "End a live herdr attachment.", vec![param("attachmentId", s("string"), true)], ok(), &["NotFound"]),
        method(
            "herdr.configure",
            "Turn the export (Hive5 → herdr) / import (herdr → Hive5) on or off on this device (runner.json; the server's device setting replaces it on connect).",
            vec![param("export", s("boolean"), false), param("import", s("boolean"), false)],
            obj(&[("herdr", r("HerdrStatus"))], &["herdr"]),
            &[],
        ),
    ]
}
