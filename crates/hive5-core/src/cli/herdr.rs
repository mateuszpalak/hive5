use std::fmt::Write as _;

use serde_json::{json, Value};

use hive5_core::client::{Client, ClientError};

use super::args::HerdrCmd;
use super::client::print_json;

fn herdr_status_text(h: &Value) -> String {
    let onoff = |b: &Value| if b.as_bool() == Some(true) { "on" } else { "off" };
    let mut out = format!("Show sessions in herdr: {} · Show sessions from herdr: {}\n", onoff(&h["settings"]["export"]), onoff(&h["settings"]["import"]));
    let probes = h["probes"].as_array().cloned().unwrap_or_default();
    if h["settings"]["export"] != true && h["settings"]["import"] != true {
        out.push_str("Integration turned off: turn it on in Settings → Devices (or: hive5-core herdr set --export on --import on).\n");
    } else if probes.is_empty() {
        out.push_str("herdr: not found\n");
        for p in h["searched"].as_array().into_iter().flatten() {
            let _ = writeln!(out, "  looked in: {}", p.as_str().unwrap_or(""));
        }
    }
    for p in probes {
        let what = match p["flavor"].as_str() {
            Some("core") => format!("herdr core (hc){}", p["version"].as_str().map(|v| format!(" {v}")).unwrap_or_default()),
            _ => "herdr (TUI)".to_string(),
        };
        let state = if p["ok"] == true { "responds".to_string() } else { format!("does not respond: {}", p["error"].as_str().unwrap_or("?")) };
        let target = if h["exportTarget"] == p["name"] { " · Hive5 sessions go here" } else { "" };
        let _ = writeln!(out, "herdr: {what}, {state}{target}\n  socket: {}", p["socket"].as_str().unwrap_or(""));
    }
    let _ = writeln!(out, "In herdr: {} · from herdr: {}", h["exported"].as_u64().unwrap_or(0), h["imported"].as_u64().unwrap_or(0));
    if let Some(e) = h["lastError"].as_str() {
        let _ = writeln!(out, "Last error: {e}");
    }
    out
}

pub(super) async fn herdr_command(c: &mut Client, cmd: HerdrCmd) -> Result<(), ClientError> {
    match cmd {
        HerdrCmd::Status { json } => {
            let v = c.call("herdr.status", json!({})).await?;
            if json {
                print_json(&v);
            } else {
                print!("{}", herdr_status_text(&v["herdr"]));
            }
        }
        HerdrCmd::Ls { json } => {
            let v = c.call("herdr.sessions", json!({})).await?;
            if json {
                print_json(&v);
                return Ok(());
            }
            let sessions = v["sessions"].as_array().cloned().unwrap_or_default();
            if sessions.is_empty() {
                let why = if v["available"] == true {
                    "No agent sessions in herdr."
                } else {
                    "herdr is not running or the import is turned off (hive5-core herdr set --import on)."
                };
                println!("{why}");
            }
            for s in sessions {
                println!(
                    "{:<28} {:<8} {:<10} {}",
                    s["id"].as_str().unwrap_or(""),
                    s["status"].as_str().unwrap_or(""),
                    s["agent"].as_str().unwrap_or("–"),
                    s["title"].as_str().or_else(|| s["cwd"].as_str()).unwrap_or("")
                );
            }
        }
        HerdrCmd::Read { id, lines } => {
            let v = c.call("herdr.read", json!({"sessionId": id, "lines": lines})).await?;
            println!("{}", v["text"].as_str().unwrap_or(""));
        }
        HerdrCmd::Set { export, import } => {
            let mut p = json!({});
            if let Some(e) = export {
                p["export"] = json!(e == "on");
            }
            if let Some(i) = import {
                p["import"] = json!(i == "on");
            }
            print_json(&c.call("herdr.configure", p).await?);
        }
    }
    Ok(())
}
