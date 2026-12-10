use fast_lean_kernel::kernel::decl::{check_ndjson_bytes_with_config, CheckConfig};
use fast_lean_kernel::kernel::CheckPolicy;
use fast_lean_kernel::types::KernelOutcome;
use std::cell::RefCell;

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
#[unsafe(no_mangle)]
pub extern "C" fn check_ndjson(ptr: *const u8, len: usize) -> i32 {
    std::panic::set_hook(Box::new(|info| {
        set_log(format!("PANIC: {info}"));
    }));

    let bytes = if ptr.is_null() || len == 0 {
        &[]
    } else {
        unsafe { std::slice::from_raw_parts(ptr, len) }
    };

    let config = CheckConfig {
        num_threads: 1,
        policy: CheckPolicy::StrictArena,
        cache_shard_limit: 4096,
    };

    let (outcome, stats) = check_ndjson_bytes_with_config(bytes, config);
    match outcome {
        KernelOutcome::Accepted => {
            set_log(format!(
                "accepted ({} decls, {} safe checked, {} inductive blocks)",
                stats.total_decls, stats.safe_checked, stats.inductive_blocks
            ));
            0
        }
        KernelOutcome::Rejected(err) => {
            set_log(format!("rejected [{}]: {}", err.code, err.detail));
            1
        }
        KernelOutcome::Declined(reason) => {
            set_log(format!("declined: {reason}"));
            2
        }
    }
}
