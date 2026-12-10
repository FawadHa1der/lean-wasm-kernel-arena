import { describe, expect, it } from 'vitest';
import { createMemoryWasi, WasiExit } from '../wasi-shim';

describe('createMemoryWasi', () => {
  it('exposes args, env, stdin, /in/input.ndjson, stdout/stderr, and proc_exit', () => {
    const payload = new TextEncoder().encode('{"meta":{"format":"ndjson"}}\n');
    const wasi = createMemoryWasi(payload, ['checker', '/in/input.ndjson'], {
      IN: '/in/input.ndjson',
    });
    const memory = new WebAssembly.Memory({ initial: 2 });
    wasi.bindMemory(memory);
    const dv = new DataView(memory.buffer);
    const u8 = new Uint8Array(memory.buffer);
    const fn = wasi.imports.wasi_snapshot_preview1 as Record<string, (...a: number[]) => number>;

    // args_sizes_get & args_get
    expect(fn.args_sizes_get(0, 4)).toBe(0);
    expect(dv.getUint32(0, true)).toBe(2);
    expect(fn.args_get(16, 64)).toBe(0);
    const arg0Ptr = dv.getUint32(16, true);
    expect(new TextDecoder().decode(u8.subarray(arg0Ptr, arg0Ptr + 7))).toBe('checker');

    // environ_sizes_get
    expect(fn.environ_sizes_get(128, 132)).toBe(0);
    expect(dv.getUint32(128, true)).toBe(1);

    // stdin read (fd 0)
    dv.setUint32(256, 512, true);
    dv.setUint32(260, 64, true);
    expect(fn.fd_read(0, 256, 1, 264)).toBe(0);
    const nread = dv.getUint32(264, true);
    expect(nread).toBe(payload.length);
    expect(new TextDecoder().decode(u8.subarray(512, 512 + nread))).toBe(
      '{"meta":{"format":"ndjson"}}\n',
    );

    // path_open + fd_read on /in/input.ndjson (preopen fd 3)
    const nameBytes = new TextEncoder().encode('input.ndjson');
    u8.set(nameBytes, 700);
    expect(fn.path_open(3, 0, 700, nameBytes.length, 0, 0, 0, 0, 760)).toBe(0);
    const openedFd = dv.getUint32(760, true);
    expect(openedFd).toBe(4);

    dv.setUint32(800, 1024, true);
    dv.setUint32(804, 64, true);
    expect(fn.fd_read(openedFd, 800, 1, 808)).toBe(0);
    expect(dv.getUint32(808, true)).toBe(payload.length);
    expect(fn.fd_close(openedFd)).toBe(0);

    // fd_write to stderr (fd 2)
    const errMsg = new TextEncoder().encode('rejected: bad level');
    u8.set(errMsg, 1200);
    dv.setUint32(1300, 1200, true);
    dv.setUint32(1304, errMsg.length, true);
    expect(fn.fd_write(2, 1300, 1, 1308)).toBe(0);
    expect(wasi.getOutput()).toBe('rejected: bad level');

    // proc_exit throws typed WasiExit
    expect(() => fn.proc_exit(1)).toThrow(WasiExit);
    try {
      fn.proc_exit(2);
    } catch (e) {
      expect(e).toBeInstanceOf(WasiExit);
      expect((e as WasiExit).code).toBe(2);
    }
  });
});
