use serde_json::{json, Value};

use super::{enum_of, method, nullable, obj, param, r, s, str_map};

pub(super) fn schemas() -> Vec<(&'static str, Value)> {
    let runner_info = obj(
        &[
            ("state", enum_of(&["disabled", "connecting", "online", "offline", "unauthorized", "revoked"])),
            ("server", nullable(s("string"))),
            ("deviceId", nullable(s("string"))),
            ("lastError", nullable(s("string"))),
            ("connectedAt", nullable(s("string"))),
            ("activeRuns", s("integer")),
            ("projects", str_map()),
            ("repos", str_map()),
            ("maxConcurrentRuns", s("integer")),
        ],
        &["state", "server", "deviceId", "lastError", "connectedAt", "activeRuns", "projects", "repos"],
    );
    vec![("RunnerInfo", runner_info)]
}

pub(super) fn methods() -> Vec<Value> {
    vec![
        method("runner.status", "Runner mode state. The /ws/runner protocol itself (jobs, run.release and the resume window, capability resume-window; the retention of private conversations' runs, job.privateConversation, capability private-retention; the read-only Hive tools of a job, job.allowedTools, capability runner-allowed-tools; the owner's runs at once limit set from Hive5, config.max_runs, capability runner-max-runs; the project environment of a job, job.environment and run.environment, capability environments, §20; checks of that application in a browser, browser.check, capability browser, §21; a person's live preview of that application, preview.open, capability preview, §22; commands that check one version of a result, command.check, capability command-checks, §23; §10.3) is described in docs/HIVE5-CORE.md §10.", vec![], obj(&[("runner", r("RunnerInfo"))], &["runner"]), &[]),
        method(
            "runner.configure",
            "Store the server + device token (+ project and repository mapping) and start the runner.",
            vec![
                param("server", s("string"), true),
                param("deviceToken", s("string"), true),
                param("projects", json!({"type": "object", "additionalProperties": {"type": ["string", "null"]}}), false),
                param("repos", json!({"type": "object", "additionalProperties": {"type": ["string", "null"]}}), false),
                param("enable", s("boolean"), false),
                param("maxConcurrentRuns", s("integer"), false),
            ],
            obj(&[("runner", r("RunnerInfo"))], &["runner"]),
            &["InvalidParams"],
        ),
        method(
            "runner.disable",
            "Stop the runner (forget = drop token and mapping).",
            vec![param("forget", s("boolean"), false)],
            obj(&[("runner", r("RunnerInfo"))], &["runner"]),
            &[],
        ),
        method(
            "providers.report",
            "Send this device's provider logins (`device.providers`, §10.9) to the server now instead of at the next 15-minute tick, e.g. right after the desktop app signed in to Claude (PLQ-587). `requested` is false when no runner connection is running; nothing else is sent.",
            vec![],
            obj(&[("requested", s("boolean"))], &["requested"]),
            &[],
        ),
        method(
            "providers.limits",
            "Read this device's Claude plan limits (the data behind `/usage`) and send them to the server (`device.limits`, §10.9) now instead of at the next 5-minute tick (D129). `requested` is false when no runner connection is running; nothing else is sent.",
            vec![],
            obj(&[("requested", s("boolean"))], &["requested"]),
            &[],
        ),
    ]
}
