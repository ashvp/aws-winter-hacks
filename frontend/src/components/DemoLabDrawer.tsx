import { useState } from 'react';
import {
  FlaskConical,
  Zap,
  Navigation,
  AlertTriangle,
  Clock,
  RotateCcw,
  X,
  CheckCircle2,
  ShieldAlert,
} from 'lucide-react';
import type { RaceSimulationResult, RoutingGraphInfo, SystemInfo } from '@blanket-run/shared';
import { api } from '../api';

interface DemoLabDrawerProps {
  systemInfo?: SystemInfo;
  routingInfo?: RoutingGraphInfo;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
  onNavigateTab: (tab: 'runs' | 'map' | 'hubs' | 'shelters' | 'activity') => void;
}

export function DemoLabDrawer({
  systemInfo,
  routingInfo,
  onClose,
  onRefresh,
  onToast,
  onNavigateTab,
}: DemoLabDrawerProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [raceResult, setRaceResult] = useState<RaceSimulationResult | null>(null);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Demo action failed', 'err');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-2 sm:p-4">
      <div className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-amber-500/40 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-5 w-5 text-amber-400" />
            <div>
              <h3 className="font-semibold text-white">Demo Lab & Conflict Simulator</h3>
              <p className="text-[11px] text-slate-400">
                Prove concurrency locking, GPS tracking & mid-route rerouting live
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-2.5 p-4">
          {systemInfo && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5 text-[11px] text-slate-400 space-y-1">
              <div className="font-semibold text-slate-300">Active Hybrid Architecture</div>
              <div>
                PostgreSQL:{' '}
                <span className="font-mono text-emerald-300">{systemInfo.dbMode}</span>
              </div>
              <div>
                GPS Telemetry:{' '}
                <span className="font-mono text-sky-300">{systemInfo.gpsStoreMode}</span>
              </div>
              <div>
                Maps & Nav:{' '}
                <span className="font-mono text-violet-300">{systemInfo.locationMode}</span>
              </div>
              {routingInfo && (
                <div>
                  Routing Engine:{' '}
                  <span className="font-mono text-amber-300">
                    {routingInfo.algorithm} ({routingInfo.nodeCount} nodes, {routingInfo.edgeCount}{' '}
                    edges, {routingInfo.computeMs}ms)
                  </span>
                </div>
              )}
            </div>
          )}

          {/* 1. Race Condition Simulator */}
          <button
            disabled={busy !== null}
            onClick={() =>
              runAction('race', async () => {
                const res = await api.demoSimulateRace();
                setRaceResult(res);
                onToast(`Race test complete on ${res.bundleShortCode}: 1 won, 1 blocked (409)!`, 'ok');
              })
            }
            className="w-full flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-left hover:bg-amber-500/15 disabled:opacity-50"
          >
            <Zap className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-amber-200">
                {busy === 'race' ? 'Running Race...' : '1. Simulate Simultaneous Double-Claim'}
              </div>
              <div className="text-xs text-slate-400">
                Fires Aarav & Priya claiming the exact same bundle at the exact same millisecond.
              </div>
            </div>
          </button>

          {raceResult && (
            <div className="rounded-xl border border-slate-700 bg-slate-950 p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-300 font-semibold">
                <span>Result on {raceResult.bundleShortCode}</span>
                <span className="font-mono text-[11px] text-slate-500">{raceResult.elapsedMs} ms</span>
              </div>
              {raceResult.attempts.map((a) => (
                <div
                  key={a.volunteerId}
                  className={`rounded-lg border p-2 ${
                    a.outcome === 'WON'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    {a.outcome === 'WON' ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5" />
                    )}
                    {a.volunteerName}: HTTP {a.statusCode} ({a.outcome})
                  </div>
                  <div className="mt-0.5 text-[11px] opacity-90">{a.message}</div>
                  {a.alternatives && a.alternatives.length > 0 && (
                    <div className="mt-1 text-[10px] text-rose-100/80">
                      Suggested alternatives:{' '}
                      {a.alternatives.map((x) => x.shortCode).join(', ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 2. Mid-route Shelter Cut */}
          <button
            disabled={busy !== null}
            onClick={() =>
              runAction('cut', async () => {
                const res = await api.demoMidRouteCut();
                onToast(
                  `Mid-route cut applied! ${res.flaggedClaimIds.length} active run(s) flagged REROUTE_NEEDED.`,
                  'warn'
                );
                onNavigateTab('runs');
                onClose();
              })
            }
            className="w-full flex items-start gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-left hover:bg-rose-500/15 disabled:opacity-50"
          >
            <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-rose-200">
                {busy === 'cut' ? 'Updating Need...' : '2. Trigger Mid-Route Shelter Cut'}
              </div>
              <div className="text-xs text-slate-400">
                Another NGO drops supplies mid-route — flags active driver for Reroute / Split.
              </div>
            </div>
          </button>

          {/* 3. Step GPS */}
          <button
            disabled={busy !== null}
            onClick={() =>
              runAction('gps', async () => {
                const res = await api.demoStepGps();
                onToast(
                  `Moved GPS ping: ${res.distanceKm.toFixed(2)} km (~${res.etaMinutes} min) to ${res.targetShelterName}.`,
                  'ok'
                );
                onNavigateTab('map');
                onClose();
              })
            }
            className="w-full flex items-start gap-3 rounded-xl border border-sky-500/35 bg-sky-500/10 p-3 text-left hover:bg-sky-500/15 disabled:opacity-50"
          >
            <Navigation className="h-5 w-5 text-sky-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-sky-200">
                {busy === 'gps' ? 'Sending Ping...' : '3. Move Active Volunteer GPS (+30%)'}
              </div>
              <div className="text-xs text-slate-400">
                Writes a live coordinate breadcrumb to DynamoDB GPS telemetry store.
              </div>
            </div>
          </button>

          {/* 4. Expire Pending Leases */}
          <button
            disabled={busy !== null}
            onClick={() =>
              runAction('expire', async () => {
                const res = await api.demoExpireLeases();
                onToast(
                  res.expiredCount > 0
                    ? `Released ${res.expiredCount} reserved claim(s) back to AVAILABLE.`
                    : 'No RESERVED claims pending lease expiry right now.',
                  res.expiredCount > 0 ? 'warn' : 'ok'
                );
              })
            }
            className="w-full flex items-start gap-3 rounded-xl border border-slate-700 bg-slate-800/70 p-3 text-left hover:bg-slate-800 disabled:opacity-50"
          >
            <Clock className="h-5 w-5 text-slate-300 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-slate-200">
                4. Expire Pending Claim Leases Now
              </div>
              <div className="text-xs text-slate-400">
                Demonstrates auto-releasing ghost/abandoned reservations back to hubs.
              </div>
            </div>
          </button>

          {/* 5. Reset */}
          <button
            disabled={busy !== null}
            onClick={() =>
              runAction('reset', async () => {
                await api.demoReset();
                setRaceResult(null);
                onToast('Demo scenario reset to fresh Delhi NCR state.', 'ok');
              })
            }
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950 py-2.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Demo Scenario
          </button>
        </div>
      </div>
    </div>
  );
}
