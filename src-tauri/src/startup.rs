pub(crate) fn report_error(message: &str) {
    eprintln!("Vellum: {message}");
    if let Some(log_file) = std::env::var_os("VELLUM_ERROR_FILE") {
        if !log_file.is_empty() {
            let _ = std::fs::write(log_file, message);
        }
    }
    if std::env::var_os("VELLUM_NO_MSGBOX").is_some_and(|v| v == "1" || v == "true") {
        return;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let title: Vec<u16> = "Vellum 启动失败".encode_utf16().chain([0]).collect();
        let body: Vec<u16> = message.encode_utf16().chain([0]).collect();
        // SAFETY: Both buffers are null-terminated and live through the synchronous call.
        unsafe {
            MessageBoxW(std::ptr::null_mut(), body.as_ptr(), title.as_ptr(), MB_ICONERROR | MB_OK);
        }
    }
}
