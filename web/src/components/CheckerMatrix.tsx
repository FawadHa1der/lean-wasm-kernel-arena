import { useMemo, useState } from 'react';
import type { ArenaChecker, WasmTier } from '../types';
import { formatBytes, formatMs } from '../checkers';

interface CheckerMatrixProps {
  checkers: ArenaChecker[];
  onSelectForRun?: (checkerId: string) => void;
}

const TIER_LABELS: Record<WasmTier, { label: string; cls: string }> = {
  runnable: { label: 'Live in Browser (wasm64)', cls: 'badge-accept' },
  'alias-runnable': { label: 'Covered by wasm64', cls: 'badge-accent' },
  patchable: { label: 'Patchable (Native Deps)', cls: 'badge-decline' },
  heavy: { label: 'Heavy Runtime / Emscripten', cls: 'badge-warn' },
  'non-wasm': { label: 'Non-Wasm / Native Only', cls: 'badge-neutral' },
};

const FOUR_GIB = 4 * 1024 * 1024 * 1024;

export function CheckerMatrix({ checkers, onSelectForRun }: CheckerMatrixProps) {
  const [tierFilter, setTierFilter] = useState<'all' | WasmTier>('all');
  const [langFilter, setLangFilter] = useState<string>('all');
  const [query, setQuery] = useState('');

  const languages = useMemo(() => {
    const set = new Set(checkers.map((c) => c.language));
    return ['all', ...Array.from(set).sort()];
  }, [checkers]);

  const counts = useMemo(() => {
    const m: Record<string, number> = { all: checkers.length };
    for (const c of checkers) {
      m[c.wasm.tier] = (m[c.wasm.tier] || 0) + 1;
    }
    return m;
  }, [checkers]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return checkers.filter((c) => {
      if (tierFilter !== 'all' && c.wasm.tier !== tierFilter) return false;
      if (langFilter !== 'all' && c.language !== langFilter) return false;
      if (q && !`${c.name} ${c.language} ${c.wasm.wasmTarget} ${c.wasm.notes}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [checkers, tierFilter, langFilter, query]);

  const mathlibOver4G = checkers.filter((c) => (c.stats.mathlibRssBytes ?? 0) > FOUR_GIB).length;
  const mathlibTested = checkers.filter((c) => c.stats.mathlibRssBytes != null).length;

  return (
    <div className="stage-stack">
      <div className="stat-row">
        <div className="stat-card">
          <div className="stat-label">Total Arena Checkers</div>
          <div className="stat-value">{checkers.length}</div>
          <div className="stat-sub">Synced from arena.lean-lang.org</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Live in Browser (wasm64)</div>
          <div className="stat-value">{counts.runnable || 0}</div>
          <div className="stat-sub">Zero upstream patches, dual wasm64+32</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Patchable / Heavy</div>
          <div className="stat-value">{(counts.patchable || 0) + (counts.heavy || 0)}</div>
          <div className="stat-sub">Blocked by mimalloc, mmap, stacker, or runtime</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Exceed 4 GiB on Mathlib</div>
          <div className="stat-value">
            {mathlibOver4G}/{mathlibTested}
          </div>
          <div className="stat-sub">Why Memory64 (wasm64) matters for large exports</div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">All {checkers.length} Lean Kernel Arena Checkers — Wasm64 Feasibility Audit</h2>
          <div className="action-group">
            <input
              type="search"
              className="search-input"
              style={{ width: 220 }}
              placeholder="Search checker, crate, blocker..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              className="arch-select"
              value={langFilter}
              onChange={(e) => setLangFilter(e.target.value)}
              aria-label="Filter by language"
            >
              {languages.map((l) => (
                <option key={l} value={l}>
                  {l === 'all' ? 'All languages' : l}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="sidebar-controls" style={{ borderBottom: '1px solid var(--border)' }}>
          <div className="filter-pills">
            {(['all', 'runnable', 'patchable', 'heavy', 'non-wasm'] as const).map((t) => (
              <button
                key={t}
                type="button"
                className={`pill ${tierFilter === t ? 'active' : ''}`}
                onClick={() => setTierFilter(t)}
              >
                {t === 'all' ? 'All' : TIER_LABELS[t].label} ({counts[t] || 0})
              </button>
            ))}
          </div>
        </div>

        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Checker</th>
                <th>Lang</th>
                <th>Wasm64 Status</th>
                <th>Arena Score (✋ / 👍)</th>
                <th>Mathlib Native RSS</th>
                <th>Empirical Findings &amp; Blockers</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => {
                const tierInfo = TIER_LABELS[c.wasm.tier];
                const over4G = (c.stats.mathlibRssBytes ?? 0) > FOUR_GIB;
                return (
                  <tr key={c.name}>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <strong className="mono" style={{ fontSize: 13 }}>
                          {c.url ? (
                            <a href={c.url} target="_blank" rel="noreferrer">
                              {c.name}
                            </a>
                          ) : (
                            c.name
                          )}
                        </strong>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                          {c.version}
                        </span>
                      </div>
                    </td>
                    <td className="mono">{c.language}</td>
                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' }}>
                        <span className={`badge ${tierInfo.cls}`}>{tierInfo.label}</span>
                        {c.wasm.tier === 'runnable' && onSelectForRun && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onSelectForRun(c.name)}
                          >
                            Open in Runner
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="mono">
                      <div>
                        ✋ {c.stats.rejectOk}
                        {c.stats.rejectWrong > 0 && (
                          <span style={{ color: 'var(--reject)', fontWeight: 600 }}> ({c.stats.rejectWrong}❌)</span>
                        )}
                      </div>
                      <div>
                        👍 {c.stats.acceptOk}
                        {c.stats.acceptWrong > 0 && (
                          <span style={{ color: 'var(--reject)', fontWeight: 600 }}> ({c.stats.acceptWrong}❌)</span>
                        )}
                      </div>
                    </td>
                    <td className="mono">
                      {c.stats.mathlibRssBytes ? (
                        <div>
                          <span className={`badge ${over4G ? 'badge-warn' : 'badge-accept'}`}>
                            {formatBytes(c.stats.mathlibRssBytes)}
                          </span>
                          <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 3 }}>
                            {formatMs((c.stats.mathlibWallSec ?? 0) * 1000)}
                          </div>
                        </div>
                      ) : (
                        <span style={{ color: 'var(--ink-muted)' }}>—</span>
                      )}
                    </td>
                    <td style={{ maxWidth: 440 }}>
                      <div className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 3 }}>
                        {c.wasm.wasmTarget}
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>{c.wasm.notes}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
