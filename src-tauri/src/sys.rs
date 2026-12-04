//! Small Windows queries.

use std::sync::OnceLock;

use windows::Wdk::System::SystemServices::RtlGetVersion;
use windows::Win32::Globalization::GetUserDefaultLocaleName;
use windows::Win32::System::SystemInformation::OSVERSIONINFOW;

/// The real Windows build number (RtlGetVersion is not subject to manifest version lies).
pub fn windows_build_number() -> u32 {
    static BUILD: OnceLock<u32> = OnceLock::new();
    *BUILD.get_or_init(|| unsafe {
        let mut info = OSVERSIONINFOW { dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32, ..Default::default() };
        if RtlGetVersion(&mut info).is_ok() {
            info.dwBuildNumber
        } else {
            0
        }
    })
}

/// e.g. "th-TH" or "en-US".
pub fn user_locale() -> String {
    let mut buf = [0u16; 85];
    let n = unsafe { GetUserDefaultLocaleName(&mut buf) };
    if n > 1 {
        String::from_utf16_lossy(&buf[..(n as usize - 1)])
    } else {
        "en-US".into()
    }
}
