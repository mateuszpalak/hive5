use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::json;

use super::attachments::{download, download_client};
use super::cleanup::{add_worktree, clean_run_files};
use super::environment::JobEnvironment;
use super::{Job, JobRepo, Runner, StartDone};
use crate::agent::input::sanitize_name;
use crate::daemon::{Daemon, StartExtras};
use crate::error::RpcError;
use crate::runner::outbox::RunState;
use crate::runner::registry::{RunRegistry, Tombstone};
use crate::types::{AgentSessionSpec, AttachmentInput, IsolationOptions, Labels, Lifecycle, SessionStartParams};

const MAX_RESUME_WINDOW_MS: u64 = 8 * 24 * 3_600_000;

fn github_slug(url: &str) -> Option<String> {
    let url = url.trim();
    let rest = url.strip_prefix("git@github.com:").or_else(|| url.split_once("github.com/").map(|(_, r)| r))?;
    let rest = rest.trim_end_matches('/');
    let rest = rest.strip_suffix(".git").unwrap_or(rest);
    let mut parts = rest.split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    if owner.is_empty() || name.is_empty() || parts.next().is_some() {
        return None;
    }
    Some(format!("{owner}/{name}").to_lowercase())
}

const MAX_CONFIG_BYTES: u64 = 64 * 1024;

fn origin_url(path: &str) -> Option<String> {
    let bytes = crate::util::read_regular_file_capped(&std::path::Path::new(path).join(".git").join("config"), MAX_CONFIG_BYTES).ok()??;
    let config = String::from_utf8(bytes).ok()?;
    let mut in_origin = false;
    for line in config.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_origin = line.replace(' ', "") == "[remote\"origin\"]";
        } else if in_origin {
            if let Some((key, value)) = line.split_once('=') {
                if key.trim() == "url" {
                    return Some(value.trim().to_string());
                }
            }
        }
    }
    None
}

fn mapped_path(
    projects: &BTreeMap<String, String>,
    repos: &BTreeMap<String, String>,
    project_id: Option<&str>,
    repo: Option<&JobRepo>,
    origin_of: impl Fn(&str) -> Option<String>,
) -> Result<Option<String>, String> {
    let project_key = |id: Option<&str>| id.and_then(|id| projects.get(id)).cloned();
    match repo {
        Some(r) => {
            if let Some(path) = repos.get(&r.id) {
                return Ok(Some(path.clone()));
            }
            let name = r.name.clone().or_else(|| r.slug.clone()).unwrap_or_else(|| r.id.clone());
            if r.primary {
                if let Some(path) = project_key(project_id.or(r.project_id.as_deref())) {
                    let expected = r.github_repo.as_deref().and_then(|g| github_slug(&format!("github.com/{g}")));
                    let actual = origin_of(&path).as_deref().and_then(github_slug);
                    if let (Some(expected), Some(actual)) = (expected, actual) {
                        if expected != actual {
                            return Err(format!(
                                "The project path {path} is a different repository ({actual}) than {name} ({expected}). Set the path of repository {name} in the Hive5 app (Device → Projects)"
                            ));
                        }
                    }
                    return Ok(Some(path));
                }
            }
            Err(format!("No local path for repository {name}. Set it in the Hive5 app (Device → Projects)"))
        }
        None => Ok(project_key(project_id)),
    }
}

impl Runner {
    pub(super) fn abandon(&mut self, run_id: &str) {
        if self.registry.forget_failed_start(run_id) && self.runs.runs.contains_key(run_id) {
            self.cleanup_run(run_id, None, false);
        }
        if let Some(r) = self.runs.runs.remove(run_id) {
            let stone = Tombstone { run_id: run_id.to_string(), key: r.idempotency_key.clone(), private: r.private, project_path: r.project_path.clone() };
            if self.registry.abandon_start(run_id, r.clone()) {
                self.registry.tombstone(stone);
            } else if let Some(sid) = r.session_id {
                let alive = self.d.get(&sid).is_ok_and(|s| s.lock().info.lifecycle != Lifecycle::Exited);
                if alive || r.private {
                    self.kill_in_background(sid, r.private, r.project_path.as_deref());
                }
            } else {
                for sid in self.sessions_of_run(run_id) {
                    self.kill_in_background(sid, r.private, r.project_path.as_deref());
                }
                self.registry.tombstone(stone);
            }
        }
        self.pending_text.remove(run_id);
        self.outbox.remove(run_id);
        self.dirty = true;
        self.update_active();
    }

    fn reject(&self, run_id: &str, code: &str, message: &str) {
        self.send(&json!({"t": "run.rejected", "runId": run_id, "code": code, "message": message}));
    }

    pub(super) fn start_job(&mut self, job: Job) {
        let run_id = job.run_id.clone();
        if !self.admit(&job) {
            return;
        }
        let project_id = job.project.as_ref().map(|p| p.id.clone()).or_else(|| job.project_id.clone());
        let project_path: Option<String>;
        let from_claude = job.cwd_source.as_deref() == Some("claude_session");
        let private = self.private_retention && job.private_conversation.is_some() && !from_claude;
        let mut private_scratch: Option<String> = None;
        let claude_cwd = if from_claude {
            let resume = job.resume_session_id.clone().unwrap_or_default();
            let found = crate::claude_history::projects_dir(&self.d.daemon_env)
                .ok_or_else(|| "The Claude Code directory (~/.claude) was not found on the device".to_string())
                .and_then(|root| crate::claude_history::session_cwd(&root, &resume));
            match found {
                Ok(dir) => Some(dir),
                Err(e) => {
                    self.reject(&run_id, "invalid_job", &e);
                    return;
                }
            }
        } else {
            None
        };
        let mapped = if claude_cwd.is_some() {
            None
        } else {
            match mapped_path(&self.cfg.projects, &self.cfg.repos, project_id.as_deref(), job.repo.as_ref(), origin_url) {
                Ok(path) => path,
                Err(message) => {
                    self.reject(&run_id, "no_project_mapping", &message);
                    return;
                }
            }
        };
        let cwd = if let Some(dir) = claude_cwd {
            let path = dir.to_string_lossy().into_owned();
            if self.path_busy(&path) {
                self.reject(&run_id, "busy", "Another run is already in progress in the folder of this Claude Code conversation: try again after it ends");
                return;
            }
            project_path = Some(path);
            dir
        } else {
            match self.job_dir(&job, mapped.as_ref(), project_id.as_deref(), private) {
                Ok(found) => {
                    project_path = found.project_path;
                    private_scratch = found.scratch;
                    found.dir
                }
                Err((code, message)) => {
                    self.reject(&run_id, code, &message);
                    return;
                }
            }
        };
        if self.cwd_holds_state(&run_id, &cwd, from_claude) {
            return;
        }
        let resumed = if from_claude { None } else { self.take_kept(job.continues_run_id.as_deref(), project_path.as_deref()) };
        let shared = !from_claude && resumed.is_none() && project_path.as_ref().is_some_and(|pp| self.path_busy(pp));
        let worktree = if let Some(wt) = resumed.clone() {
            Some(wt)
        } else if shared {
            if !cwd.join(".git").exists() {
                self.reject(
                    &run_id,
                    "busy",
                    "Another run is already in progress on this project and the directory is not a git repository: try again after it ends",
                );
                return;
            }
            Some(self.d.paths.worktrees().join(sanitize_name(&run_id)))
        } else {
            None
        };
        self.runs.runs.insert(
            run_id.clone(),
            RunState {
                run_id: run_id.clone(),
                idempotency_key: job.idempotency_key.clone(),
                recovery: job.recovery_prompt.as_deref().is_some_and(|p| !p.trim().is_empty()),
                project_path: project_path.clone(),
                worktree: worktree.as_ref().map(|w| w.to_string_lossy().into_owned()),
                keep_ms: job.resume_window_ms.filter(|ms| self.resume_window && *ms > 0).map(|ms| ms.min(MAX_RESUME_WINDOW_MS)),
                private,
                scratch: private_scratch,
                ..Default::default()
            },
        );
        self.starting.insert(run_id, Vec::new());
        self.dirty = true;
        self.update_active();
        let snapshot = self.result_snapshots && !from_claude && worktree.is_none() && mapped.is_some() && job.workspace.as_deref() != Some("none");
        let d = self.d.clone();
        let tx = self.start_tx.clone();
        let server = self.conn.server.clone();
        let token = self.conn.token.clone();
        let registry = self.registry.clone();
        registry.begin_start(&job.run_id, private, project_path.clone());
        tokio::spawn(async move {
            let cwd = match run_cwd(cwd, worktree.as_ref(), resumed.is_some()).await {
                Ok(cwd) => cwd,
                Err(e) => {
                    let done = StartDone { run_id: job.run_id.clone(), result: Err(("internal", e)), snapshot: None };
                    if let Err(unsent) = tx.send(done) {
                        finish_orphan_start(&d, &registry, unsent.0).await;
                    }
                    return;
                }
            };
            let (result, snap) = snapshot_and_start(&d, &job, cwd, &server, &token, snapshot).await;
            if let Err(unsent) = tx.send(StartDone { run_id: job.run_id.clone(), result, snapshot: snap }) {
                finish_orphan_start(&d, &registry, unsent.0).await;
            }
        });
    }

    fn cwd_holds_state(&self, run_id: &str, cwd: &std::path::Path, from_transcript: bool) -> bool {
        let canon = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let state = &self.d.paths.state;
        let message = if from_transcript && crate::isolation::inside_state_at_all(&canon, state) {
            format!("The folder of this Claude Code conversation ({}) lies inside the Hive5 Core state directory", canon.display())
        } else {
            match crate::isolation::refuse_state_path(&canon, state, "working directory") {
                Ok(()) => return false,
                Err(e) => e.message,
            }
        };
        self.reject(run_id, "invalid_job", &message);
        true
    }

    fn path_busy(&self, path: &str) -> bool {
        self.runs.runs.values().any(|r| !r.finished && r.project_path.as_deref() == Some(path)) || self.registry.path_busy(path)
    }

    fn was_abandoned(&self, job: &Job) -> bool {
        (self.starting.contains_key(&job.run_id) && !self.runs.runs.contains_key(&job.run_id))
            || self.registry.is_tombstoned(&job.run_id, job.idempotency_key.as_deref())
    }

    pub(super) fn sessions_of_run(&self, run_id: &str) -> Vec<String> {
        self.d
            .all_sessions()
            .into_iter()
            .filter(|s| {
                let st = s.lock();
                st.info.lifecycle != Lifecycle::Exited
                    && st.info.labels.get("hive.source").map(String::as_str) == Some("runner")
                    && st.info.labels.get("hive.runId").map(String::as_str) == Some(run_id)
            })
            .map(|s| s.id.clone())
            .collect()
    }

    pub(super) fn kill_in_background(&self, sid: String, private: bool, path: Option<&str>) {
        let (d, registry) = (self.d.clone(), self.registry.clone());
        let busy = self.registry.hold_path(path);
        let run_id = self.d.get(&sid).ok().and_then(|s| s.lock().info.labels.get("hive.runId").cloned());
        tokio::spawn(async move {
            registry.stop_session(&d, &sid, private).await;
            if let Some(run_id) = run_id {
                d.environments.stop(&run_id).await;
            }
            drop(busy);
        });
    }

    pub(super) fn finish_failed_starts(&mut self) {
        if self.ws_tx.is_none() {
            return;
        }
        let runs = &self.runs.runs;
        for (run_id, code, message) in self.registry.take_failed_starts(|id| runs.contains_key(id)) {
            tracing::info!(run = %run_id, "runner: a run whose start failed under a previous runner is finished");
            self.cleanup_run(&run_id, None, false);
            self.runs.runs.remove(&run_id);
            self.outbox.remove(&run_id);
            self.dirty = true;
            self.update_active();
            self.reject(&run_id, &code, &message);
        }
    }

    fn admit(&self, job: &Job) -> bool {
        let run_id = &job.run_id;
        if self.was_abandoned(job) {
            self.reject(run_id, "duplicate", "This run was abandoned while it was starting");
            return false;
        }
        if let Some(existing) = self.runs.runs.get(run_id) {
            if existing.finished {
                self.reject(run_id, "duplicate", "This run has already been executed on the device");
            } else if !self.starting.contains_key(run_id) {
                self.send(&json!({"t": "run.accepted", "runId": run_id}));
            }
            return false;
        }
        if let Some(key) = job.idempotency_key.as_deref().filter(|k| !k.is_empty()) {
            if self.runs.runs.values().any(|r| r.idempotency_key.as_deref() == Some(key)) {
                self.reject(run_id, "duplicate", "A job with this key has already been accepted");
                return false;
            }
        }
        if job.provider.as_deref().is_some_and(|p| p != "claude" && p != crate::agent::PROVIDER_CODEX) {
            self.reject(run_id, "unsupported", &format!("Provider {} is not supported by Hive5 Core", job.provider.as_deref().unwrap_or("")));
            return false;
        }
        if let Some(why) = crate::runner::sandbox::refused_by_device(&self.d.cfg.isolation, job.permission_mode, job.sandbox.as_ref()) {
            self.reject(run_id, "unsupported", why);
            return false;
        }
        if self.self_update.updating() {
            self.reject(run_id, "busy", "The device is installing a newer hive5-core; the run starts after it");
            return false;
        }
        let active = u32::try_from(self.active_runs()).unwrap_or(u32::MAX);
        if active >= self.cfg.max_runs() {
            self.reject(run_id, "busy", "The device is already running the maximum number of runs");
            return false;
        }
        true
    }

    fn job_dir(&self, job: &Job, mapped: Option<&String>, project_id: Option<&str>, private: bool) -> Result<JobDir, (&'static str, String)> {
        match mapped {
            Some(path) => {
                let p = PathBuf::from(path);
                if !p.is_dir() {
                    return Err((
                        "no_project_mapping",
                        if job.repo.is_some() {
                            format!("The local repository path does not exist: {path}. Fix it in the Hive5 app (Device → Projects)")
                        } else {
                            format!("The local project path does not exist: {path}. Fix it in the Hive5 app (Device → Projects)")
                        },
                    ));
                }
                Ok(JobDir { dir: p, project_path: Some(path.clone()), scratch: None })
            }
            None if job.workspace.as_deref() == Some("none") || project_id.is_none() => {
                let shared_dir = self.d.paths.scratch().join(sanitize_name(&job.agent_id));
                let mut private_scratch = None;
                let dir = match job.private_conversation.as_ref().filter(|_| private) {
                    Some(pc) if !self.resumes_in(job, &shared_dir) => {
                        let own = self.d.paths.scratch().join("private").join(sanitize_name(&pc.channel_id)).join(sanitize_name(&job.agent_id));
                        private_scratch = Some(own.to_string_lossy().into_owned());
                        own
                    }
                    _ => shared_dir,
                };
                if let Err(e) = std::fs::create_dir_all(&dir) {
                    return Err(("internal", format!("Cannot create the working directory: {e}")));
                }
                Ok(JobDir { dir, project_path: None, scratch: private_scratch })
            }
            None => {
                let name = job.project.as_ref().and_then(|p| p.name.clone()).unwrap_or_else(|| project_id.map(str::to_string).unwrap_or_default());
                Err(("no_project_mapping", format!("No local path for project {name}: set it in the Hive5 app (Device → Projects)")))
            }
        }
    }

    fn resumes_in(&self, job: &Job, dir: &std::path::Path) -> bool {
        let Some(id) = job.resume_session_id.as_deref().filter(|id| crate::claude_history::valid_session_id(id)) else {
            return false;
        };
        let Some(root) = crate::claude_history::projects_dir(&self.d.daemon_env) else { return false };
        let Ok(cwd) = crate::claude_history::session_cwd(&root, id) else { return false };
        let canon = |p: &std::path::Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        canon(&cwd) == canon(dir)
    }

    pub(super) fn on_start_done(&mut self, done: StartDone) {
        let held = self.starting.remove(&done.run_id).unwrap_or_default();
        let (entry, hold) = self.registry.finish_start(&done.run_id);
        let was_abandoned = entry.abandoned;
        if let Some(r) = entry.state.filter(|_| was_abandoned) {
            self.runs.runs.insert(done.run_id.clone(), r);
        }
        match done.result {
            Ok((sid, _)) if was_abandoned => {
                tracing::info!(run = %done.run_id, "runner: the run was abandoned while it started; stopping its session");
                if let Some(r) = self.runs.runs.get_mut(&done.run_id) {
                    r.session_id = Some(sid.clone());
                }
                self.cleanup_run(&done.run_id, Some(sid), false);
                self.runs.runs.remove(&done.run_id);
                self.outbox.remove(&done.run_id);
                self.dirty = true;
                self.update_active();
            }
            Ok((sid, sandbox)) => {
                if let Some(r) = self.runs.runs.get_mut(&done.run_id) {
                    r.session_id = Some(sid);
                }
                self.dirty = true;
                self.send(&json!({"t": "run.accepted", "runId": done.run_id, "sandbox": sandbox}));
                if let Some((cwd, s)) = &done.snapshot {
                    self.send(&json!({"t": "run.snapshot", "runId": done.run_id, "cwd": cwd, "commit": s.commit, "head": s.head, "branch": s.branch}));
                }
                for ev in &held {
                    self.on_event(ev);
                }
            }
            Err((code, message)) if !was_abandoned && self.ws_tx.is_none() => {
                tracing::info!(run = %done.run_id, "runner: a start failed while the runner was offline; it is finished after the next hello");
                self.registry.record_failed_start(&done.run_id, code, &message);
            }
            Err((code, message)) => {
                self.cleanup_run(&done.run_id, None, false);
                self.runs.runs.remove(&done.run_id);
                self.outbox.remove(&done.run_id);
                self.dirty = true;
                self.update_active();
                if !was_abandoned {
                    self.reject(&done.run_id, code, &message);
                }
            }
        }
        drop(hold);
    }
}

async fn finish_orphan_start(d: &Arc<Daemon>, registry: &Arc<RunRegistry>, done: StartDone) {
    let (entry, hold) = registry.finish_start(&done.run_id);
    if !entry.abandoned {
        if let Err((code, message)) = done.result {
            registry.record_failed_start(&done.run_id, code, &message);
        }
        return;
    }
    if let Ok((sid, _)) = done.result {
        tracing::info!(run = %done.run_id, "runner: a run abandoned while it started finished starting after its runner stopped; stopping its session");
        registry.stop_session(d, &sid, entry.private).await;
    }
    let state = entry.state.unwrap_or_default();
    if let Some(scratch) = state.scratch.clone().filter(|_| entry.private) {
        registry.hand_over_scratch(&done.run_id, scratch);
    }
    d.environments.stop(&done.run_id).await;
    let downloads = d.paths.downloads().join(sanitize_name(&done.run_id));
    clean_run_files(&downloads, state.worktree.zip(state.project_path), None, &done.run_id).await;
    drop(hold);
}

struct JobDir {
    dir: PathBuf,
    project_path: Option<String>,
    scratch: Option<String>,
}

async fn run_cwd(cwd: PathBuf, worktree: Option<&PathBuf>, resumed: bool) -> Result<PathBuf, String> {
    match worktree {
        Some(wt) if resumed => Ok(wt.clone()),
        Some(wt) => match add_worktree(&cwd, wt).await {
            Ok(()) => Ok(wt.clone()),
            Err(e) => Err(format!("Cannot create a git worktree for a parallel run: {e}")),
        },
        None => Ok(cwd),
    }
}

type Started = Result<(String, String), (&'static str, String)>;

async fn snapshot_and_start(
    d: &Arc<Daemon>,
    job: &Job,
    cwd: PathBuf,
    server: &str,
    token: &str,
    snapshot: bool,
) -> (Started, Option<(String, crate::review_git::StartSnapshot)>) {
    let snap = if snapshot { snapshot_before(&cwd, &job.run_id).await } else { None };
    let snapshot_dir = snap.as_ref().map(|_| cwd.clone());
    let result = start_session_for_job(d, job, cwd, server, token).await;
    if let (Err(_), Some(dir)) = (&result, &snapshot_dir) {
        crate::review_git::forget_start_snapshot(dir, &job.run_id).await;
    }
    (result, snap)
}

async fn snapshot_before(cwd: &std::path::Path, run_id: &str) -> Option<(String, crate::review_git::StartSnapshot)> {
    if !crate::review_git::is_repository(cwd) {
        return None;
    }
    match crate::review_git::start_snapshot(cwd, run_id).await {
        Ok(s) => Some((cwd.to_string_lossy().into_owned(), s)),
        Err(e) => {
            tracing::warn!(error = %e, run = %run_id, "runner: worktree snapshot before the run failed");
            None
        }
    }
}

fn session_idempotency_key(job: &Job) -> String {
    job.idempotency_key.clone().filter(|k| !k.is_empty()).unwrap_or_else(|| job.run_id.clone())
}

async fn start_session_for_job(d: &Arc<Daemon>, job: &Job, cwd: PathBuf, server: &str, token: &str) -> Result<(String, String), (&'static str, String)> {
    let mut attachments = Vec::new();
    if let Some(list) = job.attachments.as_ref().filter(|l| !l.is_empty()) {
        let dir = d.paths.downloads().join(sanitize_name(&job.run_id));
        crate::store::ensure_private_dir(&dir).map_err(|e| ("internal", e.to_string()))?;
        let client = download_client().map_err(|e| ("internal", e.to_string()))?;
        for a in list {
            let path = download(&client, server, token, a, &dir).await.map_err(|e| ("invalid_job", format!("Cannot download attachment {}: {e}", a.name)))?;
            attachments.push(AttachmentInput {
                name: a.name.clone(),
                mime_type: a.mime_type.clone(),
                path: Some(path.to_string_lossy().into_owned()),
                data_base64: None,
            });
        }
    }
    let mut labels = Labels::new();
    labels.insert("hive.runId".into(), job.run_id.clone());
    labels.insert("hive.agentId".into(), job.agent_id.clone());
    labels.insert("hive.orgId".into(), job.org_id.clone());
    labels.insert("hive.userId".into(), job.acting_user_id.clone());
    labels.insert("hive.source".into(), "runner".into());
    let mut mcp = BTreeMap::new();
    if let Some(m) = &job.mcp {
        mcp.insert("hive".to_string(), json!({"type": "http", "url": m.url, "headers": {"Authorization": format!("Bearer {}", m.token)}}));
    }
    let (isolation, notices) =
        planned_isolation(d, job, job.provider.as_deref() == Some(crate::agent::PROVIDER_CODEX)).map_err(|refusal| ("internal", refusal))?;
    let environment = JobEnvironment::prepare(d, job).await;
    let (prompt, system_prompt) = environment.instructions(job);
    let spec = AgentSessionSpec {
        provider: job.provider.clone().filter(|p| p == crate::agent::PROVIDER_CODEX),
        prompt: Some(prompt),
        attachments: Some(attachments),
        system_prompt,
        system_prompt_mode: job.system_prompt_mode,
        model: job.model.clone().filter(|m| !m.is_empty()),
        permission_mode: job.permission_mode,
        mcp_servers: if mcp.is_empty() { None } else { Some(mcp) },
        resume: job.resume_session_id.clone().filter(|r| !r.is_empty()),
        max_turns: job.max_turns,
        recovery_prompt: job.recovery_prompt.clone().filter(|p| !p.trim().is_empty()),
        guards: job.guards.clone(),
        allowed_tools: job_allowed_tools(job),
        ..Default::default()
    };
    let params = SessionStartParams {
        kind: "agent".into(),
        name: None,
        labels: Some(labels),
        cwd: cwd.to_string_lossy().into_owned(),
        env: None,
        isolation: Some(isolation),
        idempotency_key: Some(session_idempotency_key(job)),
        agent: Some(spec),
        terminal: None,
    };
    let extras = StartExtras { notices, skills: job.skills.clone(), app_port: environment.device_port(), ingress: None };
    match d.start_session_with(params, extras).await {
        Ok((s, created)) => {
            if created {
                environment.begin(d, &job.run_id, &s.id, cwd);
            }
            Ok((s.id, s.isolation.sandbox))
        }
        Err(e) => Err(("internal", rpc_message(&e))),
    }
}

pub(super) fn planned_isolation(d: &Daemon, job: &Job, codex: bool) -> Result<(IsolationOptions, Vec<String>), String> {
    isolation_under(d, job.sandbox.as_ref(), job_isolation(job).and_then(|o| o.network), codex)
}

pub(super) fn isolation_under(
    d: &Daemon,
    sandbox: Option<&crate::runner::sandbox::JobSandbox>,
    network: Option<crate::types::NetworkOption>,
    codex: bool,
) -> Result<(IsolationOptions, Vec<String>), String> {
    let roots = d.workspace_roots();
    let home = d.daemon_env.get("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
    let env = crate::runner::sandbox::Env {
        configured: d.cfg.isolation.sandbox,
        required: d.cfg.isolation.required,
        caps: &d.caps,
        home: home.as_deref(),
        roots: &roots,
        state: &d.paths.state,
        codex,
    };
    let (isolation, notices) = crate::runner::sandbox::plan(sandbox, &env)?;
    Ok((IsolationOptions { network, ..isolation }, notices))
}

const JOB_ALLOWED_TOOL_PREFIX: &str = "mcp__hive__";

fn job_allowed_tools(job: &Job) -> Option<Vec<String>> {
    let tools: Vec<String> =
        job.allowed_tools.iter().flatten().filter(|t| t.starts_with(JOB_ALLOWED_TOOL_PREFIX) && t.len() > JOB_ALLOWED_TOOL_PREFIX.len()).cloned().collect();
    (!tools.is_empty()).then_some(tools)
}

fn job_isolation(job: &Job) -> Option<crate::types::IsolationOptions> {
    job.network.clone().map(|n| crate::types::IsolationOptions { network: Some(crate::types::NetworkOption::Policy(n)), ..Default::default() })
}

fn rpc_message(e: &RpcError) -> String {
    e.message.clone()
}

#[cfg(test)]
mod tests {
    use super::{github_slug, job_allowed_tools, job_isolation, mapped_path, origin_url, session_idempotency_key};
    use crate::runner::client::{Job, JobRepo};
    use serde_json::json;
    use std::collections::BTreeMap;

    #[cfg(unix)]
    #[test]
    fn origin_url_skips_a_fifo_a_device_link_and_a_huge_config() {
        let dir = tempfile::tempdir().unwrap();
        let git = dir.path().join(".git");
        std::fs::create_dir_all(&git).unwrap();
        let path = dir.path().to_string_lossy().into_owned();
        std::fs::write(git.join("config"), "[remote \"origin\"]\n\turl = git@github.com:acme/shop.git\n").unwrap();
        assert_eq!(origin_url(&path).as_deref(), Some("git@github.com:acme/shop.git"));
        std::fs::write(git.join("config"), format!("[remote \"origin\"]\n\turl = x\n{}", "#".repeat(70 * 1024))).unwrap();
        assert_eq!(origin_url(&path), None, "a config over 64 KiB is skipped");
        std::fs::remove_file(git.join("config")).unwrap();
        nix::unistd::mkfifo(&git.join("config"), nix::sys::stat::Mode::from_bits_truncate(0o600)).unwrap();
        assert_eq!(origin_url(&path), None, "a FIFO does not block");
        std::fs::remove_file(git.join("config")).unwrap();
        std::os::unix::fs::symlink("/dev/zero", git.join("config")).unwrap();
        assert_eq!(origin_url(&path), None, "a link to a device is not followed");
    }

    fn repo(id: &str, primary: bool) -> JobRepo {
        JobRepo { id: id.into(), project_id: Some("p1".into()), name: Some(format!("Repo {id}")), slug: None, github_repo: None, primary }
    }

    fn mp(
        projects: &BTreeMap<String, String>,
        repos: &BTreeMap<String, String>,
        project_id: Option<&str>,
        repo: Option<&JobRepo>,
    ) -> Result<Option<String>, String> {
        mapped_path(projects, repos, project_id, repo, |_| None)
    }

    #[test]
    fn github_slugs() {
        assert_eq!(github_slug("https://github.com/Acme/Payments.git").as_deref(), Some("acme/payments"));
        assert_eq!(github_slug("git@github.com:acme/payments.git").as_deref(), Some("acme/payments"));
        assert_eq!(github_slug("ssh://git@github.com/acme/payments/").as_deref(), Some("acme/payments"));
        assert_eq!(github_slug("https://gitlab.com/acme/payments.git"), None);
        assert_eq!(github_slug("https://github.com/acme"), None);
    }

    #[test]
    fn primary_fallback_refuses_another_checkout() {
        let projects = BTreeMap::from([("p1".to_string(), "/old".to_string())]);
        let mut primary = repo("r1", true);
        primary.github_repo = Some("acme/payments".into());
        let err = mapped_path(&projects, &BTreeMap::new(), Some("p1"), Some(&primary), |_| Some("git@github.com:acme/gateway.git".into())).unwrap_err();
        assert!(err.contains("acme/gateway") && err.contains("Repo r1"), "{err}");
        let same = mapped_path(&projects, &BTreeMap::new(), Some("p1"), Some(&primary), |_| Some("https://github.com/ACME/payments".into()));
        assert_eq!(same, Ok(Some("/old".into())));
        assert_eq!(mapped_path(&projects, &BTreeMap::new(), Some("p1"), Some(&primary), |_| None), Ok(Some("/old".into())));
        let repos = BTreeMap::from([("r1".to_string(), "/mine".to_string())]);
        assert_eq!(mapped_path(&projects, &repos, Some("p1"), Some(&primary), |_| Some("git@github.com:acme/gateway.git".into())), Ok(Some("/mine".into())));
    }

    #[test]
    fn repo_paths_with_project_fallback() {
        let projects = BTreeMap::from([("p1".to_string(), "/old".to_string())]);
        let repos = BTreeMap::from([("r2".to_string(), "/payments".to_string())]);
        assert_eq!(mp(&projects, &repos, Some("p1"), Some(&repo("r2", false))), Ok(Some("/payments".into())));
        assert_eq!(mp(&projects, &repos, Some("p1"), Some(&repo("r1", true))), Ok(Some("/old".into())));
        assert_eq!(mp(&projects, &repos, None, Some(&repo("r1", true))), Ok(Some("/old".into())), "the repository names its project");
        let err = mp(&projects, &repos, Some("p1"), Some(&repo("r3", false))).unwrap_err();
        assert!(err.contains("Repo r3"), "{err}");
        assert!(mp(&BTreeMap::new(), &repos, Some("p1"), Some(&repo("r1", true))).is_err());
        assert_eq!(mp(&projects, &repos, Some("p1"), None), Ok(Some("/old".into())));
        assert_eq!(mp(&projects, &repos, Some("p9"), None), Ok(None));
        assert_eq!(mp(&projects, &repos, None, None), Ok(None));
    }

    #[test]
    fn job_network_becomes_the_session_network() {
        use crate::types::{NetworkMode, NetworkOption};
        let base = json!({"runId": "r", "agentId": "a", "orgId": "o", "actingUserId": "u", "prompt": "p"});
        let job: Job = serde_json::from_value(base.clone()).unwrap();
        assert!(job_isolation(&job).is_none(), "no network field: the daemon default, as before");
        let mut with = base;
        with["network"] = json!({"mode": "proxy", "allow": ["hive.example.com", "*.corp.example"], "includeDefaults": false});
        let job: Job = serde_json::from_value(with).unwrap();
        let iso = job_isolation(&job).unwrap();
        let Some(NetworkOption::Policy(p)) = iso.network else { panic!("a policy object") };
        assert_eq!(p.mode, NetworkMode::Proxy);
        assert_eq!(p.allow.as_deref(), Some(&["hive.example.com".to_string(), "*.corp.example".to_string()][..]));
        assert_eq!(p.include_defaults, Some(false));
        assert_eq!(p.mcp_origins, None);
        assert!(iso.sandbox.is_none() && iso.run_as_key.is_none() && iso.required.is_none(), "only the network changes");
        let mut pinned = json!({"runId": "r", "agentId": "a", "orgId": "o", "actingUserId": "u", "prompt": "p"});
        pinned["network"] = json!({"mode": "proxy", "includeDefaults": true, "mcpOrigins": ["https://hive.example-c.ts.net"]});
        let job: Job = serde_json::from_value(pinned).unwrap();
        let Some(NetworkOption::Policy(p)) = job_isolation(&job).unwrap().network else { panic!("a policy object") };
        assert_eq!(p.mcp_origins.as_deref(), Some(&["https://hive.example-c.ts.net".to_string()][..]));
    }

    #[test]
    fn job_allowed_tools_let_read_only_hive_tools_through_in_read_only_mode() {
        use crate::agent::policy::{decide, Decision};
        use crate::types::PermissionMode;
        let base = json!({"runId": "r", "agentId": "a", "orgId": "o", "actingUserId": "u", "prompt": "p", "permissionMode": "read_only"});
        let older: Job = serde_json::from_value(base.clone()).unwrap();
        assert_eq!(job_allowed_tools(&older), None, "a job without allowedTools: as before");
        assert_eq!(decide(PermissionMode::ReadOnly, "mcp__hive__search_code", &[]), Decision::Deny);
        let mut with = base;
        with["allowedTools"] = json!(["mcp__hive__search_code", "mcp__hive__read_code", "Bash", "mcp__other__x", "mcp__hive__"]);
        let job: Job = serde_json::from_value(with).unwrap();
        assert_eq!(job.permission_mode, PermissionMode::ReadOnly);
        let allowed = job_allowed_tools(&job).unwrap();
        assert_eq!(allowed, vec!["mcp__hive__search_code".to_string(), "mcp__hive__read_code".to_string()], "only Hive tools");
        assert_eq!(decide(job.permission_mode, "mcp__hive__search_code", &allowed), Decision::Allow);
        assert_eq!(decide(job.permission_mode, "mcp__hive__read_code", &allowed), Decision::Allow);
        assert_eq!(decide(job.permission_mode, "mcp__hive__create_task", &allowed), Decision::Deny);
        assert_eq!(decide(job.permission_mode, "Bash", &allowed), Decision::Deny);
        assert_eq!(decide(job.permission_mode, "Write", &allowed), Decision::Deny);
        assert_eq!(decide(job.permission_mode, "mcp__other__x", &allowed), Decision::Deny);
    }

    #[test]
    fn a_continued_run_gets_a_new_session() {
        let base = json!({"runId": "r", "agentId": "a", "orgId": "o", "actingUserId": "u", "prompt": "p"});
        let job: Job = serde_json::from_value(base.clone()).unwrap();
        assert_eq!(session_idempotency_key(&job), "r", "without an execution key: the run id, as before");
        let mut first = base.clone();
        first["idempotencyKey"] = json!("r");
        let mut continued = base;
        continued["idempotencyKey"] = json!("r:mx7b7zcl");
        let first: Job = serde_json::from_value(first).unwrap();
        let continued: Job = serde_json::from_value(continued).unwrap();
        assert_eq!(session_idempotency_key(&first), "r");
        assert_eq!(session_idempotency_key(&continued), "r:mx7b7zcl", "the continuation must not get the first session back");
    }
}
