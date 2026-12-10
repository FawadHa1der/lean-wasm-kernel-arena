use kefir::{AxiomPolicy, Outcome, Run};
use std::cell::RefCell;
use std::io::Cursor;

thread_local! {
    static LAST_LOG: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_log(msg: Vec<u8>) {
    LAST_LOG.with(|cell| {
        *cell.borrow_mut() = msg;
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

/// Returns: 0 = accepted, 1 = rejected, 2 = declined, 3 = internal/input error
#[unsafe(no_mangle)]
pub extern "C" fn check_ndjson(ptr: *const u8, len: usize) -> i32 {
    std::panic::set_hook(Box::new(|info| {
        set_log(format!("PANIC: {info}").into_bytes());
    }));

    let bytes = if ptr.is_null() || len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };

    let mut run = Run::new_with_axiom_policy(false, AxiomPolicy::AllowAllDeclaredAxioms);
    let mut out = Vec::new();
    if let Some(outcome) = run.bootstrap_error(&mut out) {
        set_log(out);
        return match outcome {
            Outcome::Accept => 0,
            Outcome::Reject => 1,
            Outcome::Decline => 2,
            Outcome::InputError | Outcome::InternalError => 3,
        };
    }

    let mut cursor = Cursor::new(bytes);
    let outcome = run.check(&mut cursor, &mut out);
    set_log(out);
    match outcome {
        Outcome::Accept => 0,
        Outcome::Reject => 1,
        Outcome::Decline => 2,
        Outcome::InputError | Outcome::InternalError => 3,
    }
}
