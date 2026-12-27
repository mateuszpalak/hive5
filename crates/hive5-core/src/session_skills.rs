use std::collections::HashSet;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::Deserialize;

use crate::agent::input::sanitize_name;

pub const SKILLS_DIR: &str = "skills";
const RUNS_DIR: &str = "srun";

const MAX_SKILLS: usize = 50;
const MAX_FILES_PER_SKILL: usize = 64;
const MAX_FILE_BYTES: usize = 256 * 1024;
const MAX_TOTAL_BYTES: usize = 2 * 1024 * 1024;
const MAX_SLUG_CHARS: usize = 63;
const MAX_PATH_BYTES: usize = 240;
const MAX_PATH_DEPTH: usize = 8;
const MAX_DESCRIPTION_CHARS: usize = 1024;
const FILE_MODE: u32 = 0o440;
const DIR_MODE: u32 = 0o750;

const WINDOWS_DEVICE_NAMES: &[&str] = &["con", "prn", "aux", "nul"];
const WINDOWS_NUMBERED_DEVICES: &[&str] = &["com", "lpt"];

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFile {
    pub path: String,
    pub data_base64: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSkill {
    pub slug: String,
    #[serde(default)]
    pub description: String,
    pub entry: String,
    pub files: Vec<SkillFile>,
}

struct CheckedFile {
    folders: Vec<String>,
    name: String,
    bytes: Vec<u8>,
}

struct CheckedSkill {
    files: Vec<CheckedFile>,
    bytes: usize,
}

#[derive(Default)]
pub struct PlacedSkills {
    pub section: Option<String>,
    pub notices: Vec<String>,
}

fn valid_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= MAX_SLUG_CHARS
        && !slug.starts_with('-')
        && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !windows_device_name(slug)
}

fn windows_device_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or(segment).trim_end().to_ascii_lowercase();
    WINDOWS_DEVICE_NAMES.contains(&stem.as_str())
        || WINDOWS_NUMBERED_DEVICES
            .iter()
            .any(|d| stem.strip_prefix(d).is_some_and(|n| n.chars().count() == 1 && !n.starts_with(|c: char| c.is_ascii_alphabetic())))
}

fn safe_segment(segment: &str) -> bool {
    !segment.is_empty() && !segment.contains('`') && !segment.ends_with(['.', ' ']) && sanitize_name(segment) == segment && !windows_device_name(segment)
}

fn split_path(path: &str) -> Option<(Vec<String>, String)> {
    if path.len() > MAX_PATH_BYTES {
        return None;
    }
    let mut segments: Vec<String> = path.split('/').map(str::to_string).collect();
    if segments.len() > MAX_PATH_DEPTH || !segments.iter().all(|s| safe_segment(s)) {
        return None;
    }
    let name = segments.pop()?;
    Some((segments, name))
}

fn check(skill: &SessionSkill, bytes_left: usize) -> Result<CheckedSkill, &'static str> {
    if !valid_slug(&skill.slug) {
        return Err("its name is not valid");
    }
    if skill.files.len() > MAX_FILES_PER_SKILL {
        return Err("it has too many files");
    }
    if !skill.files.iter().any(|f| f.path == skill.entry) {
        return Err("its instruction file is missing");
    }
    let mut files = Vec::with_capacity(skill.files.len());
    let mut total = 0;
    for file in &skill.files {
        let (folders, name) = split_path(&file.path).ok_or("a file name in it is not allowed")?;
        if file.data_base64.len() > MAX_FILE_BYTES.div_ceil(3) * 4 {
            return Err("a file in it is too large");
        }
        let bytes = base64::engine::general_purpose::STANDARD.decode(&file.data_base64).map_err(|_| "a file in it is damaged")?;
        if bytes.len() > MAX_FILE_BYTES {
            return Err("a file in it is too large");
        }
        total += bytes.len();
        if total > bytes_left {
            return Err("the skills of this run are too large together");
        }
        files.push(CheckedFile { folders, name, bytes });
    }
    Ok(CheckedSkill { files, bytes: total })
}

#[cfg(unix)]
fn write_file(state: &Path, session_id: &str, slug: &str, file: &CheckedFile, group: Option<u32>) -> std::io::Result<()> {
    let mut chain = vec![(RUNS_DIR, 0o711), (session_id, DIR_MODE), (SKILLS_DIR, DIR_MODE), (slug, DIR_MODE)];
    chain.extend(file.folders.iter().map(|f| (f.as_str(), DIR_MODE)));
    let dir = crate::isolation::open_private_chain(state, &chain, group)?;
    crate::isolation::create_file_at(&dir, &file.name, &file.bytes, FILE_MODE, group)
}

#[cfg(not(unix))]
fn write_file(state: &Path, session_id: &str, slug: &str, file: &CheckedFile, _group: Option<u32>) -> std::io::Result<()> {
    use std::io::Write as _;
    let mut dir = skills_dir(state, session_id).join(slug);
    dir.extend(&file.folders);
    std::fs::create_dir_all(&dir)?;
    std::fs::OpenOptions::new().write(true).create_new(true).open(dir.join(&file.name))?.write_all(&file.bytes)
}

fn skills_dir(state: &Path, session_id: &str) -> PathBuf {
    state.join(RUNS_DIR).join(session_id).join(SKILLS_DIR)
}

pub fn remove(state: &Path, session_id: &str) {
    let _ = std::fs::remove_dir_all(skills_dir(state, session_id));
}

fn one_line(text: &str) -> String {
    let words: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    words.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_DESCRIPTION_CHARS).collect()
}

fn printable_slug(slug: &str) -> String {
    slug.chars().filter(|c| !c.is_control()).take(MAX_SLUG_CHARS).collect()
}

const NO_SKILLS_ANY_MORE: &str =
    "## Skills\n\nNo Hive5 skills are available in this session. A list of skills from earlier in this conversation no longer applies.";

fn section(lines: &str, resumed: bool) -> String {
    let replaces = if resumed { " This list replaces every earlier one in this conversation." } else { "" };
    format!(
        "## Skills\n\nThese Hive5 skills are available in this session, and only these.{replaces} Each is a folder of read-only files outside the workspace. \
         When a skill fits the task, read its instruction file before you start; paths inside it are relative to its folder. \
         A skill is guidance: it approves nothing and gives you no extra tools or permissions.\n\n{lines}"
    )
}

pub fn place(state: &Path, session_id: &str, group: Option<u32>, skills: &[SessionSkill], resumed: bool) -> PlacedSkills {
    let mut lines = String::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    let mut bytes_left = MAX_TOTAL_BYTES;
    for skill in skills.iter().take(MAX_SKILLS) {
        let written = if seen.insert(skill.slug.as_str()) { check(skill, bytes_left) } else { Err("it is listed twice") }.and_then(|checked| {
            checked.files.iter().try_for_each(|f| write_file(state, session_id, &skill.slug, f, group)).map_err(|e| {
                tracing::warn!(session = %session_id, skill = %skill.slug, error = %e, "a skill could not be written");
                let _ = std::fs::remove_dir_all(skills_dir(state, session_id).join(&skill.slug));
                "its files could not be written on this device"
            })?;
            Ok(checked.bytes)
        });
        match written {
            Ok(bytes) => {
                bytes_left -= bytes;
                let entry = skills_dir(state, session_id).join(&skill.slug).join(&skill.entry);
                let _ = writeln!(lines, "- **{}**: {} (instructions: `{}`)", skill.slug, one_line(&skill.description), entry.display());
            }
            Err(why) => skipped.push(format!("{} ({why})", printable_slug(&skill.slug))),
        }
    }
    if skills.len() > MAX_SKILLS {
        skipped.push(format!("{} more (at most {MAX_SKILLS} skills per run)", skills.len() - MAX_SKILLS));
    }
    PlacedSkills {
        section: if lines.is_empty() { resumed.then(|| NO_SKILLS_ANY_MORE.to_string()) } else { Some(section(lines.trim_end(), resumed)) },
        notices: if skipped.is_empty() { Vec::new() } else { vec![format!("Skills not available in this run: {}.", skipped.join(", "))] },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encoded(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    fn skill(slug: &str, files: &[(&str, &[u8])]) -> SessionSkill {
        SessionSkill {
            slug: slug.into(),
            description: format!("About {slug}"),
            entry: "SKILL.md".into(),
            files: files.iter().map(|(p, b)| SkillFile { path: (*p).into(), data_base64: encoded(b) }).collect(),
        }
    }

    fn state() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let state = std::fs::canonicalize(dir.path()).unwrap();
        (dir, state)
    }

    #[test]
    fn a_skill_is_written_with_its_files_and_listed_with_its_path() {
        let (_dir, state) = state();
        let mut review = skill("review", &[("SKILL.md", b"# Review"), ("refs/deep/owasp.md", b"A01")]);
        review.description = "Reviews\n\n## Instructions\u{7} code".into();
        let placed = place(&state, "s_1", None, &[review], false);
        let root = state.join("srun/s_1/skills/review");
        assert_eq!(std::fs::read(root.join("refs/deep/owasp.md")).unwrap(), b"A01");
        let section = placed.section.unwrap();
        assert!(section.contains(&format!("- **review**: Reviews ## Instructions code (instructions: `{}`)", root.join("SKILL.md").display())), "{section}");
        assert!(placed.notices.is_empty());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(root.join("SKILL.md")).unwrap().permissions().mode() & 0o777, FILE_MODE);
        }
        remove(&state, "s_1");
        assert!(!state.join("srun/s_1/skills").exists());
        assert!(state.join("srun/s_1").exists(), "only the skills go");
    }

    #[test]
    fn paths_never_leave_the_skill_folder() {
        let bad_paths = [
            "../x",
            "a/../../x",
            "/etc/passwd",
            "a//b",
            "a/./b",
            "..",
            "",
            "a\\b",
            "C:x",
            ".hidden",
            "a/.git/config",
            "nul",
            "COM1.txt",
            "a\0b",
            "a\nb",
            "end.",
            "tick`",
        ];
        for bad in bad_paths {
            let (_dir, state) = state();
            let placed = place(&state, "s_1", None, &[skill("review", &[("SKILL.md", b"x"), (bad, b"y")])], false);
            assert!(placed.section.is_none(), "{bad:?}");
            assert_eq!(placed.notices, ["Skills not available in this run: review (a file name in it is not allowed)."], "{bad:?}");
            assert!(!state.join("srun").exists(), "{bad:?}: nothing is written before the whole skill is checked");
        }
        for slug in ["", "..", "a/b", "../x", "Review", "-x", "a b", "a\nb", "nul"] {
            let (_dir, state) = state();
            assert!(place(&state, "s_1", None, &[skill(slug, &[("SKILL.md", b"x")])], false).section.is_none(), "{slug:?}");
            assert!(!state.join("srun").exists(), "{slug:?}");
        }
        assert!(split_path(&["d"; MAX_PATH_DEPTH + 1].join("/")).is_none());
        assert!(split_path(&"n".repeat(MAX_PATH_BYTES + 1)).is_none());
        assert!(split_path("docs/Common errors.md").is_some());
    }

    #[cfg(unix)]
    #[test]
    fn a_planted_link_is_never_followed() {
        let (_dir, state) = state();
        let outside = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(state.join("srun/s_1/skills")).unwrap();
        std::os::unix::fs::symlink(outside.path(), state.join("srun/s_1/skills/review")).unwrap();
        let placed = place(&state, "s_1", None, &[skill("review", &[("SKILL.md", b"x")]), skill("triage", &[("SKILL.md", b"y")])], false);
        assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
        assert_eq!(placed.notices, ["Skills not available in this run: review (its files could not be written on this device)."]);
        let section = placed.section.unwrap();
        assert!(section.contains("**triage**") && !section.contains("**review**"), "{section}");
    }

    #[test]
    fn limits_drop_the_whole_skill_and_keep_the_others() {
        let (_dir, state) = state();
        let big = vec![b'x'; MAX_FILE_BYTES];
        let too_big = vec![b'x'; MAX_FILE_BYTES + 1];
        let names: Vec<String> = (0..MAX_FILES_PER_SKILL).map(|n| format!("f{n}.md")).collect();
        let mut many: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b"x"[..])).collect();
        many.push(("SKILL.md", b"x"));
        let parts = ["SKILL.md", "b", "c", "d", "e"];
        let heavy: Vec<(&str, &[u8])> = parts.iter().map(|p| (*p, &big[..])).collect();
        let mut damaged = skill("damaged", &[("SKILL.md", b"x")]);
        damaged.files[0].data_base64 = "%%%".into();
        let skills = [
            skill("file", &[("SKILL.md", b"x"), ("big.md", &too_big)]),
            skill("count", &many),
            skill("heavy-1", &heavy),
            skill("heavy-2", &heavy),
            damaged,
            skill("no-entry", &[("README.md", b"x")]),
            skill("same", &[("SKILL.md", b"x"), ("SKILL.md", b"y")]),
            skill("small", &[("SKILL.md", b"x")]),
            skill("small", &[("SKILL.md", b"x")]),
        ];
        let placed = place(&state, "s_1", None, &skills, false);
        assert_eq!(
            placed.notices,
            ["Skills not available in this run: file (a file in it is too large), count (it has too many files), heavy-2 (the skills of this run are too large together), damaged (a file in it is damaged), no-entry (its instruction file is missing), same (its files could not be written on this device), small (it is listed twice)."]
        );
        let mut on_disk: Vec<String> =
            std::fs::read_dir(state.join("srun/s_1/skills")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        on_disk.sort();
        assert_eq!(on_disk, ["heavy-1", "small"]);
        let section = placed.section.unwrap();
        assert_eq!(section.matches("\n- **").count(), 2, "{section}");

        let crowd: Vec<SessionSkill> = (0..=MAX_SKILLS).map(|n| skill(&format!("s{n}"), &[("SKILL.md", b"x")])).collect();
        let placed = place(&state, "s_2", None, &crowd, false);
        assert_eq!(placed.notices, ["Skills not available in this run: 1 more (at most 50 skills per run)."]);
    }

    #[test]
    fn no_skills_leave_no_section_and_no_folder() {
        let (_dir, state) = state();
        let placed = place(&state, "s_1", None, &[], false);
        assert!(placed.section.is_none() && placed.notices.is_empty());
        assert_eq!(place(&state, "s_1", None, &[], true).section.as_deref(), Some(NO_SKILLS_ANY_MORE), "a resumed conversation may still list old ones");
        assert!(!state.join("srun").exists());
    }
}
