use serde_json::{json, Value};

use super::{enum_of, method, nullable, obj, param, r, s};
use crate::types::PROTOCOL_VERSION;

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    let daemon_info = obj(
        &[
            ("version", s("string")),
            ("protocol", s("integer")),
            ("pid", s("integer")),
            ("startedAt", s("string")),
            ("stateDir", s("string")),
            ("socket", s("string")),
            ("sessions", obj(&[("total", s("integer")), ("working", s("integer")), ("blocked", s("integer"))], &["total", "working", "blocked"])),
            ("runner", nullable(r("RunnerInfo"))),
            (
                "isolation",
                obj(
                    &[
                        ("runAs", s("boolean")),
                        ("sandbox", enum_of(&["none", "bwrap", "seatbelt"])),
                        ("cgroup", enum_of(&["none", "delegated", "systemd_scope"])),
                        ("cgroupReason", s("string")),
                    ],
                    &["runAs", "sandbox"],
                ),
            ),
        ],
        &["version", "protocol", "pid", "startedAt", "stateDir", "socket", "sessions", "runner", "isolation"],
    );
    vec![("DaemonInfo", daemon_info)]
}

pub(super) fn methods() -> Vec<Value> {
    vec![
        method(
            "server.hello",
            "Handshake; must be the first request on a connection.",
            vec![
                param("client", obj(&[("name", s("string")), ("version", s("string"))], &["name", "version"]), true),
                param("protocol", json!({"const": PROTOCOL_VERSION}), true),
                param("contractRevision", s("integer"), false),
            ],
            obj(
                &[
                    ("protocol", s("integer")),
                    ("version", s("string")),
                    ("daemonId", s("string")),
                    ("startedAt", s("string")),
                    ("features", json!({"type": "array", "items": {"type": "string"}})),
                    ("connectionId", s("string")),
                    ("contractRevision", s("integer")),
                    ("capabilities", json!({"type": "array", "items": {"type": "string"}})),
                ],
                &["protocol", "version", "daemonId", "startedAt", "features", "connectionId", "contractRevision", "capabilities"],
            ),
            &["Unauthorized"],
        ),
        method("server.status", "Daemon health (CoreDaemonInfo).", vec![], r("DaemonInfo"), &[]),
        method(
            "server.stop",
            "Stop the daemon; drain waits for running agent turns (timeoutSec, default 60), then suspends agents and ends terminals.",
            vec![param("drain", s("boolean"), false), param("timeoutSec", s("integer"), false)],
            obj(&[("stopping", json!({"const": true}))], &["stopping"]),
            &[],
        ),
        method("rpc.discover", "This OpenRPC document.", vec![], s("object"), &[]),
    ]
}
