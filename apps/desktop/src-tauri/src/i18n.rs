//! Language of the native shell (PLQ-485, D42): the tray menu, the unread tooltip, the macOS app
//! menu and the default title of native dialogs.
//!
//! The web app owns the language choice (`UserSettings.locale`, `'system'` resolved from the
//! OS / browser in `apps/web/src/lib/i18n`). It reports the effective language through the
//! `set_locale` command when it loads and whenever it changes; the shell keeps it here and rebuilds
//! its menus. Until the web app reports, the shell speaks English (the base language).
//!
//! The strings live in one small table per language ([`Strings`]); English is the base, Polish the
//! translation, no em dash.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use specta::Type;

/// The app language the web app resolved (`'system'` is already resolved on the web side).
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

/// Every native string of the shell, in one language.
pub struct Strings {
    pub tray_show: &'static str,
    pub tray_quit: &'static str,
    /// default title of the folder picker when the web app passes none
    pub pick_folder: &'static str,
    /// macOS app menu
    pub menu_about: &'static str,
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
    /// tray tooltip with `count` unread conversations (`count > 0`)
    unread: fn(u32) -> String,
}

impl Strings {
    /// Tray tooltip: "Hive5" without unread messages, else the count.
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
    unread: |n| format!("Hive5: {n} unread"),
};

static PL: Strings = Strings {
    tray_show: "Pokaż Hive5",
    tray_quit: "Zakończ",
    pick_folder: "Wybierz folder",
    menu_about: "O aplikacji Hive5",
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
    unread: |n| format!("Hive5: {n} {}", polish_plural(n, "nieprzeczytana", "nieprzeczytane", "nieprzeczytanych")),
};

/// Polish plural forms (CLDR): one (1), few (2-4, not 12-14), many (the rest).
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

/// The shell's current language and the last unread count (managed state), so a language change can
/// rebuild the tooltip without waiting for the next count.
#[derive(Debug, Default)]
pub struct ShellLocale {
    locale: Mutex<AppLocale>,
    unread: AtomicU32,
}

impl ShellLocale {
    pub fn get(&self) -> AppLocale {
        self.locale.lock().map(|l| *l).unwrap_or_default()
    }

    /// Store `locale`; `true` when it changed.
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
        // 'system' is resolved by the web app, never sent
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
    fn no_em_dash_and_every_string_translated() {
        let all = |s: &Strings| {
            [
                s.tray_show,
                s.tray_quit,
                s.pick_folder,
                s.menu_about,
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
            .chain([s.tooltip(1), s.tooltip(5)])
            .collect::<Vec<_>>()
        };
        let (en, pl) = (all(&EN), all(&PL));
        for s in en.iter().chain(&pl) {
            assert!(!s.is_empty());
            assert!(!s.contains('\u{2014}'), "em dash in {s:?}");
        }
        // "Hive5" alone is a name, not a string to translate
        let same: Vec<_> = en.iter().zip(&pl).filter(|(e, p)| e == p).collect();
        assert!(same.is_empty(), "untranslated: {same:?}");
    }
}
