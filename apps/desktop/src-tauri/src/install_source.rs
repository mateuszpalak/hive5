use std::path::Path;

use crate::ipc::AppUpdateMethod;

const PACKAGE_MANAGER_FILE: &str = "package-manager";
const PACMAN: &str = "pacman";

fn update_method_in(app_dir: &Path) -> AppUpdateMethod {
    match std::fs::read_to_string(app_dir.join(PACKAGE_MANAGER_FILE)) {
        Ok(name) if name.trim() == PACMAN => AppUpdateMethod::Pacman,
        _ => AppUpdateMethod::InApp,
    }
}

pub fn update_method() -> AppUpdateMethod {
    let exe = std::env::current_exe().ok();
    exe.as_deref().and_then(Path::parent).map_or(AppUpdateMethod::InApp, update_method_in)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn method_with_file(case: &str, content: Option<&str>) -> AppUpdateMethod {
        let dir = std::env::temp_dir().join(format!("hive-install-source-{}-{case}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        if let Some(content) = content {
            std::fs::write(dir.join(PACKAGE_MANAGER_FILE), content).unwrap();
        }
        let method = update_method_in(&dir);
        std::fs::remove_dir_all(&dir).unwrap();
        method
    }

    #[test]
    fn the_arch_package_is_updated_with_pacman() {
        assert_eq!(method_with_file("pacman", Some("pacman\n")), AppUpdateMethod::Pacman);
    }

    #[test]
    fn deb_rpm_appimage_and_other_installs_keep_the_in_app_update() {
        assert_eq!(method_with_file("none", None), AppUpdateMethod::InApp);
        assert_eq!(method_with_file("empty", Some("")), AppUpdateMethod::InApp);
        assert_eq!(method_with_file("other", Some("apt\n")), AppUpdateMethod::InApp);
    }

    #[test]
    fn the_arch_package_writes_the_file_the_app_reads() {
        let pkgbuild = include_str!("../../../../packaging/arch/PKGBUILD");
        assert!(pkgbuild.contains(&format!("\"$pkgdir/usr/lib/hive5/{PACKAGE_MANAGER_FILE}\"")));
    }
}
