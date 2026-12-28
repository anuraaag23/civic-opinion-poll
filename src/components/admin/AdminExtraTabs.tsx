'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  AuditEvent,
  FeedbackMessage,
  FeedbackStatus,
  Party,
  RetentionSummary,
  StateVoteLeader,
  SystemDiagnostics,
} from '@/lib/types';
import { GlassCard } from '@/components/ui/GlassCard';
import { GlassBadge } from '@/components/ui/GlassBadge';
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Trash2,
  Search,
  ShieldCheck,
  Database,
  Server,
  MessageSquare,
  FileCheck2,
  Edit3,
  Save,
} from 'lucide-react';

export function AdminAuditTab({
  auditEvents,
  onRefresh,
}: {
  auditEvents: AuditEvent[];
  onRefresh: () => void;
}) {
  const [filterType, setFilterType] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [receiptQuery, setReceiptQuery] = useState('');
  const [receiptCheck, setReceiptCheck] = useState<{
    loading: boolean;
    found?: boolean;
    message?: string;
    data?: Record<string, unknown>;
  }>({ loading: false });

  const eventTypes = Array.from(new Set(auditEvents.map((e) => e.event_type))).sort();
  const filtered = auditEvents.filter((evt) => {
    if (filterType !== 'ALL' && evt.event_type !== filterType) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      evt.event_type.toLowerCase().includes(q) ||
      (evt.poll_id || '').toLowerCase().includes(q) ||
      JSON.stringify(evt.metadata_sanitized || {}).toLowerCase().includes(q)
    );
  });

  const handleVerifyReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = receiptQuery.trim().toUpperCase();
    if (!clean) return;
    setReceiptCheck({ loading: true });
    try {
      const res = await fetch(`/api/audit/verify?receipt=${encodeURIComponent(clean)}`);
      const data = await res.json();
      setReceiptCheck({
        loading: false,
        found: Boolean(res.ok && data.verified),
        message: data.error || data.status,
        data: data.verificationDetails || undefined,
      });
    } catch {
      setReceiptCheck({ loading: false, found: false, message: 'Network error verifying receipt' });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[var(--text-primary)]">Audit Logs & Ballot Receipt Ledger</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Inspect sanitized security events and verify decoupled server-issued MV-* ballot receipts (zero PII).
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="py-2 px-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs font-bold flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Logs
        </button>
      </div>

      {/* Receipt Ledger Lookup */}
      <GlassCard elevated className="space-y-3">
        <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
          <FileCheck2 className="w-4 h-4 text-emerald-500" />
          Verify Ballot Receipt in Live Ledger
        </h3>
        <form onSubmit={handleVerifyReceipt} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={receiptQuery}
            onChange={(e) => setReceiptQuery(e.target.value.toUpperCase())}
            placeholder="MV-XXXXXXXXXXXXXXXX"
            className="flex-1 px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs font-mono text-[var(--text-primary)]"
          />
          <button
            type="submit"
            disabled={receiptCheck.loading || !receiptQuery.trim()}
            className="py-2 px-4 rounded-xl bg-[var(--accent)] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
          >
            {receiptCheck.loading ? 'Checking...' : 'Check Ledger'}
          </button>
        </form>
        {!receiptCheck.loading && receiptCheck.message && (
          <div
            className={`p-3 rounded-xl text-xs border ${
              receiptCheck.found
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-500'
                : 'bg-red-500/10 border-red-500/30 text-red-500'
            }`}
          >
            <strong>{receiptCheck.found ? 'VERIFIED IN LEDGER' : 'NOT FOUND'}:</strong> {receiptCheck.message}
          </div>
        )}
      </GlassCard>

      {/* Filter Controls */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[var(--text-tertiary)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search event, poll ID, or metadata..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs text-[var(--text-primary)]"
          />
        </div>
        <select
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          className="px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs text-[var(--text-primary)]"
        >
          <option value="ALL">All Events ({auditEvents.length})</option>
          {eventTypes.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>

      {/* Events Table */}
      <GlassCard className="overflow-x-auto p-0">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border-glass)] bg-[var(--bg-surface)]">
            <tr>
              <th className="p-3 font-bold text-[var(--text-secondary)]">Timestamp</th>
              <th className="p-3 font-bold text-[var(--text-secondary)]">Event Type</th>
              <th className="p-3 font-bold text-[var(--text-secondary)]">Poll ID</th>
              <th className="p-3 font-bold text-[var(--text-secondary)]">Sanitized Metadata</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={4} className="p-8 text-center text-[var(--text-tertiary)]">
                  No audit events match the current filter.
                </td>
              </tr>
            ) : (
              filtered.map((evt) => (
                <tr key={evt.id} className="border-b border-[var(--border-glass)]/60">
                  <td className="p-3 font-mono text-[11px] whitespace-nowrap text-[var(--text-tertiary)]">
                    {new Date(evt.timestamp).toLocaleString()}
                  </td>
                  <td className="p-3">
                    <GlassBadge variant={evt.event_type.includes('failure') || evt.event_type.includes('blocked') ? 'warning' : 'neutral'}>
                      {evt.event_type}
                    </GlassBadge>
                  </td>
                  <td className="p-3 font-mono text-[11px] text-[var(--text-secondary)]">
                    {evt.poll_id || 'global'}
                  </td>
                  <td className="p-3 font-mono text-[11px] text-[var(--text-tertiary)] max-w-xs truncate">
                    {JSON.stringify(evt.metadata_sanitized || {})}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </GlassCard>
    </div>
  );
}

export function AdminFeedbackTab({ showToast }: { showToast: (msg: string, isError?: boolean) => void }) {
  const [messages, setMessages] = useState<FeedbackMessage[]>([]);
  const [statusFilter, setStatusFilter] = useState<'ALL' | FeedbackStatus>('ALL');
  const [isLoading, setIsLoading] = useState(true);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const loadMessages = useCallback(async () => {
    setIsLoading(true);
    try {
      const qs = statusFilter === 'ALL' ? '' : `?status=${statusFilter}`;
      const res = await fetch(`/api/admin/feedback${qs}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        setMessages(data.data);
      }
    } catch {
      showToast('Failed to load feedback messages', true);
    } finally {
      setIsLoading(false);
    }
  }, [statusFilter, showToast]);

  useEffect(() => {
    let cancelled = false;
    const qs = statusFilter === 'ALL' ? '' : `?status=${statusFilter}`;
    fetch(`/api/admin/feedback${qs}`)
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data.success && Array.isArray(data.data)) {
          setMessages(data.data);
        }
      })
      .catch(() => {
        if (!cancelled) showToast('Failed to load feedback messages', true);
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [statusFilter, showToast]);

  const handleUpdate = async (id: string, status?: FeedbackStatus) => {
    try {
      const res = await fetch('/api/admin/feedback', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          status,
          adminNote: noteDrafts[id],
        }),
      });
      const data = await res.json();
      if (data.success) {
        showToast('Feedback updated');
        loadMessages();
      } else {
        showToast(data.error || 'Update failed', true);
      }
    } catch {
      showToast('Update failed', true);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/admin/feedback?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showToast('Message deleted');
        loadMessages();
      }
    } catch {
      showToast('Delete failed', true);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-[var(--accent)]" />
            Citizen Feedback & Grievance Inbox
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Messages submitted via /support (never linked to voter identity or ballot selections).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ALL' | FeedbackStatus)}
            className="px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs text-[var(--text-primary)]"
          >
            <option value="ALL">All Status</option>
            <option value="OPEN">Open</option>
            <option value="RESOLVED">Resolved</option>
            <option value="ARCHIVED">Archived</option>
          </select>
          <button
            type="button"
            onClick={loadMessages}
            className="py-2 px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs font-bold cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {messages.length === 0 ? (
        <GlassCard className="p-10 text-center text-xs text-[var(--text-tertiary)]">
          {isLoading ? 'Loading feedback...' : 'No feedback or grievance messages found.'}
        </GlassCard>
      ) : (
        <div className="space-y-4">
          {messages.map((msg) => (
            <GlassCard key={msg.id} elevated className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-glass)] pb-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <GlassBadge variant={msg.status === 'OPEN' ? 'warning' : 'success'}>
                    {msg.status}
                  </GlassBadge>
                  <GlassBadge variant="neutral">{msg.category}</GlassBadge>
                  <strong className="text-[var(--text-primary)]">{msg.name}</strong>
                  {msg.email && <span className="text-[var(--text-tertiary)]">({msg.email})</span>}
                </div>
                <span className="text-[11px] font-mono text-[var(--text-tertiary)]">
                  {new Date(msg.createdAt).toLocaleString()}
                </span>
              </div>

              <p className="text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed">{msg.message}</p>

              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <input
                  type="text"
                  value={noteDrafts[msg.id] ?? msg.adminNote ?? ''}
                  onChange={(e) => setNoteDrafts({ ...noteDrafts, [msg.id]: e.target.value })}
                  placeholder="Optional internal resolution note..."
                  className="flex-1 px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)] text-xs text-[var(--text-primary)]"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleUpdate(msg.id, msg.status === 'RESOLVED' ? 'OPEN' : 'RESOLVED')}
                    className="py-2 px-3 rounded-lg bg-emerald-600 text-white font-bold text-xs cursor-pointer"
                  >
                    {msg.status === 'RESOLVED' ? 'Reopen' : 'Mark Resolved'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(msg.id)}
                    className="p-2 rounded-lg bg-red-500/10 text-red-500 cursor-pointer"
                    title="Delete message"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </GlassCard>
          ))}
        </div>
      )}
    </div>
  );
}

export function AdminHealthTab({ showToast }: { showToast: (msg: string, isError?: boolean) => void }) {
  const [diag, setDiag] = useState<SystemDiagnostics | null>(null);
  const [stateLeaders, setStateLeaders] = useState<StateVoteLeader[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isPurging, setIsPurging] = useState(false);
  const [lastPurge, setLastPurge] = useState<RetentionSummary | null>(null);

  const runDiagnostics = useCallback(async () => {
    setIsLoading(true);
    try {
      const [dRes, sRes] = await Promise.all([
        fetch('/api/admin/diagnostics'),
        fetch('/api/polls/poll-state-cm-2029/results?breakdown=states'),
      ]);
      const dData = await dRes.json();
      if (dData.success) setDiag(dData.data);
      else showToast(dData.error || 'Failed to load diagnostics', true);

      const sData = await sRes.json();
      if (sData.success && Array.isArray(sData.stateLeaders)) {
        setStateLeaders(sData.stateLeaders);
      }
    } catch {
      showToast('Diagnostics request failed', true);
    } finally {
      setIsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch('/api/admin/diagnostics').then((r) => r.json()).catch(() => null),
      fetch('/api/polls/poll-state-cm-2029/results?breakdown=states').then((r) => r.json()).catch(() => null),
    ]).then(([dData, sData]) => {
      if (cancelled) return;
      if (dData?.success) setDiag(dData.data);
      else if (dData) showToast(dData.error || 'Failed to load diagnostics', true);
      if (sData?.success && Array.isArray(sData.stateLeaders)) {
        setStateLeaders(sData.stateLeaders);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [showToast]);

  const handlePurge = async () => {
    setIsPurging(true);
    try {
      const res = await fetch('/api/admin/retention', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        setLastPurge(data.summary);
        showToast('Data retention purge completed');
        runDiagnostics();
      } else {
        showToast(data.error || 'Purge failed', true);
      }
    } catch {
      showToast('Purge request failed', true);
    } finally {
      setIsPurging(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-[var(--text-primary)] flex items-center gap-2">
            <Activity className="w-5 h-5 text-[var(--accent)]" />
            System Health, Schema & Data Retention
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Live verification of Supabase tables/columns/RPCs, WhatsApp gateway, env secrets, and retention purge.
          </p>
        </div>
        <button
          type="button"
          onClick={runDiagnostics}
          disabled={isLoading}
          className="py-2 px-4 rounded-xl bg-[var(--accent)] text-white text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Run Full Diagnostic
        </button>
      </div>

      {/* Data Retention Purge */}
      <GlassCard elevated className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h3 className="text-sm font-bold text-[var(--text-primary)] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            Automated Cryptographic Data Retention Purge
          </h3>
          <p className="text-xs text-[var(--text-secondary)]">
            Purges expired anonymous tokens, expired OTP hashes, old rate-limit buckets, revoked session nonces, and participation hashes for CLOSED/ARCHIVED polls. Daily cron runs at 03:00 UTC (`/api/cron/retention`).
          </p>
          {lastPurge && (
            <p className="text-[11px] font-mono text-emerald-500 pt-1">
              Purged: {lastPurge.expiredTokensPurged} tokens • {lastPurge.expiredOtpsPurged} OTPs • {lastPurge.expiredRateLimitsPurged} rate buckets • {lastPurge.closedPollParticipationPurged} closed-poll fingerprints ({lastPurge.storage})
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={handlePurge}
          disabled={isPurging}
          className="py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold whitespace-nowrap cursor-pointer disabled:opacity-60"
        >
          {isPurging ? 'Purging...' : 'Run Purge Now'}
        </button>
      </GlassCard>

      {diag && (
        <>
          {/* Summary Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <GlassCard className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold flex items-center gap-1.5">
                  <Database className="w-4 h-4 text-[var(--accent)]" /> Supabase
                </span>
                {diag.supabaseReachable ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                ) : (
                  <XCircle className="w-4 h-4 text-red-500" />
                )}
              </div>
              <p className="text-[var(--text-secondary)]">
                {diag.supabaseReachable ? 'Connected & reachable' : 'Unreachable or unconfigured'}
              </p>
              {diag.lastSupabaseError && (
                <p className="text-[10px] font-mono text-amber-500 break-all">{diag.lastSupabaseError}</p>
              )}
            </GlassCard>

            <GlassCard className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="font-bold flex items-center gap-1.5">
                  <Server className="w-4 h-4 text-[var(--accent)]" /> WhatsApp Gateway
                </span>
                {diag.gateway.status === 'CONNECTED' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                )}
              </div>
              <p className="font-mono text-[11px]">{diag.gateway.status}</p>
              {diag.gateway.latencyMs !== undefined && (
                <p className="text-[var(--text-tertiary)]">Latency: {diag.gateway.latencyMs}ms</p>
              )}
              {diag.gateway.error && (
                <p className="text-[10px] text-amber-500 break-all">{diag.gateway.error}</p>
              )}
            </GlassCard>

            <GlassCard className="space-y-1">
              <span className="font-bold block">Local Fallback Ledger</span>
              <p className="text-[var(--text-secondary)] font-mono text-[11px]">
                Votes: {diag.localLedger.totalLocalVotes} • Receipts: {diag.localLedger.receiptCount}
              </p>
              <p className="text-[var(--text-tertiary)] font-mono text-[11px]">
                Participation: {diag.localLedger.participationCount} • Events: {diag.localLedger.auditEventCount}
              </p>
            </GlassCard>
          </div>

          {/* Tables & Columns */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <GlassCard className="space-y-2 text-xs">
              <h3 className="font-bold text-sm pb-2 border-b border-[var(--border-glass)]">Supabase Tables</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {Object.entries(diag.tables).map(([name, info]) => (
                  <div
                    key={name}
                    className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)] flex items-center justify-between gap-2"
                  >
                    <span className="font-mono text-[11px] truncate">{name}</span>
                    {info.ok ? (
                      <span className="text-[10px] font-bold text-emerald-500 whitespace-nowrap">
                        OK ({info.rowCount ?? 0})
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold text-red-500 whitespace-nowrap">MISSING</span>
                    )}
                  </div>
                ))}
              </div>
            </GlassCard>

            <GlassCard className="space-y-3 text-xs">
              <h3 className="font-bold text-sm pb-2 border-b border-[var(--border-glass)]">RPCs & Schema Columns</h3>
              <div className="space-y-1.5">
                {Object.entries(diag.rpcs).map(([rpc, info]) => (
                  <div key={rpc} className="flex items-center justify-between p-2 rounded-lg bg-[var(--bg-surface)]">
                    <span className="font-mono text-[11px]">{rpc}()</span>
                    <span className={`text-[10px] font-bold ${info.ok ? 'text-emerald-500' : 'text-red-500'}`}>
                      {info.ok ? 'READY' : 'MISSING'}
                    </span>
                  </div>
                ))}
                {Object.entries(diag.columns).map(([tbl, info]) => (
                  <div key={tbl} className="p-2 rounded-lg bg-[var(--bg-surface)]">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px]">{tbl} columns</span>
                      <span className={`text-[10px] font-bold ${info.ok ? 'text-emerald-500' : 'text-amber-500'}`}>
                        {info.ok ? 'COMPLETE' : `${info.missing.length} MISSING`}
                      </span>
                    </div>
                    {!info.ok && (
                      <p className="text-[10px] font-mono text-amber-500 mt-1">
                        Missing: {info.missing.join(', ')} (Run src/lib/db/upgrade.sql in Supabase SQL Editor)
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </GlassCard>
          </div>

          {/* Environment Variables Checklist (Booleans Only — Zero Secret Values) */}
          <GlassCard className="space-y-2 text-xs">
            <h3 className="font-bold text-sm pb-2 border-b border-[var(--border-glass)]">
              Environment Checklist (Values Hidden)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {Object.entries(diag.env).map(([k, v]) => (
                <div
                  key={k}
                  className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)] flex items-center justify-between gap-2"
                >
                  <span className="font-mono text-[10px] truncate">{k}</span>
                  <span
                    className={`text-[10px] font-bold whitespace-nowrap ${
                      v === true ? 'text-emerald-500' : v === false ? 'text-amber-500' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {typeof v === 'boolean' ? (v ? 'SET' : 'UNSET') : v}
                  </span>
                </div>
              ))}
            </div>
          </GlassCard>
        </>
      )}

      {/* Live State-Wise CM Votes Summary */}
      <GlassCard className="space-y-3 text-xs">
        <h3 className="font-bold text-sm pb-2 border-b border-[var(--border-glass)]">
          Live State-Wise CM Poll Breakdown ({stateLeaders.length} states with votes)
        </h3>
        {stateLeaders.length === 0 ? (
          <p className="text-[var(--text-tertiary)]">No state-tagged CM votes recorded yet.</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {stateLeaders.map((st) => (
              <div
                key={st.stateCode}
                className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] flex items-center justify-between"
              >
                <div>
                  <span className="font-bold capitalize text-[var(--text-primary)]">{st.stateCode.replace(/-/g, ' ')}</span>
                  <span className="block text-[10px] text-[var(--text-tertiary)]">
                    Lead: {st.leadingShortName} ({st.leadingPercentage}%)
                  </span>
                </div>
                <span className="font-mono font-bold text-[var(--accent)]">{st.totalVotes}</span>
              </div>
            ))}
          </div>
        )}
      </GlassCard>
    </div>
  );
}

export function EditPartyModal({
  party,
  onClose,
  onSaved,
  showToast,
}: {
  party: Party;
  onClose: () => void;
  onSaved: () => void;
  showToast: (msg: string, isError?: boolean) => void;
}) {
  const [nameEn, setNameEn] = useState(party.name_en);
  const [nameHi, setNameHi] = useState(party.name_hi);
  const [shortName, setShortName] = useState(party.short_name || '');
  const [color, setColor] = useState(party.color || '#3B82F6');
  const [logoUrl, setLogoUrl] = useState(party.logo_url || '');
  const [candidateEn, setCandidateEn] = useState(party.candidate_name_en || '');
  const [candidateHi, setCandidateHi] = useState(party.candidate_name_hi || '');
  const [isActive, setIsActive] = useState(party.is_active !== false);
  const [isSaving, setIsSaving] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const res = await fetch('/api/admin/parties', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: party.id,
          name_en: nameEn,
          name_hi: nameHi,
          short_name: shortName,
          color,
          logo_url: logoUrl,
          candidate_name_en: candidateEn,
          candidate_name_hi: candidateHi,
          is_active: isActive,
        }),
      });
      const data = await res.json();
      if (data.success) {
        showToast('Party updated successfully');
        onSaved();
        onClose();
      } else {
        showToast(data.error || 'Failed to update party', true);
      }
    } catch {
      showToast('Network error updating party', true);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <form
        onSubmit={handleSave}
        className="w-full max-w-lg rounded-2xl bg-[var(--bg-primary)] border border-[var(--border-glass)] p-6 space-y-4 shadow-2xl text-xs max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between pb-2 border-b border-[var(--border-glass)]">
          <h3 className="text-base font-bold flex items-center gap-2">
            <Edit3 className="w-4 h-4 text-[var(--accent)]" />
            Edit Party ({party.id})
          </h3>
          <button type="button" onClick={onClose} className="cursor-pointer text-[var(--text-tertiary)]">
            <XCircle className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="space-y-1 block">
            <span className="font-bold text-[var(--text-secondary)]">Name (English)</span>
            <input value={nameEn} onChange={(e) => setNameEn(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)]" required />
          </label>
          <label className="space-y-1 block">
            <span className="font-bold text-[var(--text-secondary)]">Name (Hindi)</span>
            <input value={nameHi} onChange={(e) => setNameHi(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)]" required />
          </label>
          <label className="space-y-1 block">
            <span className="font-bold text-[var(--text-secondary)]">Short Code</span>
            <input value={shortName} onChange={(e) => setShortName(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)] font-mono" />
          </label>
          <label className="space-y-1 block">
            <span className="font-bold text-[var(--text-secondary)]">Brand Color</span>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="w-full h-9 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)]" />
          </label>
          <label className="space-y-1 block">
            <span className="font-bold text-[var(--text-secondary)]">Leader / Candidate (EN)</span>
            <input value={candidateEn} onChange={(e) => setCandidateEn(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)]" />
          </label>
          <label className="space-y-1 block">
            <span className="font-bold text-[var(--text-secondary)]">Leader / Candidate (HI)</span>
            <input value={candidateHi} onChange={(e) => setCandidateHi(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)]" />
          </label>
        </div>

        <label className="space-y-1 block">
          <span className="font-bold text-[var(--text-secondary)]">Logo URL</span>
          <input value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-glass)] font-mono" placeholder="/parties/bjp.png or https://..." />
        </label>

        <label className="flex items-center gap-2 font-semibold">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Active in public polls
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="py-2 px-4 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-glass)] font-bold cursor-pointer">
            Cancel
          </button>
          <button type="submit" disabled={isSaving} className="py-2 px-4 rounded-xl bg-[var(--accent)] text-white font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60">
            <Save className="w-3.5 h-3.5" />
            {isSaving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
}
