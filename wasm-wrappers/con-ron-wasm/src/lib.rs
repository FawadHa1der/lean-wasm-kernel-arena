use con_ron_core::arena::checker;
use con_ron_core::arena::env::IDeclaration;
use con_ron_core::arena::handle::NIdx;
use con_ron_core::arena::justify::Solution;
use con_ron_core::arena::monad::AState;
use con_ron_core::arena::pins;
use con_ron_core::arena::store::{EStore, PersTier};
use con_ron_core::arena::stream_index::IStreamIndex;
use con_ron_core::driver::check_main::{check_phase, exit_code, jobs_for_run, verdict_of, Note};
use con_ron_core::driver::cli::{args_default, Args, Bad};
use con_ron_core::frontend::checker_io::{
    CheckerFs, CheckerIo, CodeStep, FileChunks, Step, WorkerNote, WorkerNotes,
};
use con_ron_core::frontend::export_c;
use con_ron_core::frontend::modular::worker::WorkerRead;
use con_ron_core::frontend::olean::spec::ImportRec;
use con_ron_core::frontend::pace::Pace;
use con_ron_core::frontend::prelude;
use con_ron_core::frontend::nat_op_ground::DeclUsedConsts;
use con_ron_core::frontend::prepare;
use con_ron_core::kernel::core_types::{CheckError, CheckM};
use con_ron_core::kernel::env::CheckMode;
use con_ron_core::kernel::name::Name;
use con_ron_core::kernel::nat_op_pins::NatOpPinSet;
use con_ron_core::kernel::pins_decode::{
    after_space, bad_text, byte_at, pins_header, record_expr, record_level, record_name,
    record_pin_set, run_footer, starts_with_from, tables_new,
};
use con_ron_core::kernel::pins_text::PINS_TEXT;
use std::cell::RefCell;
use std::sync::Mutex;

thread_local! {
    static LAST_LOG: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_log(msg: String) {
    LAST_LOG.with(|cell| {
        *cell.borrow_mut() = msg.into_bytes();
    });
}

fn u32_to_string(v: &[u32]) -> String {
    v.iter().filter_map(|&c| char::from_u32(c)).collect()
}

fn fmt_err(e: &CheckError) -> String {
    match e {
        CheckError::NotImplemented(s) => format!("NotImplemented: {}", u32_to_string(s)),
        CheckError::Invalid(s) => format!("Invalid: {}", u32_to_string(s)),
        CheckError::Internal(s) => format!("Internal: {}", u32_to_string(s)),
        CheckError::Native(s) => format!("Native: {}", u32_to_string(s)),
    }
}

fn str_to_u32(s: &str) -> Vec<u32> {
    s.chars().map(|c| c as u32).collect()
}

/// Iterative drop-in replacement for `con_ron_core::kernel::pins_decode::decode`.
/// Upstream `run_records` recurses once per record across the 26,512-node
/// `PINS_TEXT` DAG (requiring a 1 GiB native thread stack), which overflows
/// browser Web Worker call stacks before checking begins.
fn decode_pins_iter(t: &[u8]) -> CheckM<Vec<NatOpPinSet>> {
    let hdr = pins_header();
    if !starts_with_from(t, &hdr, 0) {
        return Err(bad_text());
    }
    let mut i = hdr.len();
    let mut tb = tables_new();
    loop {
        let k = byte_at(t, i);
        if k == 101 {
            return run_footer(t, i + 1, tb);
        }
        let j = after_space(t, i + 1)?;
        let (next_tb, m) = if k == 78 {
            record_name(t, j, tb)?
        } else if k == 76 {
            record_level(t, j, tb)?
        } else if k == 69 {
            record_expr(t, j, tb)?
        } else if k == 83 {
            record_pin_set(t, j, tb)?
        } else {
            return Err(bad_text());
        };
        tb = next_tb;
        i = m;
    }
}

struct MemIo<'a> {
    bytes: &'a [u8],
    logs: Mutex<Vec<String>>,
}

impl<'a> MemIo<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            logs: Mutex::new(Vec::new()),
        }
    }
    fn push_log(&self, line: String) {
        if let Ok(mut g) = self.logs.lock() {
            g.push(line);
        }
    }
    fn take_log(&self) -> String {
        self.logs.lock().map(|g| g.join("\n")).unwrap_or_default()
    }
}

impl<'a> CheckerFs for MemIo<'a> {
    fn path_exists(&self, _p: &Vec<u32>) -> Result<bool, Vec<u32>> {
        Ok(true)
    }
    fn is_dir(&self, _p: &Vec<u32>) -> Result<bool, Vec<u32>> {
        Ok(false)
    }
    fn real_path(&self, p: &Vec<u32>) -> Result<Vec<u32>, Vec<u32>> {
        Ok(p.clone())
    }
    fn read_bin_file(&self, _p: &Vec<u32>) -> Result<Vec<u8>, Vec<u32>> {
        Ok(self.bytes.to_vec())
    }
    fn read_range(&self, _p: &Vec<u32>, off: u64, len: u64) -> Result<Vec<u8>, Vec<u32>> {
        let start = (off as usize).min(self.bytes.len());
        let end = start.saturating_add(len as usize).min(self.bytes.len());
        Ok(self.bytes[start..end].to_vec())
    }
    fn file_size(&self, _p: &Vec<u32>) -> Result<u64, Vec<u32>> {
        Ok(self.bytes.len() as u64)
    }
    fn read_notes_say(&self, line: &Vec<u32>) {
        self.push_log(u32_to_string(line));
    }
    fn read_notes_module_loaded(&self, _total: u64, _size: u64) {}
}

impl<'a> WorkerNotes for MemIo<'a> {
    fn worker_note(&self, _n: &WorkerNote) {}
    fn module_starts(&self, _pace: &Pace, _m: &Name) {}
    fn worker_read_done(&self, _pace: &Pace, _m: &Name, _w: &WorkerRead) {}
    fn worker_hoisted(&self, _who: &Option<Name>, _pers: &PersTier, _ar: &EStore, _names: &Vec<NIdx>) {}
    fn worker_verdict_failure(
        &self,
        _who: &Option<Name>,
        _pers: &PersTier,
        _ar: &EStore,
        _ds: &Vec<IDeclaration>,
        e: &CheckError,
        i: u64,
        _verified: bool,
    ) {
        self.push_log(format!("failed at record {i}: {}", fmt_err(e)));
    }
    fn worker_copies(
        &self,
        _who: &Option<Name>,
        _m: &Name,
        _pers: &PersTier,
        _st: &mut AState,
        _x: &Vec<ImportRec>,
        _w: &WorkerRead,
    ) -> Option<CheckError> {
        None
    }
}

impl<'a> CheckerIo for MemIo<'a> {
    fn par_map_workers<S: Send, St: Step<Self, S> + Sync>(
        &mut self,
        st: &St,
        n: usize,
        _workers: usize,
    ) -> Result<(), (CheckError, u64)> {
        let me: &MemIo<'a> = &*self;
        let mut s = st.init();
        for k in 0..n {
            st.step(me, &mut s, k)?;
        }
        Ok(())
    }
    fn par_map_codes<St: CodeStep<Self> + Sync>(
        &mut self,
        st: &St,
        n: usize,
        _threads: usize,
    ) -> Result<Vec<u8>, Vec<u32>> {
        let me: &MemIo<'a> = &*self;
        let mut out = Vec::with_capacity(n);
        for k in 0..n {
            out.push(st.code(me, k));
        }
        Ok(out)
    }
    fn print_help(&mut self) -> u8 {
        0
    }
    fn run_schedule(&mut self, _a: &Args, _root: &Name, _sol: Option<&Name>) -> u8 {
        2
    }
    fn hardware_jobs(&mut self) -> u64 {
        1
    }
    fn keep_heap(&mut self, _st: AState, _ds: Vec<IDeclaration>, _ix: Option<IStreamIndex>) {}
    fn keep_solution(&mut self, _ds_s: Vec<IDeclaration>, _ds_c: Vec<IDeclaration>, _sol: Solution) {}
    fn usage(&self, _b: &Bad) {
        self.push_log("usage error".into());
    }
    fn note(&self, n: &Note) {
        match n {
            Note::Accepted(count, verified) => {
                self.push_log(format!(
                    "accepted ({count} declarations, verified={verified})"
                ));
            }
            Note::Parse(e, line, _, _) => {
                self.push_log(format!("parse error at line {line}: {}", fmt_err(e)));
            }
            Note::Frontend(e, _) => {
                self.push_log(format!("frontend error: {}", fmt_err(e)));
            }
            Note::Prelude(e, line, _) => {
                self.push_log(format!("prelude error at line {line}: {}", fmt_err(e)));
            }
            Note::ReservedPins(e, _) => {
                self.push_log(format!("reserved pins error: {}", fmt_err(e)));
            }
            Note::ReadFailed(_, msg) => {
                self.push_log(format!("read failed: {}", u32_to_string(msg)));
            }
            _ => {}
        }
    }
    fn read_starts(&self, _pace: &Pace, _path: &Vec<u32>) {}
    fn hoisted(&self, _pers: &PersTier, _ar: &EStore, _names: &Vec<NIdx>) {}
    fn index_starts(&self) {}
    fn parse_done(&self, _pers: &PersTier, _ar: &EStore, _fold: usize, _file: usize, _synthesised: u64) {}
    fn check_starts(&self, _m: usize, _workers: usize) {}
    fn check_done(&self, _m: usize, _failure: &Option<u64>) {}
    fn oleans_read_starts(&self, _pace: &Pace, _roots: &Vec<Name>) {}
    fn read_notes_begin(&self, _pace: &Pace) {}
    fn read_notes_end(&self) {}
    fn graph_accepted(&self, _c: &Vec<(NIdx, Vec<ImportRec>)>) {}
    fn verdict_failure(
        &self,
        _pers: &PersTier,
        _ar: &EStore,
        _ds: &Vec<IDeclaration>,
        e: &CheckError,
        i: u64,
        verified: bool,
    ) {
        self.push_log(format!(
            "verdict failure at record {i} (verified={verified}): {}",
            fmt_err(e)
        ));
    }
    fn solution_failure(
        &self,
        _pers: &PersTier,
        _ar: &EStore,
        _ds: &Vec<IDeclaration>,
        e: &CheckError,
        i: u64,
        _verified: bool,
        _solution: &Vec<u32>,
    ) {
        self.push_log(format!("solution failure at record {i}: {}", fmt_err(e)));
    }
    fn compare_accepted(
        &self,
        _pers: &PersTier,
        _ar: &EStore,
        _ds: &Vec<IDeclaration>,
        _holes: &Vec<usize>,
        _records: usize,
        _solution: &Vec<u32>,
        _records_s: usize,
        _verified: bool,
    ) {
        self.push_log("compare accepted".into());
    }
}

fn check_main_iter(io: &mut MemIo<'_>, a: &Args, file: &Vec<u32>) -> u8 {
    let verified = a.verified;
    let mode = if verified {
        CheckMode::Verified
    } else {
        CheckMode::Trusted
    };
    let mut st = AState::empty();
    let pers = PersTier::empty();

    if let Err(e) = pins::intern_reserved_pins(&pers, &mut st) {
        io.note(&Note::ReservedPins(e, verified));
        return 3;
    }
    io.read_starts(&a.progress, file);

    let prelude_ix = match prelude::builtin_prelude_e(&pers, &mut st) {
        Err((e, line)) => {
            io.note(&Note::Prelude(e, line, verified));
            return 3;
        }
        Ok(p) => p,
    };

    let (read, err) = {
        let mut src = FileChunks {
            fs: &*io,
            path: file,
            off: 0,
            reads: 0,
            err: None,
        };
        let read = export_c::parse_source(&pers, &mut st, &mut src);
        (read, src.err)
    };
    if let Some(m) = err {
        io.note(&Note::ReadFailed(file.clone(), m));
        return 3;
    }
    let parsed = match read {
        Err((e, line)) => {
            let c = exit_code(&e);
            io.note(&Note::Parse(e, line, file.clone(), verified));
            return c;
        }
        Ok(p) => p,
    };
    let file_records = parsed.decls.len();
    let prepared = match prepare::prepare_d(&pers, &mut st, prelude_ix, parsed.decls, &DeclUsedConsts) {
        Err(e) => {
            let c = exit_code(&e);
            io.note(&Note::Frontend(e, verified));
            return c;
        }
        Ok(p) => p,
    };
    if !prepared.hoisted.is_empty() {
        io.hoisted(&pers, &st.store, &prepared.hoisted);
    }

    let decoded_pins = match decode_pins_iter(PINS_TEXT.as_bytes()) {
        Err(e) => {
            io.push_log(format!("embedded pins decode error: {}", fmt_err(&e)));
            return 3;
        }
        Ok(ps) => ps,
    };
    let ipins = match checker::intern_all_pins(&pers, &mut st, &decoded_pins, &a.max_nat_size) {
        Err(e) => {
            let c = exit_code(&e);
            io.note(&Note::Frontend(e, verified));
            return c;
        }
        Ok(p) => p,
    };

    let jobs = jobs_for_run(io, a);
    let verdict = check_phase(
        io,
        &pers,
        &mut st,
        &mode,
        &ipins,
        None,
        &prepared.decls,
        jobs,
        file_records,
        prepared.synthesised,
    );
    verdict_of(io, &pers, st, prepared.decls, verdict, file_records, verified)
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

    let mut io = MemIo::new(bytes);
    let mut args = args_default();
    args.verified = true;
    args.jobs = Some(1);
    let path = str_to_u32("/in/input.ndjson");
    let code = check_main_iter(&mut io, &args, &path);
    set_log(io.take_log());
    code as i32
}
