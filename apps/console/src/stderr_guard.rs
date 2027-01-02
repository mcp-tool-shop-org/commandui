//! Keeps the runtime's `eprintln!` lifecycle lines off the TUI.
//!
//! runtime-core writes diagnostics to stderr. Console owns the terminal in raw
//! mode on the alternate screen, so those bytes would land on the same tty at
//! the cursor and stay on the chrome until ratatui repaints the cells. While the
//! guard is alive, fd 2 / the STD_ERROR handle points at a log file under the
//! temp dir; dropping the guard puts the original stream back.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

pub struct StderrGuard {
    path: PathBuf,
    file: File,
    saved: imp::Saved,
}

pub fn log_path() -> PathBuf {
    let name = format!(
        "commandui-console-stderr-{}-{}.log",
        std::process::id(),
        uuid::Uuid::new_v4()
    );
    std::env::temp_dir().join(name)
}

/// Create the stderr log file exclusively so pre-existing files or symlinks
/// in the shared temp directory are never followed or truncated.
fn create_log_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

impl StderrGuard {
    /// Redirect stderr to a freshly created log file. Returns None (stderr
    /// untouched) when the file cannot be created exclusively or the redirect fails.
    pub fn redirect() -> Option<StderrGuard> {
        let path = log_path();
        let file = create_log_file(&path).ok()?;
        let Some(saved) = imp::redirect(&file) else {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return None;
        };
        Some(StderrGuard { path, file, saved })
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }
}

impl Drop for StderrGuard {
    fn drop(&mut self) {
        imp::restore(&self.saved);
        let _ = &self.file;
    }
}

#[cfg(unix)]
mod imp {
    use std::fs::File;
    use std::os::fd::AsRawFd;

    extern "C" {
        fn dup(fd: i32) -> i32;
        fn dup2(old: i32, new: i32) -> i32;
        fn close(fd: i32) -> i32;
    }

    pub struct Saved(i32);

    pub fn redirect(file: &File) -> Option<Saved> {
        unsafe {
            let saved = dup(2);
            if saved < 0 {
                return None;
            }
            if dup2(file.as_raw_fd(), 2) < 0 {
                close(saved);
                return None;
            }
            Some(Saved(saved))
        }
    }

    pub fn restore(saved: &Saved) {
        unsafe {
            dup2(saved.0, 2);
            close(saved.0);
        }
    }
}

#[cfg(windows)]
mod imp {
    use std::fs::File;
    use std::os::windows::io::AsRawHandle;

    type Handle = isize;
    const STD_ERROR_HANDLE: u32 = -12i32 as u32;

    extern "system" {
        fn GetStdHandle(which: u32) -> Handle;
        fn SetStdHandle(which: u32, handle: Handle) -> i32;
    }

    pub struct Saved(Handle);

    pub fn redirect(file: &File) -> Option<Saved> {
        unsafe {
            let saved = GetStdHandle(STD_ERROR_HANDLE);
            if SetStdHandle(STD_ERROR_HANDLE, file.as_raw_handle() as Handle) == 0 {
                return None;
            }
            Some(Saved(saved))
        }
    }

    pub fn restore(saved: &Saved) {
        unsafe {
            SetStdHandle(STD_ERROR_HANDLE, saved.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn log_path_is_under_the_temp_dir() {
        assert!(log_path().starts_with(std::env::temp_dir()));
    }

    #[test]
    fn log_path_is_unique_per_call() {
        let first = log_path();
        let second = log_path();
        assert_ne!(first, second);
        let name = first.file_name().and_then(|n| n.to_str()).unwrap_or("");
        assert!(name.starts_with("commandui-console-stderr-"), "{name}");
    }

    #[test]
    fn create_log_file_is_exclusive_and_private() {
        let dir = std::env::temp_dir().join(format!(
            "commandui-stderr-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("stderr.log");

        let mut file = create_log_file(&path).unwrap();
        file.write_all(b"keep").unwrap();
        drop(file);

        let err = create_log_file(&path).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "keep");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn create_log_file_refuses_symlink_overwrite() {
        let dir = std::env::temp_dir().join(format!(
            "commandui-stderr-symlink-test-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("target.txt");
        let link = dir.join("stderr.log");
        std::fs::write(&target, "untouched").unwrap();

        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&target, &link).is_ok();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&target, &link).is_ok();

        if linked {
            let err = create_log_file(&link).unwrap_err();
            assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "untouched");
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
