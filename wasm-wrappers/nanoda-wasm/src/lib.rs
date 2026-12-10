use nanoda_lib::parser::parse_export_file;
use nanoda_lib::util::Config;
use std::cell::RefCell;
use std::io::{BufReader, Cursor};

thread_local! {
    static LAST_LOG: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_log(msg: String) {
    LAST_LOG.with(|cell| {
        *cell.borrow_mut() = msg.into_bytes();
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc_input(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[unsafe(no_mangle)]
pub extern "C" fn free_input(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Vec::from_raw_parts(ptr, 0, len);
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn last_log_ptr() -> *const u8 {
    LAST_LOG.with(|cell| cell.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn last_log_len() -> usize {
    LAST_LOG.with(|cell| cell.borrow().len())
}

/// Returns: 0 = accepted, 1 = rejected, 2 = declined, 3 = internal error
/// Note: nanoda signals rejection via panic; our panic hook writes the exact
/// message into LAST_LOG before aborting so the JS Worker reads it cleanly.
#[unsafe(no_mangle)]
pub extern "C" fn check_ndjson(ptr: *const u8, len: usize) -> i32 {
    std::panic::set_hook(Box::new(|info| {
        set_log(format!("NANODA_PANIC: {info}"));
    }));

    let bytes = if ptr.is_null() || len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };

    let cfg: Config = match serde_json::from_str(
        r#"{
            "use_stdin": true,
            "nat_extension": true,
            "string_extension": true,
            "unpermitted_axiom_hard_error": false,
            "unsafe_permit_all_axioms": true,
            "num_threads": 1,
            "print_axioms": false
        }"#,
    ) {
        Ok(c) => c,
        Err(e) => {
            set_log(format!("config error: {e}"));
            return 3;
        }
    };

    let reader = BufReader::new(Cursor::new(bytes));
    match parse_export_file(reader, cfg) {
        Ok((export_file, _skipped)) => {
            export_file.check_all_declars_serial();
            set_log(format!(
                "accepted ({} declarations checked)",
                export_file.declars.len()
            ));
            0
        }
        Err(e) => {
            set_log(format!("parse/reject error: {e}"));
            1
        }
    }
}
