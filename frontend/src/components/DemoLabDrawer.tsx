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
  Radio,
} from 'lucide-react';
import type { RaceSimulationResult, RoutingGraphInfo, SystemInfo } from '@blanket-run/shared';
import { api } from '../api';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

interface DemoLabDrawerProps {
  systemInfo?: SystemInfo;
  routingInfo?: RoutingGraphInfo;
  autopilotOn: boolean;
  onToggleAutopilot: () => void;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
  onNavigateTab: (tab: 'runs' | 'map' | 'hubs' | 'shelters' | 'activity') => void;
}

export function DemoLabDrawer({
  systemInfo,
  routingInfo,
  autopilotOn,
  onToggleAutopilot,
  onClose,
  onRefresh,
  onToast,
  onNavigateTab,
}: DemoLabDrawerProps) {
  const { t } = useLang();
  const [busy, setBusy] = useState<string | null>(null);
  const [raceResult, setRaceResult] = useState<RaceSimulationResult | null>(null);

  useDialogA11y(true, onClose);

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
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="demo-lab-title"
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-amber-500/40 bg-zinc-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-5 w-5 text-amber-400" />
            <div>
              <h3 id="demo-lab-title" className="font-semibold text-white">{t('Demo Lab & Conflict Simulator')}</h3>
              <p className="text-[11px] text-zinc-400">
                {t('Prove concurrency locking, GPS tracking & mid-route rerouting live')}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t('Close')}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-2.5 p-4">
          {systemInfo && (
            <div className="rounded-xl border border-white/10 bg-zinc-950/80 p-2.5 text-[11px] text-zinc-400 space-y-1">
              <div className="font-semibold text-zinc-300">{t('Active Hybrid Architecture')}</div>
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

          {/* 0. Live City Autopilot */}
          <button
            onClick={() => {
              onToggleAutopilot();
              if (!autopilotOn) {
                onNavigateTab('map');
                onClose();
              }
            }}
            className={`w-full flex items-start gap-3 rounded-xl border p-3 text-left transition ${
              autopilotOn
                ? 'border-emerald-500/60 bg-emerald-500/15'
                : 'border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/15'
            }`}
          >
            <Radio
              className={`h-5 w-5 text-emerald-400 shrink-0 mt-0.5 ${
                autopilotOn ? 'animate-pulse' : ''
              }`}
            />
            <div>
              <div className="text-sm font-semibold text-emerald-200">
                {autopilotOn ? t('Stop Live City Autopilot') : t('Start Live City Autopilot')}
              </div>
              <div className="text-xs text-zinc-400">
                Autonomous volunteers glide along real Amazon Location roads, pack QR bundles, surge demand, and deliver (auto-stops in 3 min).
              </div>
            </div>
          </button>

          {/* 1. 20-Way Race Condition Simulator */}
          <button
            disabled={busy !== null}
            onClick={() =>
              runAction('race', async () => {
                const res = await api.demoSimulateRace({ concurrency: 20 });
                setRaceResult(res);
                onToast(
                  `20-way race on ${res.bundleShortCode}: ${res.wonCount} won, ${res.conflictCount} blocked (409), 0 oversold!`,
                  'ok'
                );
              })
            }
            className="w-full flex items-start gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-left hover:bg-amber-500/15 disabled:opacity-50"
          >
            <Zap className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-amber-200">
                {busy === 'race' ? 'Running 20-Way Race...' : `1. ${t('20-Way Simultaneous Claim Race')}`}
              </div>
              <div className="text-xs text-zinc-400">
                Fires 20 volunteers claiming the exact same bundle simultaneously. Proves 1 win, 19 HTTP 409 blocks, 0 oversold.
              </div>
            </div>
          </button>

          {raceResult && (
            <div className="rounded-xl border border-white/10 bg-zinc-950 p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between text-zinc-200 font-semibold">
                <span>
                  {raceResult.bundleShortCode}: {raceResult.wonCount} WON ·{' '}
                  {raceResult.conflictCount} BLOCKED (409)
                </span>
                <span className="font-mono text-[11px] text-zinc-500">{raceResult.elapsedMs} ms</span>
              </div>
              <div
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
                  raceResult.oversold
                    ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                    : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                }`}
              >
                {raceResult.oversold
                  ? 'Oversold detected!'
                  : `0 oversold across ${raceResult.concurrency} simultaneous attempts`}
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1.5">
                {raceResult.attempts.slice(0, 6).map((a) => (
                  <div
                    key={a.volunteerId}
                    className={`rounded-lg border px-2 py-1.5 ${
                      a.outcome === 'WON'
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                        : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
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
                  </div>
                ))}
                {raceResult.attempts.length > 6 && (
                  <div className="text-[10px] text-zinc-500 text-center">
                    + {raceResult.attempts.length - 6} more blocked with HTTP 409 Conflict
                  </div>
                )}
              </div>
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
                {busy === 'cut' ? 'Updating Need...' : `2. ${t('Trigger Mid-Route Shelter Cut')}`}
              </div>
              <div className="text-xs text-zinc-400">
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
                {busy === 'gps' ? 'Sending Ping...' : `3. ${t('Move Active Volunteer GPS (+30%)')}`}
              </div>
              <div className="text-xs text-zinc-400">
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
            className="w-full flex items-start gap-3 rounded-xl border border-white/10 bg-zinc-800/70 p-3 text-left hover:bg-zinc-800 disabled:opacity-50"
          >
            <Clock className="h-5 w-5 text-zinc-300 shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-zinc-200">
                4. {t('Expire Pending Claim Leases Now')}
              </div>
              <div className="text-xs text-zinc-400">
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
            className="w-full flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-white/10 bg-zinc-950 py-2.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('Reset Demo Scenario')}
          </button>
        </div>
      </div>
    </div>
  );
}
