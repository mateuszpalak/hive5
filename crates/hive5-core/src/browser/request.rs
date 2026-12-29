use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const TOTAL_TIMEOUT: Duration = Duration::from_secs(120);
pub const MAX_STEPS: usize = 40;
pub const MAX_SCREENSHOTS: usize = 4;
pub const MAX_WAIT_MS: u64 = 10_000;
const MAX_ADDRESS: usize = 2000;
const MAX_TARGET: usize = 300;
const MAX_TEXT: usize = 5000;
const MAX_NAME: usize = 80;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Viewport {
    Desktop,
    Phone,
}

pub struct Screen {
    pub width: u32,
    pub height: u32,
    pub scale: u32,
    pub touch: bool,
}

impl Viewport {
    pub fn screen(self) -> Screen {
        match self {
            Self::Desktop => Screen { width: 1280, height: 800, scale: 1, touch: false },
            Self::Phone => Screen { width: 390, height: 844, scale: 2, touch: true },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "do", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum Step {
    Open {
        path: String,
    },
    Click {
        target: String,
    },
    Type {
        target: String,
        text: String,
    },
    Press {
        key: Key,
    },
    Wait {
        #[serde(default)]
        ms: Option<u64>,
        #[serde(default)]
        text: Option<String>,
    },
    Screenshot {
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        full_page: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum Key {
    Enter,
    Tab,
    Escape,
    Backspace,
    Delete,
    ArrowUp,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    Home,
    End,
    PageUp,
    PageDown,
    Space,
}

pub struct KeyStroke {
    pub key: &'static str,
    pub code: &'static str,
    pub virtual_key: u32,
    pub text: Option<&'static str>,
}

impl Key {
    pub fn stroke(self) -> KeyStroke {
        let plain = |name, virtual_key| KeyStroke { key: name, code: name, virtual_key, text: None };
        match self {
            Self::Enter => KeyStroke { text: Some("\r"), ..plain("Enter", 13) },
            Self::Space => KeyStroke { key: " ", code: "Space", virtual_key: 32, text: Some(" ") },
            Self::Tab => plain("Tab", 9),
            Self::Escape => plain("Escape", 27),
            Self::Backspace => plain("Backspace", 8),
            Self::Delete => plain("Delete", 46),
            Self::ArrowUp => plain("ArrowUp", 38),
            Self::ArrowDown => plain("ArrowDown", 40),
            Self::ArrowLeft => plain("ArrowLeft", 37),
            Self::ArrowRight => plain("ArrowRight", 39),
            Self::Home => plain("Home", 36),
            Self::End => plain("End", 35),
            Self::PageUp => plain("PageUp", 33),
            Self::PageDown => plain("PageDown", 34),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct CheckRequest {
    pub steps: Vec<Step>,
    pub viewports: Vec<Viewport>,
    #[serde(default)]
    pub record: bool,
}

impl CheckRequest {
    pub fn validate(&self) -> Result<(), String> {
        if self.steps.is_empty() || self.steps.len() > MAX_STEPS {
            return Err(format!("A check has 1 to {MAX_STEPS} steps"));
        }
        if !matches!(self.steps[0], Step::Open { .. }) {
            return Err("The first step opens a page".into());
        }
        if self.viewports.is_empty() || self.viewports.len() > 2 || (self.viewports.len() == 2 && self.viewports[0] == self.viewports[1]) {
            return Err("Choose desktop, phone or both".into());
        }
        if self.steps.iter().filter(|s| matches!(s, Step::Screenshot { .. })).count() > MAX_SCREENSHOTS {
            return Err(format!("A check takes at most {MAX_SCREENSHOTS} screenshots per screen size"));
        }
        self.steps.iter().try_for_each(Step::validate)
    }
}

impl Step {
    fn validate(&self) -> Result<(), String> {
        let within = |value: &str, max: usize, what: &str| {
            let length = value.chars().count();
            if length == 0 || length > max {
                Err(format!("{what} has 1 to {max} characters"))
            } else {
                Ok(())
            }
        };
        match self {
            Self::Open { path } => within(path, MAX_ADDRESS, "The path"),
            Self::Click { target } => within(target, MAX_TARGET, "The target"),
            Self::Type { target, text } => {
                within(target, MAX_TARGET, "The target")?;
                if text.chars().count() > MAX_TEXT {
                    return Err(format!("The text has at most {MAX_TEXT} characters"));
                }
                Ok(())
            }
            Self::Wait { ms: None, text: None } => Err("A wait needs a time or a text".into()),
            Self::Wait { ms: Some(ms), .. } if *ms > MAX_WAIT_MS => Err(format!("A wait takes at most {MAX_WAIT_MS} ms")),
            Self::Wait { text: Some(text), .. } => within(text, MAX_TARGET, "The text to wait for"),
            Self::Screenshot { name: Some(name), .. } => within(name, MAX_NAME, "The name"),
            Self::Press { .. } | Self::Wait { .. } | Self::Screenshot { .. } => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(steps: &serde_json::Value, viewports: &serde_json::Value) -> Result<CheckRequest, String> {
        let r: CheckRequest = serde_json::from_value(json!({"steps": steps, "viewports": viewports})).map_err(|e| e.to_string())?;
        r.validate().map(|()| r)
    }

    #[test]
    fn a_full_script_is_read() {
        let r = request(
            &json!([
                {"do": "open", "path": "/"},
                {"do": "type", "target": "Name", "text": "Ala"},
                {"do": "press", "key": "Enter"},
                {"do": "wait", "text": "Saved"},
                {"do": "screenshot", "name": "saved", "fullPage": true},
            ]),
            &json!(["desktop", "phone"]),
        )
        .unwrap();
        assert_eq!(r.steps[4], Step::Screenshot { name: Some("saved".into()), full_page: true });
    }

    #[test]
    fn out_of_bounds_scripts_are_refused() {
        let open = json!({"do": "open", "path": "/"});
        let shot = json!({"do": "screenshot"});
        for (steps, viewports) in [
            (json!([]), json!(["desktop"])),
            (json!([shot]), json!(["desktop"])),
            (json!([open]), json!([])),
            (json!([open]), json!(["phone", "phone"])),
            (json!([open, shot, shot, shot, shot, shot]), json!(["desktop"])),
            (json!([open, {"do": "wait"}]), json!(["desktop"])),
            (json!([open, {"do": "wait", "ms": 60_000}]), json!(["desktop"])),
            (json!([open, {"do": "press", "key": "F12"}]), json!(["desktop"])),
            (json!([open, {"do": "evaluate", "script": "1"}]), json!(["desktop"])),
            (json!(vec![open; MAX_STEPS + 1]), json!(["desktop"])),
        ] {
            assert!(request(&steps, &viewports).is_err(), "{steps}");
        }
    }
}
