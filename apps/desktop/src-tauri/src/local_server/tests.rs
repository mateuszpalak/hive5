use super::*;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::error::CommandError;
use crate::ipc::LocalServerStatus;

#[test]
fn compose_file_is_the_deploy_one() {
    assert!(COMPOSE_YML.contains("hive-server:") && COMPOSE_YML.contains("hive-postgres:"));
    assert!(COMPOSE_YML.contains("'${HIVE_BIND:-127.0.0.1}:${HIVE_PORT:-3000}:3560'"), "the server must be published on HIVE_BIND:HIVE_PORT");
    let vars = interpolated_vars(COMPOSE_YML);
    for v in ["POSTGRES_PASSWORD", "HIVE_PORT", "HIVE_BIND", "HIVE_SETUP_TOKEN", "HIVE_PUBLIC_URL", "HIVE_IMAGE_TAG"] {
        assert!(vars.iter().any(|x| x == v), "{v} is interpolated by compose.yml");
    }
}

#[test]
fn parses_compose_ps_ndjson_and_array() {
    let ndjson = r#"{"Command":"\"docker-entrypoint.s…\"","CreatedAt":"2026-12-01 10:00:00 +0100 CET","ExitCode":0,"Health":"healthy","ID":"abc","Image":"pgvector/pgvector:pg17","Name":"hive5-local-hive-postgres-1","Project":"hive5-local","Publishers":null,"Service":"hive-postgres","State":"running","Status":"Up 2 minutes (healthy)"}
{"Command":"\"/usr/local/bin/hive…\"","ExitCode":0,"Health":"starting","ID":"def","Image":"ghcr.io/mateuszpalak/hive5-server:latest","Name":"hive5-local-hive-server-1","Project":"hive5-local","Publishers":[{"URL":"127.0.0.1","TargetPort":3560,"PublishedPort":3000,"Protocol":"tcp"}],"Service":"hive-server","State":"running","Status":"Up 10 seconds (health: starting)"}
"#;
    let entries = parse_ps(ndjson).unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[1], PsEntry { service: "hive-server".into(), state: "running".into(), health: "starting".into(), exit_code: 0 });

    let array = r#"[{"Service":"hive-server","State":"exited","Health":"","ExitCode":1},{"Service":"hive-postgres","State":"running","Health":"healthy"}]"#;
    let entries = parse_ps(array).unwrap();
    assert_eq!(entries[0].exit_code, 1);
    assert_eq!(entries[1].exit_code, 0);

    assert_eq!(parse_ps("  \n").unwrap(), vec![]);
    assert!(parse_ps("no configuration file provided").is_err());
}

fn entry(service: &str, state: &str, health: &str, exit_code: i64) -> PsEntry {
    PsEntry { service: service.into(), state: state.into(), health: health.into(), exit_code }
}

#[test]
fn status_from_containers() {
    let url = "http://127.0.0.1:3001".to_string();
    let pg = entry("hive-postgres", "running", "healthy", 0);
    let running = [pg.clone(), entry("hive-server", "running", "healthy", 0)];
    assert_eq!(compute_status(&running, 3001, false), LocalServerStatus::Running { url: url.clone(), port: 3001 });
    assert_eq!(compute_status(&running, 3001, true), LocalServerStatus::Running { url: url.clone(), port: 3001 });

    let booting = [pg.clone(), entry("hive-server", "running", "starting", 0)];
    assert_eq!(compute_status(&booting, 3001, false), LocalServerStatus::Starting { url: url.clone(), port: 3001 });
    assert_eq!(compute_status(&[], 3001, true), LocalServerStatus::Starting { url, port: 3001 });

    assert_eq!(compute_status(&[], 3001, false), LocalServerStatus::Stopped { port: 3001 });
    let stopped = [entry("hive-postgres", "exited", "", 0), entry("hive-server", "exited", "", 137)];
    assert_eq!(compute_status(&stopped, 3001, false), LocalServerStatus::Stopped { port: 3001 });

    let sick = [pg.clone(), entry("hive-server", "running", "unhealthy", 0)];
    assert!(matches!(compute_status(&sick, 3001, false), LocalServerStatus::Unhealthy { port: 3001, .. }));
    let crashed = [pg.clone(), entry("hive-server", "exited", "", 1)];
    let LocalServerStatus::Unhealthy { detail, .. } = compute_status(&crashed, 3001, false) else { panic!("expected unhealthy") };
    assert_eq!(detail.as_deref(), Some("The server stopped (exit code 1)"));
    assert!(matches!(compute_status(&[pg.clone(), entry("hive-server", "restarting", "", 1)], 3001, false), LocalServerStatus::Unhealthy { .. }));
    assert!(matches!(compute_status(std::slice::from_ref(&pg), 3001, false), LocalServerStatus::Unhealthy { .. }));
}

#[test]
fn status_serializes_as_a_tagged_object() {
    let json = |s: LocalServerStatus| serde_json::to_value(s).unwrap();
    assert_eq!(json(LocalServerStatus::DockerMissing), serde_json::json!({"state": "dockerMissing"}));
    assert_eq!(json(LocalServerStatus::NotSetUp), serde_json::json!({"state": "notSetUp"}));
    assert_eq!(json(LocalServerStatus::DockerNotRunning { detail: None }), serde_json::json!({"state": "dockerNotRunning", "detail": null}));
    assert_eq!(
        json(LocalServerStatus::Running { url: "http://127.0.0.1:3000".into(), port: 3000 }),
        serde_json::json!({"state": "running", "url": "http://127.0.0.1:3000", "port": 3000})
    );
}

#[test]
fn picks_the_first_free_port() {
    assert_eq!(pick_port(3000, |_| true), Some(3000));
    assert_eq!(pick_port(3000, |p| p >= 3003), Some(3003));
    assert_eq!(pick_port(3000, |_| false), None);
    assert_eq!(pick_port(u16::MAX, |_| true), Some(u16::MAX));
    let taken = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = taken.local_addr().unwrap().port();
    assert!(!port_is_free(port));
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("hive-local-server-{tag}-{}-{}", std::process::id(), random_hex(4).unwrap()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn creates_env_once_with_private_mode_and_valid_secrets() {
    let dir = temp_dir("env");
    let (env, created) = ensure_env(&dir, || Some(3007)).unwrap();
    assert!(created);
    assert_eq!(env.port, 3007);
    assert_eq!(env.url(), "http://127.0.0.1:3007");
    let token = env.setup_token.clone().unwrap();
    assert!(valid_setup_token(&token) && token.len() == SETUP_TOKEN_PREFIX.len() + 48, "{}", token.len());

    let text = std::fs::read_to_string(dir.join(".env")).unwrap();
    let vars = parse_env(&text);
    assert_eq!(vars["HIVE_BIND"], "127.0.0.1");
    assert_eq!(vars["HIVE_PORT"], "3007");
    assert_eq!(vars["HIVE_PUBLIC_URL"], "http://127.0.0.1:3007");
    assert!(vars["POSTGRES_PASSWORD"].len() >= 16 && vars["POSTGRES_PASSWORD"] != "hive");
    assert!(vars["SESSION_SECRET"].len() >= 32);
    assert!(vars.values().all(|v| v.chars().all(|c| c.is_ascii_graphic())), "no quoting needed");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(dir.join(".env")).unwrap().permissions().mode() & 0o777, 0o600);
    }

    let (again, created) = ensure_env(&dir, || panic!("must not pick a port again")).unwrap();
    assert!(!created);
    assert_eq!(again, env);
    assert_eq!(std::fs::read_to_string(dir.join(".env")).unwrap(), text);

    let msg = format!("error: password {} rejected\n", vars["POSTGRES_PASSWORD"]);
    assert_eq!(tail_redacted(&msg, &env.secret_refs()).unwrap(), "error: password *** rejected");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn env_without_a_valid_token_or_port_falls_back() {
    let env = LocalEnv::from_text("# x\nHIVE_PORT=abc\nHIVE_SETUP_TOKEN=hive_setup_short\n");
    assert_eq!(env.port, DEFAULT_PORT);
    assert_eq!(env.setup_token, None);
    let env = LocalEnv::from_text("HIVE_PORT=\"3456\"\nHIVE_SETUP_TOKEN='hive_setup_0123456789abcdefghijkl'\n");
    assert_eq!(env.port, 3456);
    assert_eq!(env.setup_token.as_deref(), Some("hive_setup_0123456789abcdefghijkl"));
    assert!(!valid_setup_token("hive_setup_"));
    assert!(!valid_setup_token("other_0123456789abcdefghijklmnop"));
}

#[test]
fn tail_keeps_the_last_lines() {
    assert_eq!(tail_redacted("a\n\nb\nc\nd\n", &[]).as_deref(), Some("b\nc\nd"));
    assert_eq!(tail_redacted(" \n", &[]), None);
    assert_eq!(tail_redacted(&"x".repeat(2000), &[]).unwrap().len(), 600);
}

#[tokio::test]
async fn runs_with_a_timeout_and_bounded_output() {
    #[cfg(unix)]
    {
        let sh = Path::new("/bin/sh");
        let big = run(sh, &["-c".into(), "head -c 1000000 /dev/zero; echo done >&2".into()], Duration::from_secs(20)).await.unwrap();
        assert!(big.success);
        assert_eq!(big.stdout.len() as u64, MAX_OUTPUT);
        assert_eq!(big.stderr.trim(), "done");
        let slow = run(sh, &["-c".into(), "sleep 30".into()], Duration::from_millis(200)).await.unwrap_err();
        assert!(matches!(slow, CommandError::Timeout { .. }));
        let missing = run(Path::new("/nonexistent/docker"), &[], Duration::from_secs(1)).await.unwrap_err();
        assert!(matches!(missing, CommandError::Io { .. }));
    }
}

#[tokio::test]
#[ignore = "needs a real docker CLI"]
async fn real_status_of_a_new_directory() {
    let dir = temp_dir("status");
    let status = status(&LocalServerManager::default(), &dir).await;
    println!("docker: {:?}\nstatus: {status:?}", find_docker());
    let _ = std::fs::remove_dir_all(&dir);
    assert!(matches!(
        status,
        LocalServerStatus::DockerMissing | LocalServerStatus::ComposeMissing | LocalServerStatus::DockerNotRunning { .. } | LocalServerStatus::NotSetUp
    ));
}

#[tokio::test]
#[ignore = "needs Docker and a locally built server image"]
async fn real_docker_start_status_stop() {
    let tag = std::env::var("HIVE_LOCAL_SERVER_IT_TAG").expect("HIVE_LOCAL_SERVER_IT_TAG");
    let name = format!("hive5-local-it-{}", std::process::id());
    let dir = temp_dir("it");
    let (env, _) = ensure_env(&dir, || pick_port(DEFAULT_PORT, port_is_free)).unwrap();
    let text = std::fs::read_to_string(dir.join(".env")).unwrap().replace("HIVE_IMAGE_TAG=latest", &format!("HIVE_IMAGE_TAG={tag}"));
    std::fs::write(dir.join(".env"), text).unwrap();
    println!("project {name}, dir {}, port {}", dir.display(), env.port);

    let docker = find_docker().expect("docker");
    let project = Project { docker, dir: dir.clone(), name: name.clone() };
    let run_dir = dir.clone();
    let run_name = name.clone();
    let result = tokio::spawn(async move {
        let (dir, name) = (run_dir, run_name);
        let mgr = LocalServerManager::default();
        let started = start_project(&mgr, &dir, &name, &|p| println!("progress {p:?}")).await.unwrap();
        println!("start -> {started:?}");
        assert_eq!(started, LocalServerStatus::Running { url: env.url(), port: env.port });
        let project = Project { docker: find_docker().unwrap(), dir: dir.clone(), name: name.clone() };
        assert_eq!(project_status(&project, &env, false).await, started);
        let token = setup_token(&dir).await.unwrap();
        assert_eq!(token, env.setup_token, "a fresh server needs setup and hands out the token from .env");
        let stopped = stop_project(&mgr, &dir, &name).await.unwrap();
        println!("stop -> {stopped:?}");
        assert_eq!(stopped, LocalServerStatus::Stopped { port: env.port });
        assert_eq!(setup_token(&dir).await.unwrap(), None, "no token while the server does not answer");
        let again = start_project(&mgr, &dir, &name, &|p| println!("progress {p:?}")).await.unwrap();
        println!("start again -> {again:?}");
        assert_eq!(again, LocalServerStatus::Running { url: env.url(), port: env.port });
    })
    .await;
    let down = project.compose(&["down", "-v", "--remove-orphans"], STOP_TIMEOUT).await.unwrap();
    println!("down -v: {}", down.success);
    let _ = std::fs::remove_dir_all(&dir);
    if let Err(e) = result {
        std::panic::resume_unwind(e.into_panic());
    }
}

#[test]
fn counts_pulled_images_once() {
    assert_eq!(pulled_service(" hive-server Pulled "), Some("hive-server"));
    assert_eq!(pulled_service("\u{2714} hive-postgres Pulled"), Some("hive-postgres"));
    assert_eq!(pulled_service(" hive-postgres Skipped"), Some("hive-postgres"));
    assert_eq!(pulled_service(" hive-server Pulling"), None);
    assert_eq!(pulled_service(" 1f2e3d Downloading [==>  ] 1MB/9MB"), None);
    assert_eq!(pulled_service(" Image ghcr.io/mateuszpalak/hive5-server:latest Pulled "), Some("ghcr.io/mateuszpalak/hive5-server:latest"));
    assert_eq!(pulled_service(" Image pgvector/pgvector:pg17 Pulling "), None);
    let mut compose5 = PullCounter::new(Some(2));
    assert!(compose5.observe(" Image pgvector/pgvector:pg17 Pulled "));
    assert!(!compose5.observe(" 3f26bc2dec0b Pull complete 0B"));
    assert!(compose5.observe(" Image ghcr.io/mateuszpalak/hive5-server:latest Pulled "));
    assert_eq!(compose5.progress().done, Some(2));
    let mut counter = PullCounter::new(Some(2));
    assert_eq!(counter.progress(), LocalServerProgress { step: LocalServerStep::PullingImages, done: Some(0), total: Some(2) });
    assert!(counter.observe(" hive-server Pulled"));
    assert!(!counter.observe(" hive-server Pulled"));
    assert!(!counter.observe(" abc Pull complete"));
    assert!(counter.observe(" hive-postgres Pulled"));
    assert_eq!(counter.progress().done, Some(2));
    assert_eq!(PullCounter::new(Some(0)).progress().total, None);
}

#[tokio::test]
async fn streams_lines_and_stops_a_stalled_command() {
    #[cfg(unix)]
    {
        let sh = Path::new("/bin/sh");
        let mut seen = Vec::new();
        let out = run_observed(sh, &["-c".into(), "echo one >&2; echo two >&2".into()], &Limits::total(Duration::from_secs(20)), &mut |l| {
            seen.push(l.to_string());
        })
        .await
        .unwrap();
        assert!(out.success);
        assert_eq!(seen, ["one", "two"]);
        let limits = Limits { total: Duration::from_secs(20), idle: Some(Duration::from_millis(300)) };
        let stalled = run_observed(sh, &["-c".into(), "echo start >&2; sleep 30".into()], &limits, &mut |_| {}).await.unwrap_err();
        assert!(matches!(stalled, CommandError::Timeout { .. }));
        assert!(stalled.message().contains("stopped reporting progress"));
        let started = tokio::time::Instant::now();
        let detached = run(sh, &["-c".into(), "(sleep 30 &) ; echo ok".into()], Duration::from_secs(20)).await.unwrap();
        assert!(detached.success);
        assert!(started.elapsed() < Duration::from_secs(10), "a background child holding the pipes must not keep the call waiting");
    }
}
