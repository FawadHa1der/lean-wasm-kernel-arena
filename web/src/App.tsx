import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ArenaCatalog,
  ArenaTest,
  BrowserCapabilities,
  BuiltinWasmChecker,
  CheckerRunResult,
  RunStatus,
} from './types';
import { BUILTIN_WASM_CHECKERS, formatBytes, formatMs } from './checkers';
import { detectBrowserCapabilities } from './runtime/capabilities';
import { fetchTestBytes, runCheckerInWorker } from './runtime/coordinator';
import { CheckerMatrix } from './components/CheckerMatrix';
import { LearningsByo } from './components/LearningsByo';

type ActiveTab = 'runner' | 'matrix' | 'learnings';

interface BatchRow {
  testName: string;
  expected: string;
  results: Record<string, CheckerRunResult>;
}

const GROUPS = ['all', 'bugs', 'other', 'tutorial', 'perf', 'corpus', 'corner-cases'] as const;

function statusBadge(status: RunStatus): { text: string; cls: string } {
  switch (status) {
    case 'accepted':
      return { text: '👍 Accepted', cls: 'badge-accept' };
    case 'rejected':
      return { text: '✋ Rejected', cls: 'badge-reject' };
    case 'declined':
      return { text: '🚫 Declined', cls: 'badge-decline' };
    case 'stack_overflow':
      return { text: '💥 Stack Overflow', cls: 'badge-warn' };
    case 'oom':
      return { text: '💥 Out of Memory', cls: 'badge-warn' };
    case 'timeout':
      return { text: '⌛ Timeout', cls: 'badge-warn' };
    case 'running':
      return { text: '⏳ Running…', cls: 'badge-accent' };
    case 'error':
      return { text: '💥 Error', cls: 'badge-reject' };
    default:
      return { text: 'Idle', cls: 'badge-neutral' };
  }
}

function expectedBadge(outcome: ArenaTest['outcome']): { text: string; cls: string } {
  if (outcome === 'accept') return { text: '👍 Expected: Accept', cls: 'badge-accept' };
  if (outcome === 'reject') return { text: '✋ Expected: Reject', cls: 'badge-reject' };
  return { text: '🤷 Expected: Either', cls: 'badge-neutral' };
}

export default function App() {
  const [caps] = useState<BrowserCapabilities>(() => detectBrowserCapabilities());
  const [preferredMode, setPreferredMode] = useState<'auto' | 'wasm64' | 'wasm32'>('auto');
  const [activeTab, setActiveTab] = useState<ActiveTab>('runner');

  const [catalog, setCatalog] = useState<ArenaCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [liveSyncStatus, setLiveSyncStatus] = useState<string>('Bundled snapshot');

  // Proof selection & filtering
  const [groupFilter, setGroupFilter] = useState<string>('bugs');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showUnrunnable, setShowUnrunnable] = useState<boolean>(false);
  const [selectedTestName, setSelectedTestName] = useState<string>('bugs/nat-rec-k-lie');

  // Custom / mutated NDJSON state
  const [customUpload, setCustomUpload] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [showEditor, setShowEditor] = useState<boolean>(false);
  const [editorText, setEditorText] = useState<string>('');
  const [editorDirty, setEditorDirty] = useState<boolean>(false);

  // Checkers state
  const [customCheckers, setCustomCheckers] = useState<BuiltinWasmChecker[]>([]);
  const allCheckers = useMemo(
    () => [...BUILTIN_WASM_CHECKERS, ...customCheckers],
    [customCheckers],
  );
  const [selectedCheckerIds, setSelectedCheckerIds] = useState<string[]>(() =>
    BUILTIN_WASM_CHECKERS.map((c) => c.id),
  );
  const [timeoutSec, setTimeoutSec] = useState<number>(30);

  // Live single-proof results
  const [results, setResults] = useState<Record<string, CheckerRunResult>>({});
  const [runningSingle, setRunningSingle] = useState<boolean>(false);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);

  // Batch suite runner
  const [batchRows, setBatchRows] = useState<BatchRow[]>([]);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const fileUploadRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetch('arena-catalog.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data: ArenaCatalog) => {
        setCatalog(data);
        const defaultExists = data.tests.some((t) => t.name === 'bugs/nat-rec-k-lie' && t.runnable);
        if (!defaultExists) {
          const first = data.tests.find((t) => t.runnable);
          if (first) setSelectedTestName(first.name);
        }
      })
      .catch((err) => setCatalogError(String(err)));
  }, []);

  const selectedTest: ArenaTest | null = useMemo(() => {
    if (!catalog) return null;
    return catalog.tests.find((t) => t.name === selectedTestName) || null;
  }, [catalog, selectedTestName]);

  // Load NDJSON text into editor when opened or test changed
  useEffect(() => {
    if (!showEditor) return;
    let cancelled = false;
    const load = async () => {
      if (customUpload) {
        const text =
          customUpload.bytes.length <= 2 * 1024 * 1024
            ? new TextDecoder().decode(customUpload.bytes)
            : `// File too large to edit inline (${formatBytes(customUpload.bytes.length)}).`;
        if (!cancelled) {
          setEditorText(text);
          setEditorDirty(false);
        }
        return;
      }
      if (selectedTest?.runnable && selectedTest.url) {
        if (selectedTest.size > 2 * 1024 * 1024) {
          if (!cancelled) {
            setEditorText(
              `// ${selectedTest.name} is ${selectedTest.sizeStr} (> 2 MiB); inline editing disabled to keep UI fast.`,
            );
            setEditorDirty(false);
          }
          return;
        }
        try {
          const bytes = await fetchTestBytes(selectedTest.url);
          if (!cancelled) {
            setEditorText(new TextDecoder().decode(bytes));
            setEditorDirty(false);
          }
        } catch {
          if (!cancelled) setEditorText('// Failed to load NDJSON text.');
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [showEditor, selectedTest, customUpload]);

  const filteredTests = useMemo(() => {
    if (!catalog) return [];
    const q = searchQuery.trim().toLowerCase();
    return catalog.tests.filter((t) => {
      if (!showUnrunnable && !t.runnable) return false;
      if (groupFilter !== 'all' && t.group !== groupFilter) return false;
      if (q && !`${t.name} ${t.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [catalog, showUnrunnable, groupFilter, searchQuery]);

  const groupCounts = useMemo(() => {
    if (!catalog) return {};
    const m: Record<string, number> = { all: 0 };
    for (const t of catalog.tests) {
      if (!showUnrunnable && !t.runnable) continue;
      m.all++;
      m[t.group] = (m[t.group] || 0) + 1;
    }
    return m;
  }, [catalog, showUnrunnable]);

  const handleLiveSync = async () => {
    setLiveSyncStatus('Syncing live from arena.lean-lang.org…');
    try {
      const res = await fetch('https://arena.lean-lang.org/results.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const live = await res.json();
      setCatalog((prev) => {
        if (!prev) return prev;
        const liveResultsByTest: Record<string, Record<string, { status: string; correctness: string; wall_time: number | null; max_rss: number | null }>> = {};
        const keep = new Set(['official', 'sieve', 'kefir', 'kefir-wasm', 'con-ron', 'nanoda', 'kiota', 'gruszka', 'pestka-wasm', 'evmlean']);
        for (const r of live.results || []) {
          if (keep.has(r.checker)) {
            (liveResultsByTest[r.test] ||= {})[r.checker] = {
              status: r.status,
              correctness: r.correctness,
              wall_time: r.wall_time ?? null,
              max_rss: r.max_rss ?? null,
            };
          }
        }
        return {
          ...prev,
          meta: {
            ...prev.meta,
            arenaMeta: live.meta || prev.meta.arenaMeta,
          },
          tests: prev.tests.map((t) => ({
            ...t,
            baseline: liveResultsByTest[t.name] || t.baseline,
          })),
        };
      });
      setLiveSyncStatus(`Live synced (${new Date().toLocaleTimeString()})`);
    } catch (err) {
      setLiveSyncStatus(`Live sync failed (${err instanceof Error ? err.message : 'CORS/network'})`);
    }
  };

  const toggleChecker = (id: string) => {
    setSelectedCheckerIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const cancelRunning = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setRunningSingle(false);
    setBatchProgress(null);
  };

  const getActiveInputBytes = async (): Promise<{ name: string; bytes: Uint8Array } | null> => {
    if (showEditor && editorDirty && !editorText.startsWith('// ')) {
      const label = customUpload ? `${customUpload.name} (edited)` : `${selectedTestName} (edited)`;
      return { name: label, bytes: new TextEncoder().encode(editorText) };
    }
    if (customUpload) return customUpload;
    if (!selectedTest?.runnable || !selectedTest.url) return null;
    const bytes = await fetchTestBytes(selectedTest.url);
    return { name: selectedTest.name, bytes };
  };

  const runSelectedCheckers = async () => {
    const activeCheckers = allCheckers.filter((c) => selectedCheckerIds.includes(c.id));
    if (activeCheckers.length === 0) return;

    const input = await getActiveInputBytes();
    if (!input) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setRunningSingle(true);
    setBatchRows([]);

    const initial: Record<string, CheckerRunResult> = {};
    for (const c of activeCheckers) {
      initial[c.id] = {
        checkerId: c.id,
        testName: input.name,
        status: 'running',
        exitCode: null,
        durationMs: 0,
        peakMemoryBytes: 0,
        archUsed: caps.memory64 && preferredMode !== 'wasm32' ? 'wasm64' : 'wasm32',
        log: '',
      };
    }
    setResults(initial);

    await Promise.all(
      activeCheckers.map(async (checker) => {
        const res = await runCheckerInWorker({
          checker,
          testName: input.name,
          inputBytes: input.bytes,
          preferredMode,
          browserSupportsMemory64: caps.memory64,
          timeoutMs: timeoutSec * 1000,
          signal: ac.signal,
        });
        setResults((prev) => ({ ...prev, [checker.id]: res }));
      }),
    );

    setRunningSingle(false);
  };

  const runBatchGroup = async (limit: number) => {
    const activeCheckers = allCheckers.filter((c) => selectedCheckerIds.includes(c.id));
    const runnableInView = filteredTests.filter((t) => t.runnable && t.url).slice(0, limit);
    if (activeCheckers.length === 0 || runnableInView.length === 0) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setBatchRows([]);
    setBatchProgress({ done: 0, total: runnableInView.length });

    for (let i = 0; i < runnableInView.length; i++) {
      if (ac.signal.aborted) break;
      const t = runnableInView[i];
      const bytes = await fetchTestBytes(t.url!);
      const rowRes: Record<string, CheckerRunResult> = {};
      await Promise.all(
        activeCheckers.map(async (checker) => {
          const res = await runCheckerInWorker({
            checker,
            testName: t.name,
            inputBytes: bytes,
            preferredMode,
            browserSupportsMemory64: caps.memory64,
            timeoutMs: timeoutSec * 1000,
            signal: ac.signal,
          });
          rowRes[checker.id] = res;
        }),
      );
      if (ac.signal.aborted) break;
      setBatchRows((prev) => [...prev, { testName: t.name, expected: t.outcome, results: rowRes }]);
      setBatchProgress({ done: i + 1, total: runnableInView.length });
    }
    setBatchProgress(null);
  };

  const handleUploadNdjson = async (file: File) => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    setCustomUpload({ name: file.name, bytes });
    setResults({});
    setBatchRows([]);
  };

  // Detect disagreements across finished checkers
  const divergenceSummary = useMemo(() => {
    const finished = Object.values(results).filter(
      (r) => r.status === 'accepted' || r.status === 'rejected',
    );
    const verdicts = new Set(finished.map((r) => r.status));
    if (verdicts.size > 1) {
      return 'Divergence detected: checkers disagreed on Accept vs Reject for this input!';
    }
    return null;
  }, [results]);

  const effectiveArchLabel =
    preferredMode === 'wasm64'
      ? 'wasm64 (Forced)'
      : preferredMode === 'wasm32'
        ? 'wasm32 (Forced)'
        : caps.memory64
          ? 'wasm64 (Auto)'
          : 'wasm32 (Auto Fallback)';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <h1 className="brand-title">
              Lean Kernel Arena
              <span className="brand-tag">Wasm64 Browser Edition</span>
            </h1>
            <div className="brand-sub">
              Independent Lean 4 proof checkers compiled to WebAssembly Memory64 &amp; executed live in Web Workers
            </div>
          </div>

          <div className="cap-strip">
            <span className={`cap-chip ${caps.memory64 ? 'ok' : 'no'}`}>
              Memory64: {caps.memory64 ? 'Supported (up to 16 GiB)' : 'Unsupported (4 GiB wasm32)'}
            </span>
            <span className={`cap-chip ${caps.simd128 ? 'ok' : 'no'}`}>
              SIMD128: {caps.simd128 ? 'On' : 'Off'}
            </span>
            <select
              id="arch-mode-select"
              className="arch-select"
              value={preferredMode}
              onChange={(e) => setPreferredMode(e.target.value as 'auto' | 'wasm64' | 'wasm32')}
              aria-label="Target Wasm architecture"
            >
              <option value="auto">Target: Auto ({caps.memory64 ? 'wasm64' : 'wasm32'})</option>
              <option value="wasm64">Target: Force wasm64 (Memory64)</option>
              <option value="wasm32">Target: Force wasm32 (4 GiB)</option>
            </select>
          </div>
        </div>
      </header>

      <nav className="nav-bar" aria-label="Primary navigation">
        <div className="nav-inner">
          <div className="tabs">
            <button
              id="tab-runner"
              type="button"
              className={`tab-btn ${activeTab === 'runner' ? 'active' : ''}`}
              onClick={() => setActiveTab('runner')}
            >
              Interactive Runner
              <span className="tab-count">{catalog?.meta.runnableTests ?? 238} proofs</span>
            </button>
            <button
              id="tab-matrix"
              type="button"
              className={`tab-btn ${activeTab === 'matrix' ? 'active' : ''}`}
              onClick={() => setActiveTab('matrix')}
            >
              All Arena Checkers
              <span className="tab-count">{catalog?.meta.totalCheckers ?? 41}</span>
            </button>
            <button
              id="tab-learnings"
              type="button"
              className={`tab-btn ${activeTab === 'learnings' ? 'active' : ''}`}
              onClick={() => setActiveTab('learnings')}
            >
              BYO Checker &amp; Wasm64 Learnings
            </button>
          </div>

          <div className="sync-meta">
            <span>{liveSyncStatus}</span>
            <button id="btn-live-sync" type="button" className="btn btn-sm" onClick={handleLiveSync}>
              Sync arena.lean-lang.org
            </button>
          </div>
        </div>
      </nav>

      <main className="main-wrap">
        {catalogError && (
          <div className="notice divergence" style={{ marginBottom: 16 }}>
            Failed to load arena-catalog.json: {catalogError}
          </div>
        )}

        {activeTab === 'runner' && (
          <div className="workbench-grid">
            {/* Left Rail: Proof Selector */}
            <aside className="panel" aria-label="Arena proof suite">
              <div className="panel-header">
                <h2 className="panel-title">Arena Proofs</h2>
                <button
                  id="btn-upload-ndjson"
                  type="button"
                  className="btn btn-sm"
                  onClick={() => fileUploadRef.current?.click()}
                >
                  Upload .ndjson
                </button>
                <input
                  ref={fileUploadRef}
                  type="file"
                  accept=".ndjson,.json,.txt"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadNdjson(f);
                  }}
                />
              </div>

              <div className="sidebar-controls">
                <input
                  id="proof-search"
                  type="search"
                  className="search-input"
                  placeholder="Filter proofs (e.g. nat-rec, prelude, quot)..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />

                <div className="filter-pills">
                  {GROUPS.map((g) => {
                    const count = groupCounts[g] || 0;
                    if (g !== 'all' && count === 0) return null;
                    return (
                      <button
                        key={g}
                        type="button"
                        className={`pill ${groupFilter === g ? 'active' : ''}`}
                        onClick={() => setGroupFilter(g)}
                      >
                        {g} ({count})
                      </button>
                    );
                  })}
                </div>

                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={showUnrunnable}
                    onChange={(e) => setShowUnrunnable(e.target.checked)}
                  />
                  Show non-bundled large corpora &amp; either tests (+40)
                </label>
              </div>

              <div className="proof-list">
                {customUpload && (
                  <button
                    type="button"
                    className="proof-item selected"
                    onClick={() => {}}
                  >
                    <div className="proof-item-top">
                      <span className="proof-name">📄 {customUpload.name}</span>
                      <span className="badge badge-accent">Local</span>
                    </div>
                    <div className="proof-meta">
                      <span>{formatBytes(customUpload.bytes.length)}</span>
                      <span
                        role="button"
                        tabIndex={0}
                        style={{ color: 'var(--reject)', textDecoration: 'underline' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setCustomUpload(null);
                        }}
                      >
                        Clear
                      </span>
                    </div>
                  </button>
                )}

                {filteredTests.map((t) => {
                  const isSel = !customUpload && t.name === selectedTestName;
                  return (
                    <button
                      key={t.name}
                      type="button"
                      className={`proof-item ${isSel ? 'selected' : ''} ${!t.runnable ? 'unrunnable' : ''}`}
                      onClick={() => {
                        setCustomUpload(null);
                        setSelectedTestName(t.name);
                        setResults({});
                      }}
                    >
                      <div className="proof-item-top">
                        <span className="proof-name">{t.name}</span>
                        <span
                          className={`badge ${
                            t.outcome === 'accept'
                              ? 'badge-accept'
                              : t.outcome === 'reject'
                                ? 'badge-reject'
                                : 'badge-neutral'
                          }`}
                        >
                          {t.outcome === 'accept' ? '👍' : t.outcome === 'reject' ? '✋' : '🤷'}
                        </span>
                      </div>
                      <div className="proof-meta">
                        <span>{t.sizeStr}</span>
                        <span>{t.lines.toLocaleString()} lines</span>
                        {!t.runnable && <span>not bundled</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Stage: Proof Inspector + Live Wasm64 Runner */}
            <section className="stage-stack" aria-label="Wasm64 execution workbench">
              {/* Selected Proof Card */}
              <div className="panel">
                <div className="panel-body">
                  {customUpload ? (
                    <div className="proof-hero">
                      <div>
                        <h2 className="proof-hero-title">
                          {customUpload.name}
                          <span className="badge badge-accent">Local Upload</span>
                        </h2>
                        <p className="proof-desc">
                          Running directly from browser memory ({formatBytes(customUpload.bytes.length)}). Nothing is
                          transmitted over the network.
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setShowEditor((v) => !v)}
                      >
                        {showEditor ? 'Hide NDJSON' : 'Inspect / Edit NDJSON'}
                      </button>
                    </div>
                  ) : selectedTest ? (
                    <>
                      <div className="proof-hero">
                        <div>
                          <h2 className="proof-hero-title">
                            {selectedTest.name}
                            <span className={`badge ${expectedBadge(selectedTest.outcome).cls}`}>
                              {expectedBadge(selectedTest.outcome).text}
                            </span>
                            {!selectedTest.runnable && (
                              <span className="badge badge-warn">Not Bundled in Browser</span>
                            )}
                          </h2>
                          <p className="proof-desc">
                            {selectedTest.description || 'Lean 4 export test case from leanprover/lean-kernel-arena.'}
                          </p>
                        </div>

                        {selectedTest.runnable && (
                          <button
                            id="btn-toggle-editor"
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setShowEditor((v) => !v)}
                          >
                            {showEditor ? 'Hide NDJSON' : 'Inspect / Mutate NDJSON'}
                          </button>
                        )}
                      </div>

                      <div className="meta-grid">
                        <span>
                          Size: <strong>{selectedTest.sizeStr}</strong>
                        </span>
                        <span>
                          Lines: <strong>{selectedTest.lines.toLocaleString()}</strong>
                        </span>
                        <span>
                          Lean: <strong>{selectedTest.leanVersion || '—'}</strong>
                        </span>
                        <span>
                          lean4export: <strong>{selectedTest.exportVersion || '—'}</strong>
                        </span>
                        <span>
                          Mode: <strong>{effectiveArchLabel}</strong>
                        </span>
                      </div>

                      {!selectedTest.runnable && (
                        <div className="notice" style={{ marginTop: 12 }}>
                          <strong>Why this test is not bundled:</strong> {selectedTest.runnableReason}. If you have this
                          export locally, use <em>Upload .ndjson</em> on the left to test it under Memory64 (wasm64).
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="notice">Loading Arena catalog…</div>
                  )}

                  {showEditor && (
                    <div style={{ marginTop: 14 }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 6,
                        }}
                      >
                        <span className="stat-label">
                          Live NDJSON Buffer {editorDirty ? '(Modified — click Run to test mutation)' : ''}
                        </span>
                        {editorDirty && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setShowEditor(false);
                              setTimeout(() => setShowEditor(true), 0);
                            }}
                          >
                            Reset Original
                          </button>
                        )}
                      </div>
                      <textarea
                        className="ndjson-editor"
                        value={editorText}
                        onChange={(e) => {
                          setEditorText(e.target.value);
                          setEditorDirty(true);
                        }}
                        spellCheck={false}
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Execution Controls & Results */}
              <div className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">In-Browser Wasm64 / Wasm32 Checkers</h2>
                  <div className="action-group">
                    <label className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                      Timeout:
                    </label>
                    <select
                      className="arch-select"
                      value={timeoutSec}
                      onChange={(e) => setTimeoutSec(Number(e.target.value))}
                    >
                      <option value={10}>10s</option>
                      <option value={30}>30s</option>
                      <option value={60}>60s</option>
                      <option value={180}>3 min</option>
                    </select>
                  </div>
                </div>

                <div className="panel-body">
                  <div className="checker-selector">
                    {allCheckers.map((c) => {
                      const checked = selectedCheckerIds.includes(c.id);
                      return (
                        <label
                          key={c.id}
                          className={`checker-toggle ${checked ? 'checked' : ''}`}
                          title={c.tagline}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleChecker(c.id)}
                          />
                          <strong>{c.displayName}</strong>
                          <code>{c.language}</code>
                        </label>
                      );
                    })}
                  </div>

                  <div className="action-bar">
                    <div className="action-group">
                      <button
                        id="btn-run-selected"
                        type="button"
                        className="btn btn-primary"
                        disabled={
                          runningSingle ||
                          batchProgress !== null ||
                          selectedCheckerIds.length === 0 ||
                          (!customUpload && !selectedTest?.runnable)
                        }
                        onClick={runSelectedCheckers}
                      >
                        {runningSingle ? 'Running in Web Workers…' : 'Run Selected Checkers'}
                      </button>

                      <button
                        id="btn-run-batch-10"
                        type="button"
                        className="btn"
                        disabled={runningSingle || batchProgress !== null || selectedCheckerIds.length === 0}
                        onClick={() => runBatchGroup(10)}
                        title="Run the first 10 runnable proofs in the current filter across all selected checkers"
                      >
                        Run Batch (10 from {groupFilter})
                      </button>

                      <button
                        id="btn-run-batch-all"
                        type="button"
                        className="btn"
                        disabled={runningSingle || batchProgress !== null || selectedCheckerIds.length === 0}
                        onClick={() => runBatchGroup(50)}
                        title="Run up to 50 runnable proofs in the current filter"
                      >
                        Run Batch (up to 50)
                      </button>
                    </div>

                    {(runningSingle || batchProgress !== null) && (
                      <button type="button" className="btn btn-danger" onClick={cancelRunning}>
                        Abort Workers
                      </button>
                    )}
                  </div>

                  {divergenceSummary && (
                    <div className="notice divergence" style={{ marginTop: 14 }}>
                      {divergenceSummary}
                    </div>
                  )}

                  {batchProgress && (
                    <div style={{ marginTop: 14 }}>
                      <div className="mono" style={{ fontSize: 12, marginBottom: 6 }}>
                        Batch progress: {batchProgress.done} / {batchProgress.total} proofs…
                      </div>
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{ width: `${(batchProgress.done / batchProgress.total) * 100}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Single-Proof Live Results Table */}
                {Object.keys(results).length > 0 && (
                  <div className="data-table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Checker</th>
                          <th>Target</th>
                          <th>Browser Verdict</th>
                          <th>Arena CI Baseline</th>
                          <th>Browser Time</th>
                          <th>Peak Wasm Mem</th>
                          <th>Diagnostics</th>
                        </tr>
                      </thead>
                      <tbody>
                        {allCheckers
                          .filter((c) => results[c.id])
                          .map((c) => {
                            const r = results[c.id];
                            const sb = statusBadge(r.status);
                            const ci = !customUpload && !editorDirty ? selectedTest?.baseline?.[c.id] : undefined;
                            const parityOk = ci && r.status !== 'running' ? ci.status === r.status : null;
                            const expanded = !!expandedLogs[c.id];
                            return (
                              <tr key={c.id}>
                                <td>
                                  <strong className="mono">{c.displayName}</strong>
                                  <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{c.tagline}</div>
                                </td>
                                <td>
                                  <span className={`badge ${r.archUsed === 'wasm64' ? 'badge-accent' : 'badge-neutral'}`}>
                                    {r.archUsed}
                                  </span>
                                </td>
                                <td>
                                  <span className={`badge ${sb.cls}`}>{sb.text}</span>
                                </td>
                                <td className="mono">
                                  {ci ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                                      <span>
                                        {ci.status}{' '}
                                        {ci.wall_time != null ? `(${formatMs(ci.wall_time * 1000)})` : ''}
                                      </span>
                                      {parityOk !== null && (
                                        <span className={`badge ${parityOk ? 'badge-accept' : 'badge-warn'}`}>
                                          {parityOk ? 'Matches CI' : 'Differs from CI'}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span style={{ color: 'var(--ink-muted)' }}>—</span>
                                  )}
                                </td>
                                <td className="mono">{r.status === 'running' ? '…' : formatMs(r.durationMs)}</td>
                                <td className="mono">
                                  {r.peakMemoryBytes > 0 ? formatBytes(r.peakMemoryBytes) : '—'}
                                </td>
                                <td>
                                  {r.log ? (
                                    <div>
                                      <button
                                        type="button"
                                        className="btn btn-sm"
                                        onClick={() =>
                                          setExpandedLogs((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                                        }
                                      >
                                        {expanded ? 'Hide log' : 'View log'}
                                      </button>
                                      {expanded && <pre className="log-box">{r.log}</pre>}
                                    </div>
                                  ) : (
                                    <span className="mono" style={{ color: 'var(--ink-muted)' }}>
                                      —
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Batch Suite Results Matrix */}
                {batchRows.length > 0 && (
                  <div style={{ borderTop: '1px solid var(--border)' }}>
                    <div className="panel-header">
                      <h3 className="panel-title">
                        Batch Conformance Results ({batchRows.length} proofs completed)
                      </h3>
                    </div>
                    <div className="data-table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Proof</th>
                            <th>Expected</th>
                            {allCheckers
                              .filter((c) => selectedCheckerIds.includes(c.id))
                              .map((c) => (
                                <th key={c.id}>{c.displayName}</th>
                              ))}
                          </tr>
                        </thead>
                        <tbody>
                          {batchRows.map((row) => (
                            <tr key={row.testName}>
                              <td className="mono">{row.testName}</td>
                              <td className="mono">
                                {row.expected === 'accept' ? '👍' : row.expected === 'reject' ? '✋' : '🤷'}
                              </td>
                              {allCheckers
                                .filter((c) => selectedCheckerIds.includes(c.id))
                                .map((c) => {
                                  const res = row.results[c.id];
                                  if (!res) return <td key={c.id}>—</td>;
                                  const sb = statusBadge(res.status);
                                  return (
                                    <td key={c.id} className="mono">
                                      <span className={`badge ${sb.cls}`}>{sb.text}</span>
                                      <div style={{ fontSize: 10.5, color: 'var(--ink-muted)', marginTop: 2 }}>
                                        {formatMs(res.durationMs)} · {res.archUsed}
                                      </div>
                                    </td>
                                  );
                                })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {activeTab === 'matrix' && catalog && (
          <CheckerMatrix
            checkers={catalog.checkers}
            onSelectForRun={(checkerId) => {
              if (!selectedCheckerIds.includes(checkerId)) {
                setSelectedCheckerIds((prev) => [...prev, checkerId]);
              }
              setActiveTab('runner');
            }}
          />
        )}

        {activeTab === 'learnings' && (
          <LearningsByo
            customCheckers={customCheckers}
            onAddCustomChecker={(checker) => {
              setCustomCheckers((prev) => [...prev, checker]);
              setSelectedCheckerIds((prev) => [...prev, checker.id]);
            }}
            onRemoveCustomChecker={(id) => {
              setCustomCheckers((prev) => prev.filter((c) => c.id !== id));
              setSelectedCheckerIds((prev) => prev.filter((x) => x !== id));
            }}
          />
        )}
      </main>

      <footer className="footer">
        Data &amp; test suite sourced from{' '}
        <a href="https://arena.lean-lang.org/" target="_blank" rel="noreferrer">
          Lean Kernel Arena
        </a>{' '}
        (
        <a href="https://github.com/leanprover/lean-kernel-arena" target="_blank" rel="noreferrer">
          leanprover/lean-kernel-arena
        </a>
        ). All proof checking runs locally inside your browser via WebAssembly Web Workers.
      </footer>
    </div>
  );
}
