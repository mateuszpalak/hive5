use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use specta::Type;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum AppLocale {
    #[default]
    En,
    Pl,
}

impl AppLocale {
    pub fn strings(self) -> &'static Strings {
        match self {
            Self::En => &EN,
            Self::Pl => &PL,
        }
    }
}

pub struct Strings {
    pub tray_show: &'static str,
    pub tray_quit: &'static str,
    pub pick_folder: &'static str,
    pub menu_about: &'static str,
    pub menu_settings: &'static str,
    pub menu_services: &'static str,
    pub menu_hide: &'static str,
    pub menu_hide_others: &'static str,
    pub menu_show_all: &'static str,
    pub menu_quit: &'static str,
    pub menu_file: &'static str,
    pub menu_close_window: &'static str,
    pub menu_edit: &'static str,
    pub menu_undo: &'static str,
    pub menu_redo: &'static str,
    pub menu_cut: &'static str,
    pub menu_copy: &'static str,
    pub menu_paste: &'static str,
    pub menu_select_all: &'static str,
    pub menu_view: &'static str,
    pub menu_fullscreen: &'static str,
    pub menu_window: &'static str,
    pub menu_minimize: &'static str,
    pub menu_zoom: &'static str,
    pub menu_help: &'static str,
    pub confirm_cancel: &'static str,
    pub confirm_declined: &'static str,
    terminal: Confirm<1>,
    runner_server: Confirm<1>,
    ssh_key: Confirm<2>,
    ssh_host: Confirm<1>,
    unread: fn(u32) -> String,
}

struct Confirm<const N: usize> {
    title: &'static str,
    accept: &'static str,
    message: fn([&str; N]) -> String,
}

#[cfg_attr(mobile, allow(dead_code))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfirmText {
    pub title: &'static str,
    pub accept: &'static str,
    pub message: String,
}

impl<const N: usize> Confirm<N> {
    fn text(&self, args: [&str; N]) -> ConfirmText {
        ConfirmText { title: self.title, accept: self.accept, message: (self.message)(args) }
    }
}

#[cfg_attr(mobile, allow(dead_code))]
impl Strings {
    pub fn terminal(&self, folder: &str) -> ConfirmText {
        self.terminal.text([folder])
    }

    pub fn runner_server(&self, server: &str) -> ConfirmText {
        self.runner_server.text([server])
    }

    pub fn ssh_key(&self, host: &str, fingerprint: &str) -> ConfirmText {
        self.ssh_key.text([host, fingerprint])
    }

    pub fn ssh_host(&self, host: &str) -> ConfirmText {
        self.ssh_host.text([host])
    }

    pub fn tooltip(&self, unread: u32) -> String {
        if unread == 0 {
            APP_NAME.to_string()
        } else {
            (self.unread)(unread)
        }
    }
}

const APP_NAME: &str = "Hive5";

static EN: Strings = Strings {
    tray_show: "Show Hive5",
    tray_quit: "Quit",
    pick_folder: "Choose a folder",
    menu_about: "About Hive5",
    menu_settings: "Settings…",
    menu_services: "Services",
    menu_hide: "Hide Hive5",
    menu_hide_others: "Hide Others",
    menu_show_all: "Show All",
    menu_quit: "Quit Hive5",
    menu_file: "File",
    menu_close_window: "Close Window",
    menu_edit: "Edit",
    menu_undo: "Undo",
    menu_redo: "Redo",
    menu_cut: "Cut",
    menu_copy: "Copy",
    menu_paste: "Paste",
    menu_select_all: "Select All",
    menu_view: "View",
    menu_fullscreen: "Enter Full Screen",
    menu_window: "Window",
    menu_minimize: "Minimize",
    menu_zoom: "Zoom",
    menu_help: "Help",
    confirm_cancel: "Cancel",
    confirm_declined: "Not allowed: you chose Cancel in the confirmation window",
    terminal: Confirm {
        title: "Open a terminal?",
        accept: "Open terminal",
        message: |[folder]| format!("Hive5 wants to use a terminal in this folder. Commands typed there run with your rights on this computer.\n\n{folder}"),
    },
    runner_server: Confirm {
        title: "Connect this computer to a server?",
        accept: "Connect",
        message: |[server]| format!("Agents sent by this Hive5 server will run on this computer with your rights.\n\n{server}"),
    },
    ssh_key: Confirm {
        title: "Trust this SSH host?",
        accept: "Trust",
        message: |[host, fingerprint]| {
            format!("Hive5 will connect to this host with your SSH keys. Trust it only when the fingerprint is the one your provider shows.\n\n{host}\n{fingerprint}")
        },
    },
    ssh_host: Confirm {
        title: "Connect over SSH?",
        accept: "Connect",
        message: |[host]| format!("Hive5 will run commands on this host with your SSH keys. An installation runs as root.\n\n{host}"),
    },
    unread: |n| format!("Hive5: {n} unread"),
};

static PL: Strings = Strings {
    tray_show: "Pokaż Hive5",
    tray_quit: "Zakończ",
    pick_folder: "Wybierz folder",
    menu_about: "O aplikacji Hive5",
    menu_settings: "Ustawienia…",
    menu_services: "Usługi",
    menu_hide: "Ukryj Hive5",
    menu_hide_others: "Ukryj pozostałe",
    menu_show_all: "Pokaż wszystkie",
    menu_quit: "Zakończ Hive5",
    menu_file: "Plik",
    menu_close_window: "Zamknij okno",
    menu_edit: "Edycja",
    menu_undo: "Cofnij",
    menu_redo: "Przywróć",
    menu_cut: "Wytnij",
    menu_copy: "Kopiuj",
    menu_paste: "Wklej",
    menu_select_all: "Zaznacz wszystko",
    menu_view: "Widok",
    menu_fullscreen: "Włącz pełny ekran",
    menu_window: "Okno",
    menu_minimize: "Minimalizuj",
    menu_zoom: "Powiększ",
    menu_help: "Pomoc",
    confirm_cancel: "Anuluj",
    confirm_declined: "Brak zgody: w oknie potwierdzenia wybrano Anuluj",
    terminal: Confirm {
        title: "Otworzyć terminal?",
        accept: "Otwórz terminal",
        message: |[folder]| {
            format!("Hive5 chce użyć terminala w tym folderze. Wpisane tam polecenia działają na tym komputerze z Twoimi uprawnieniami.\n\n{folder}")
        },
    },
    runner_server: Confirm {
        title: "Połączyć ten komputer z serwerem?",
        accept: "Połącz",
        message: |[server]| format!("Agenty wysłane przez ten serwer Hive5 będą działać na tym komputerze z Twoimi uprawnieniami.\n\n{server}"),
    },
    ssh_key: Confirm {
        title: "Zaufać temu hostowi SSH?",
        accept: "Zaufaj",
        message: |[host, fingerprint]| {
            format!("Hive5 połączy się z tym hostem Twoimi kluczami SSH. Zaufaj mu tylko wtedy, gdy odcisk klucza jest taki sam jak u dostawcy.\n\n{host}\n{fingerprint}")
        },
    },
    ssh_host: Confirm {
        title: "Połączyć przez SSH?",
        accept: "Połącz",
        message: |[host]| format!("Hive5 uruchomi polecenia na tym hoście, używając Twoich kluczy SSH. Instalacja działa jako root.\n\n{host}"),
    },
    unread: |n| format!("Hive5: {n} {}", polish_plural(n, "nieprzeczytana", "nieprzeczytane", "nieprzeczytanych")),
};

fn polish_plural(n: u32, one: &'static str, few: &'static str, many: &'static str) -> &'static str {
    if n == 1 {
        return one;
    }
    let (units, tens) = (n % 10, n % 100);
    if (2..=4).contains(&units) && !(12..=14).contains(&tens) {
        few
    } else {
        many
    }
}

#[derive(Debug, Default)]
pub struct ShellLocale {
    locale: Mutex<AppLocale>,
    unread: AtomicU32,
}

impl ShellLocale {
    pub fn get(&self) -> AppLocale {
        self.locale.lock().map(|l| *l).unwrap_or_default()
    }

    pub fn set(&self, locale: AppLocale) -> bool {
        match self.locale.lock() {
            Ok(mut current) => std::mem::replace(&mut *current, locale) != locale,
            Err(_) => false,
        }
    }

    pub fn strings(&self) -> &'static Strings {
        self.get().strings()
    }

    pub fn unread(&self) -> u32 {
        self.unread.load(Ordering::Relaxed)
    }

    pub fn set_unread(&self, count: u32) {
        self.unread.store(count, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locales_are_lowercase_on_the_wire() {
        assert_eq!(serde_json::from_str::<AppLocale>("\"en\"").unwrap(), AppLocale::En);
        assert_eq!(serde_json::from_str::<AppLocale>("\"pl\"").unwrap(), AppLocale::Pl);
        assert!(serde_json::from_str::<AppLocale>("\"system\"").is_err());
        assert!(serde_json::from_str::<AppLocale>("\"de\"").is_err());
    }

    #[test]
    fn english_is_the_default_until_the_web_app_reports() {
        let state = ShellLocale::default();
        assert_eq!(state.get(), AppLocale::En);
        assert_eq!(state.strings().tray_show, "Show Hive5");
        assert!(state.set(AppLocale::Pl));
        assert!(!state.set(AppLocale::Pl), "the same language again is not a change");
        assert_eq!(state.strings().tray_quit, "Zakończ");
        assert!(state.set(AppLocale::En));
    }

    #[test]
    fn unread_tooltip_in_both_languages() {
        let (en, pl) = (AppLocale::En.strings(), AppLocale::Pl.strings());
        assert_eq!(en.tooltip(0), "Hive5");
        assert_eq!(en.tooltip(1), "Hive5: 1 unread");
        assert_eq!(en.tooltip(7), "Hive5: 7 unread");
        assert_eq!(pl.tooltip(0), "Hive5");
        assert_eq!(pl.tooltip(1), "Hive5: 1 nieprzeczytana");
        assert_eq!(pl.tooltip(3), "Hive5: 3 nieprzeczytane");
        assert_eq!(pl.tooltip(5), "Hive5: 5 nieprzeczytanych");
        assert_eq!(pl.tooltip(12), "Hive5: 12 nieprzeczytanych");
        assert_eq!(pl.tooltip(22), "Hive5: 22 nieprzeczytane");
        assert_eq!(pl.tooltip(111), "Hive5: 111 nieprzeczytanych");
    }

    #[test]
    fn confirmations_name_what_is_confirmed() {
        for s in [AppLocale::En.strings(), AppLocale::Pl.strings()] {
            assert!(s.terminal("/home/ala/repo").message.ends_with("\n\n/home/ala/repo"));
            assert!(s.runner_server("https://hive.example.com").message.ends_with("\n\nhttps://hive.example.com"));
            assert!(s.ssh_key("root@vps", "SHA256:abc").message.ends_with("\n\nroot@vps\nSHA256:abc"));
            assert!(s.ssh_host("root@vps").message.ends_with("\n\nroot@vps"));
        }
    }

    #[test]
    fn no_em_dash_and_every_string_translated() {
        let all = |s: &Strings| {
            [
                s.tray_show,
                s.tray_quit,
                s.pick_folder,
                s.menu_about,
                s.menu_settings,
                s.menu_services,
                s.menu_hide,
                s.menu_hide_others,
                s.menu_show_all,
                s.menu_quit,
                s.menu_file,
                s.menu_close_window,
                s.menu_edit,
                s.menu_undo,
                s.menu_redo,
                s.menu_cut,
                s.menu_copy,
                s.menu_paste,
                s.menu_select_all,
                s.menu_view,
                s.menu_fullscreen,
                s.menu_window,
                s.menu_minimize,
                s.menu_zoom,
                s.menu_help,
            ]
            .map(str::to_owned)
            .into_iter()
            .chain([s.tooltip(1), s.tooltip(5), s.confirm_cancel.to_owned(), s.confirm_declined.to_owned()])
            .chain(
                [s.terminal("/repo"), s.runner_server("https://h"), s.ssh_key("root@h", "SHA256:x"), s.ssh_host("root@h")]
                    .into_iter()
                    .flat_map(|c| [c.title.to_owned(), c.accept.to_owned(), c.message]),
            )
            .collect::<Vec<_>>()
        };
        let (en, pl) = (all(&EN), all(&PL));
        for s in en.iter().chain(&pl) {
            assert!(!s.is_empty());
            assert!(!s.contains('\u{2014}'), "em dash in {s:?}");
        }
        let same: Vec<_> = en.iter().zip(&pl).filter(|(e, p)| e == p).collect();
        assert!(same.is_empty(), "untranslated: {same:?}");
    }
}
