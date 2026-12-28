//! 업데이트 뒤 앱 다시 열기 (SYS-07).
//!
//! Tauri의 `restart()`는 macOS에서 `open -n`(새 인스턴스)으로 다시 연다. 이때 옛 프로세스가 아직 살아 있어
//! Dock이 고정해 둔 아이콘을 다시 쓰지 않고 아이콘을 하나 더 만든다. 그래서 macOS에서는 옛 프로세스가
//! 끝난 뒤에 `open`(새 인스턴스 아님)으로 번들을 연다. 다른 OS는 `restart()` 그대로다.

/// 실행 파일 경로(`…/X.app/Contents/MacOS/bin`)에서 번들 폴더(`…/X.app`)를 찾는다. 번들이 아니면 None
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn bundle_root(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let is = |p: &std::path::Path, name: &str| p.file_name().is_some_and(|n| n == name);
    let is_app = bundle.extension().is_some_and(|e| e == "app");
    (is(macos, "MacOS") && is(contents, "Contents") && is_app).then(|| bundle.to_path_buf())
}

/// 이 프로세스가 끝나기를 기다렸다가(최대 30초) 번들을 여는 도우미를 띄운다. 띄웠으면 true
#[cfg(target_os = "macos")]
fn spawn_reopen_after_exit() -> bool {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let Some(bundle) = tauri::utils::platform::current_exe()
        .ok()
        .and_then(|exe| bundle_root(&exe))
    else {
        return false;
    };
    // $0 = 이 프로세스 id, $1 = 번들 경로. 끝난 직후에는 LaunchServices가 아직 실행 중으로 볼 수 있어 잠깐 쉰다
    let script = r#"i=0; while kill -0 "$0" 2>/dev/null && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done; sleep 0.3; exec /usr/bin/open "$1""#;
    Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg(std::process::id().to_string())
        .arg(bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // 이 프로세스가 끝나도 함께 끝나지 않게 따로 둔다
        .process_group(0)
        .spawn()
        .is_ok()
}

/// 업데이트 설치 뒤 앱을 다시 연다 (프론트엔드 → Rust). 저장은 프론트엔드가 이미 끝냈다
#[tauri::command]
pub fn relaunch_after_update(app: tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    if spawn_reopen_after_exit() {
        // 저장은 끝났으니 종료를 막지 않는다
        crate::quit::with_gate(|gate| gate.confirm());
        app.exit(0);
        return;
    }
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::bundle_root;
    use std::path::{Path, PathBuf};

    #[test]
    fn finds_the_app_bundle_of_an_executable() {
        assert_eq!(
            bundle_root(Path::new(
                "/Applications/Cetus Note.app/Contents/MacOS/cetusnote"
            )),
            Some(PathBuf::from("/Applications/Cetus Note.app"))
        );
        assert_eq!(bundle_root(Path::new("/repo/target/debug/cetusnote")), None);
        assert_eq!(bundle_root(Path::new("/x/Contents/MacOS/cetusnote")), None);
    }
}
