/**
 * Minimal in-memory WASI Preview 1 shim for running user-provided
 * `wasm32-wasip1` Lean proof checkers safely inside a browser Web Worker.
 *
 * Exposes the NDJSON test bytes both on stdin (fd 0) and as `/in/input.ndjson`
 * under a preopened directory (fd 3), capturing stdout/stderr and proc_exit.
 */

export class WasiExit extends Error {
  readonly code: number;
  constructor(code: number) {
    super(`WASI proc_exit(${code})`);
    this.code = code;
  }
}

const ERRNO_SUCCESS = 0;
const ERRNO_BADF = 8;
const ERRNO_INVAL = 28;
const ERRNO_NOENT = 44;
const ERRNO_NOSYS = 52;

const FILETYPE_CHARACTER_DEVICE = 2;
const FILETYPE_DIRECTORY = 3;
const FILETYPE_REGULAR_FILE = 4;

export interface WasiInstance {
  imports: Record<string, WebAssembly.ModuleImports>;
  bindMemory(memory: WebAssembly.Memory): void;
  getOutput(): string;
}

export function createMemoryWasi(inputBytes: Uint8Array, args: string[], envVars: Record<string, string>): WasiInstance {
  let memory: WebAssembly.Memory | null = null;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const logs: string[] = [];

  let stdinOffset = 0;
  let fileOffset = 0;
  const FILE_FD = 4;
  const PREOPEN_FD = 3;
  const PREOPEN_DIR = '/in';
  const FILE_NAME = 'input.ndjson';
  let fileOpen = false;

  const argBytes = args.map((a) => encoder.encode(a + '\0'));
  const envBytes = Object.entries(envVars).map(([k, v]) => encoder.encode(`${k}=${v}\0`));

  function dv(): DataView {
    if (!memory) throw new Error('WASI memory not bound');
    return new DataView(memory.buffer);
  }
  function u8(): Uint8Array {
    if (!memory) throw new Error('WASI memory not bound');
    return new Uint8Array(memory.buffer);
  }

  function readFromBuffer(src: Uint8Array, offset: number, iovsPtr: number, iovsLen: number): { read: number; nextOffset: number } {
    const view = dv();
    const mem = u8();
    let total = 0;
    let cur = offset;
    for (let i = 0; i < iovsLen; i++) {
      const bufPtr = view.getUint32(iovsPtr + i * 8, true);
      const bufLen = view.getUint32(iovsPtr + i * 8 + 4, true);
      const avail = Math.min(bufLen, src.length - cur);
      if (avail <= 0) break;
      mem.set(src.subarray(cur, cur + avail), bufPtr);
      cur += avail;
      total += avail;
    }
    return { read: total, nextOffset: cur };
  }

  const wasi: Record<string, (...args: number[]) => number> = {
    args_sizes_get(argcPtr: number, argvBufSizePtr: number) {
      const view = dv();
      view.setUint32(argcPtr, argBytes.length, true);
      const total = argBytes.reduce((s, b) => s + b.length, 0);
      view.setUint32(argvBufSizePtr, total, true);
      return ERRNO_SUCCESS;
    },
    args_get(argvPtr: number, argvBufPtr: number) {
      const view = dv();
      const mem = u8();
      let off = argvBufPtr;
      for (let i = 0; i < argBytes.length; i++) {
        view.setUint32(argvPtr + i * 4, off, true);
        mem.set(argBytes[i], off);
        off += argBytes[i].length;
      }
      return ERRNO_SUCCESS;
    },
    environ_sizes_get(countPtr: number, bufSizePtr: number) {
      const view = dv();
      view.setUint32(countPtr, envBytes.length, true);
      const total = envBytes.reduce((s, b) => s + b.length, 0);
      view.setUint32(bufSizePtr, total, true);
      return ERRNO_SUCCESS;
    },
    environ_get(envPtr: number, envBufPtr: number) {
      const view = dv();
      const mem = u8();
      let off = envBufPtr;
      for (let i = 0; i < envBytes.length; i++) {
        view.setUint32(envPtr + i * 4, off, true);
        mem.set(envBytes[i], off);
        off += envBytes[i].length;
      }
      return ERRNO_SUCCESS;
    },
    fd_prestat_get(fd: number, bufPtr: number) {
      if (fd !== PREOPEN_FD) return ERRNO_BADF;
      const view = dv();
      view.setUint8(bufPtr, 0); // preopentype::dir
      view.setUint32(bufPtr + 4, PREOPEN_DIR.length, true);
      return ERRNO_SUCCESS;
    },
    fd_prestat_dir_name(fd: number, pathPtr: number, pathLen: number) {
      if (fd !== PREOPEN_FD) return ERRNO_BADF;
      const bytes = encoder.encode(PREOPEN_DIR);
      u8().set(bytes.subarray(0, pathLen), pathPtr);
      return ERRNO_SUCCESS;
    },
    path_open(
      dirfd: number,
      _dirflags: number,
      pathPtr: number,
      pathLen: number,
      _oflags: number,
      _fsRightsBase: number,
      _fsRightsInheriting: number,
      _fdflags: number,
      openedFdPtr: number,
    ) {
      if (dirfd !== PREOPEN_FD) return ERRNO_BADF;
      const name = decoder.decode(u8().subarray(pathPtr, pathPtr + pathLen)).replace(/^\/+/, '');
      if (name === FILE_NAME || name === `in/${FILE_NAME}`) {
        fileOpen = true;
        fileOffset = 0;
        dv().setUint32(openedFdPtr, FILE_FD, true);
        return ERRNO_SUCCESS;
      }
      return ERRNO_NOENT;
    },
    fd_fdstat_get(fd: number, statPtr: number) {
      const view = dv();
      for (let i = 0; i < 24; i++) view.setUint8(statPtr + i, 0);
      if (fd <= 2) {
        view.setUint8(statPtr, FILETYPE_CHARACTER_DEVICE);
      } else if (fd === PREOPEN_FD) {
        view.setUint8(statPtr, FILETYPE_DIRECTORY);
      } else if (fd === FILE_FD && fileOpen) {
        view.setUint8(statPtr, FILETYPE_REGULAR_FILE);
      } else {
        return ERRNO_BADF;
      }
      view.setBigUint64(statPtr + 8, 0xffffffffffffffffn, true);
      view.setBigUint64(statPtr + 16, 0xffffffffffffffffn, true);
      return ERRNO_SUCCESS;
    },
    fd_filestat_get(fd: number, statPtr: number) {
      const view = dv();
      for (let i = 0; i < 64; i++) view.setUint8(statPtr + i, 0);
      if (fd === FILE_FD && fileOpen) {
        view.setUint8(statPtr + 16, FILETYPE_REGULAR_FILE);
        view.setBigUint64(statPtr + 32, BigInt(inputBytes.length), true);
        return ERRNO_SUCCESS;
      }
      if (fd === PREOPEN_FD) {
        view.setUint8(statPtr + 16, FILETYPE_DIRECTORY);
        return ERRNO_SUCCESS;
      }
      if (fd <= 2) {
        view.setUint8(statPtr + 16, FILETYPE_CHARACTER_DEVICE);
        return ERRNO_SUCCESS;
      }
      return ERRNO_BADF;
    },
    path_filestat_get(dirfd: number, _flags: number, pathPtr: number, pathLen: number, statPtr: number) {
      if (dirfd !== PREOPEN_FD) return ERRNO_BADF;
      const name = decoder.decode(u8().subarray(pathPtr, pathPtr + pathLen)).replace(/^\/+/, '');
      if (name !== FILE_NAME) return ERRNO_NOENT;
      const view = dv();
      for (let i = 0; i < 64; i++) view.setUint8(statPtr + i, 0);
      view.setUint8(statPtr + 16, FILETYPE_REGULAR_FILE);
      view.setBigUint64(statPtr + 32, BigInt(inputBytes.length), true);
      return ERRNO_SUCCESS;
    },
    fd_read(fd: number, iovsPtr: number, iovsLen: number, nreadPtr: number) {
      if (fd === 0) {
        const { read, nextOffset } = readFromBuffer(inputBytes, stdinOffset, iovsPtr, iovsLen);
        stdinOffset = nextOffset;
        dv().setUint32(nreadPtr, read, true);
        return ERRNO_SUCCESS;
      }
      if (fd === FILE_FD && fileOpen) {
        const { read, nextOffset } = readFromBuffer(inputBytes, fileOffset, iovsPtr, iovsLen);
        fileOffset = nextOffset;
        dv().setUint32(nreadPtr, read, true);
        return ERRNO_SUCCESS;
      }
      return ERRNO_BADF;
    },
    fd_pread(fd: number, iovsPtr: number, iovsLen: number, offset: number, nreadPtr: number) {
      if (fd !== FILE_FD || !fileOpen) return ERRNO_BADF;
      const off = Number(offset);
      const { read } = readFromBuffer(inputBytes, off, iovsPtr, iovsLen);
      dv().setUint32(nreadPtr, read, true);
      return ERRNO_SUCCESS;
    },
    fd_seek(fd: number, offset: number, whence: number, newOffPtr: number) {
      if (fd !== FILE_FD || !fileOpen) return ERRNO_BADF;
      const off = Number(offset);
      let next = fileOffset;
      if (whence === 0) next = off;
      else if (whence === 1) next = fileOffset + off;
      else if (whence === 2) next = inputBytes.length + off;
      else return ERRNO_INVAL;
      if (next < 0) return ERRNO_INVAL;
      fileOffset = next;
      dv().setBigUint64(newOffPtr, BigInt(fileOffset), true);
      return ERRNO_SUCCESS;
    },
    fd_write(fd: number, iovsPtr: number, iovsLen: number, nwrittenPtr: number) {
      if (fd !== 1 && fd !== 2) return ERRNO_BADF;
      const view = dv();
      const mem = u8();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovsPtr + i * 8, true);
        const len = view.getUint32(iovsPtr + i * 8 + 4, true);
        logs.push(decoder.decode(mem.subarray(ptr, ptr + len)));
        total += len;
      }
      view.setUint32(nwrittenPtr, total, true);
      return ERRNO_SUCCESS;
    },
    fd_close(fd: number) {
      if (fd === FILE_FD) fileOpen = false;
      return ERRNO_SUCCESS;
    },
    fd_fdstat_set_flags() {
      return ERRNO_SUCCESS;
    },
    fd_sync() {
      return ERRNO_SUCCESS;
    },
    clock_time_get(_id: number, _precision: number, timePtr: number) {
      const ns = BigInt(Math.floor(performance.now() * 1e6));
      dv().setBigUint64(timePtr, ns, true);
      return ERRNO_SUCCESS;
    },
    clock_res_get(_id: number, resPtr: number) {
      dv().setBigUint64(resPtr, 1000n, true);
      return ERRNO_SUCCESS;
    },
    random_get(bufPtr: number, bufLen: number) {
      const tmp = new Uint8Array(bufLen);
      crypto.getRandomValues(tmp);
      u8().set(tmp, bufPtr);
      return ERRNO_SUCCESS;
    },
    sched_yield() {
      return ERRNO_SUCCESS;
    },
    poll_oneoff() {
      return ERRNO_NOSYS;
    },
    proc_exit(code: number): never {
      throw new WasiExit(code);
    },
  };

  return {
    imports: {
      wasi_snapshot_preview1: wasi as unknown as WebAssembly.ModuleImports,
    },
    bindMemory(m: WebAssembly.Memory) {
      memory = m;
    },
    getOutput() {
      return logs.join('').trim();
    },
  };
}
