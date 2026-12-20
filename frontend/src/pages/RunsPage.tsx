import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Navigation,
  QrCode,
  Radio,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  BatchClaimResponse,
  Bundle,
  Claim,
  ConflictPayload,
  DispatchRecommendation,
  GpsPing,
  RoutingGraphInfo,
  ShelterWithRequests,
  UserProfile,
  VolunteerTrip,
} from '@blanket-run/shared';
import { formatDistance, haversineKm, totalItems } from '@blanket-run/shared';
import { ConflictApiError, api } from '../api';
import { StatusBadge, formatItemsSummary } from '../components/Badges';
import { DispatchPlannerModal } from '../components/DispatchPlannerModal';
import { useLang } from '../translations';

interface RunsPageProps {
  currentUser: UserProfile;
  bundles: Bundle[];
  claims: Claim[];
  trips: VolunteerTrip[];
  routingInfo: RoutingGraphInfo;
  shelters: ShelterWithRequests[];
  activeLocations: GpsPing[];
  vehicleGpsActive: boolean;
  onToggleVehicleGps: () => void;
  onStartTripNav: () => void;
  onNavigateTarget: (target: {
    id: string;
    name: string;
    kind: 'HUB_PICKUP' | 'SHELTER_DROP';
    lat: number;
    lng: number;
  }) => void;
  onOpenScanner: (mode: 'pickup' | 'deliver', claim: Claim) => void;
  onOpenReroute: (claim: Claim) => void;
  onShowQr: (title: string, subtitle: string, qrValue: string, shortCode?: string, details?: string) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

function LeaseTimer({ expiresAt }: { expiresAt: string }) {
  const [secs, setSecs] = useState(() =>
    Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000))
  );

  useEffect(() => {
    const id = setInterval(() => {
      setSecs(Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [expiresAt]);

  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${secs < 180 ? 'text-rose-300' : 'text-zinc-400'}`}>
      <Clock className="h-3 w-3" />
      {String(mins).padStart(2, '0')}:{String(rem).padStart(2, '0')}
    </span>
  );
}

export function RunsPage({
  currentUser,
  bundles,
  claims,
  trips,
  shelters,
  activeLocations,
  vehicleGpsActive,
  onToggleVehicleGps,
  onStartTripNav,
  onOpenScanner,
  onOpenReroute,
  onShowQr,
  onRefresh,
  onToast,
}: RunsPageProps) {
  const { t } = useLang();
  const openRequests = shelters.flatMap((s) =>
    s.requests.filter((r) => r.status === 'OPEN' || r.status === 'PARTIAL')
  );
  const activeClaims = claims.filter((c) =>
    ['RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED'].includes(c.status)
  );
  const myTrip = trips.find((t) => t.volunteerId === currentUser.id) ?? null;
  const myActiveClaims = activeClaims.filter((c) => c.volunteerId === currentUser.id);
  const shownActiveClaims = myActiveClaims.length > 0 ? myActiveClaims : activeClaims;
  const availableBundles = bundles.filter((b) => b.status === 'AVAILABLE');
  const locByClaim = new Map(activeLocations.map((l) => [l.claimId, l]));

  const [mode, setMode] = useState<'trip' | 'available'>(
    shownActiveClaims.length > 0 ? 'trip' : 'available'
  );
  const [showAllActive, setShowAllActive] = useState(false);
  const [showAllAvail, setShowAllAvail] = useState(false);
  const [showPlanner, setShowPlanner] = useState(false);
  const [maxDistKm, setMaxDistKm] = useState<number | null>(null);
  const [selectedReqByBundle, setSelectedReqByBundle] = useState<Record<string, string>>({});
  const [tripCartIds, setTripCartIds] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictPayload | null>(null);
  const [batchSummary, setBatchSummary] = useState<BatchClaimResponse | null>(null);

  const defaultReqId = openRequests[0]?.id ?? '';

  const toggleCart = (bundleId: string) => {
    setTripCartIds((prev) =>
      prev.includes(bundleId) ? prev.filter((id) => id !== bundleId) : [...prev, bundleId]
    );
  };

  const handleBatchClaim = async () => {
    const selected = availableBundles.filter((b) => tripCartIds.includes(b.id));
    if (selected.length === 0) return;
    setBusyId('BATCH');
    setConflict(null);
    setBatchSummary(null);
    try {
      const res = await api.createBatchClaims(
        currentUser.id,
        selected.map((b) => ({
          bundleId: b.id,
          targetRequestId: selectedReqByBundle[b.id] || defaultReqId,
          expectedVersion: b.version,
        }))
      );
      setBatchSummary(res);
      setTripCartIds([]);
      await onRefresh();
      if (res.claimedCount > 0) setMode('trip');
      onToast(
        res.conflictCount > 0
          ? `Added ${res.claimedCount}; ${res.conflictCount} conflict.`
          : `Added ${res.claimedCount} bundle(s) to trip.`,
        res.conflictCount > 0 ? 'warn' : 'ok'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Batch claim failed', 'err');
    } finally {
      setBusyId(null);
    }
  };

  const handleClaim = async (bundle: Bundle, targetRequestId?: string) => {
    const reqId = targetRequestId || selectedReqByBundle[bundle.id] || defaultReqId;
    if (!reqId) {
      onToast('No open shelter requests.', 'warn');
      return;
    }
    setBusyId(bundle.id);
    setConflict(null);
    try {
      await api.createClaim(currentUser.id, {
        bundleId: bundle.id,
        targetRequestId: reqId,
        expectedVersion: bundle.version,
      });
      setTripCartIds((prev) => prev.filter((id) => id !== bundle.id));
      await onRefresh();
      setMode('trip');
      onToast(`Reserved ${bundle.shortCode}.`, 'ok');
    } catch (err) {
      if (err instanceof ConflictApiError) {
        setConflict(err.conflict);
        await onRefresh();
      } else {
        onToast(err instanceof Error ? err.message : 'Claim failed', 'err');
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleAutoReroute = async (claim: Claim) => {
    setBusyId(`auto-${claim.id}`);
    try {
      const res = await api.autoRerouteClaim(currentUser.id, claim.id);
      await onRefresh();
      onToast(`Reassigned to ${res.selectedOption.shelterName}.`, 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Auto-reassign failed', 'err');
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (claim: Claim) => {
    setBusyId(claim.id);
    try {
      await api.cancelClaim(currentUser.id, claim.id);
      await onRefresh();
      onToast(`Released ${claim.bundleShortCode}.`, 'warn');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Release failed', 'err');
    } finally {
      setBusyId(null);
    }
  };

  const refLat = myTrip?.currentLat ?? 28.6315;
  const refLng = myTrip?.currentLng ?? 77.2167;
  const rankedAvail = availableBundles
    .map((b) => ({
      bundle: b,
      distKm:
        b.collectionPointLat != null && b.collectionPointLng != null
          ? haversineKm(refLat, refLng, b.collectionPointLat, b.collectionPointLng)
          : null,
    }))
    .sort((a, b) => (a.distKm ?? 999) - (b.distKm ?? 999));
  const filteredAvail =
    maxDistKm === null
      ? rankedAvail
      : rankedAvail.filter((item) => item.distKm === null || item.distKm <= maxDistKm);

  const visibleActive = showAllActive ? shownActiveClaims : shownActiveClaims.slice(0, 4);
  const visibleAvail = showAllAvail ? filteredAvail : filteredAvail.slice(0, 4);

  return (
    <div className="space-y-4">
      {/* 1. Segmented Switcher */}
      <div className="grid grid-cols-2 rounded-2xl bg-zinc-900 p-1 border border-white/10">
        <button
          onClick={() => setMode('trip')}
          className={`rounded-xl py-2 text-sm font-medium transition ${
            mode === 'trip'
              ? 'bg-zinc-800 text-white shadow-sm'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          {t('My Trip')} ({shownActiveClaims.length})
        </button>
        <button
          onClick={() => setMode('available')}
          className={`rounded-xl py-2 text-sm font-medium transition ${
            mode === 'available'
              ? 'bg-zinc-800 text-white shadow-sm'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          {t('Available')} ({availableBundles.length})
        </button>
      </div>

      {/* Transient conflict / batch feedback */}
      {conflict && (
        <div className="rounded-2xl border border-rose-500/35 bg-rose-950/40 p-4 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 text-xs text-rose-100">
              <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{conflict.message}</span>
            </div>
            <button onClick={() => setConflict(null)} className="text-zinc-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          {conflict.alternatives.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {conflict.alternatives.slice(0, 2).map((alt) => (
                <button
                  key={alt.id}
                  onClick={() => handleClaim(alt)}
                  className="rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950"
                >
                  Claim {alt.shortCode}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {batchSummary && (
        <div className="rounded-2xl border border-white/10 bg-zinc-900 p-3.5 flex items-center justify-between text-xs text-zinc-200">
          <span>
            {batchSummary.claimedCount} {t('added')} · {batchSummary.conflictCount} {t('skipped')}
          </span>
          <button onClick={() => setBatchSummary(null)} className="text-zinc-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* MY TRIP VIEW */}
      {mode === 'trip' && (
        <div className="space-y-3">
          {/* 2. Compact Trip Summary Card */}
          {myTrip && (
            <div className="rounded-2xl border border-white/10 bg-zinc-900/90 p-4 space-y-3">
              <div className="flex items-baseline justify-between">
                <div>
                  <div className="text-base font-semibold text-white">
                    {myTrip.stops.length} {t(myTrip.stops.length === 1 ? 'stop' : 'stops')} ·{' '}
                    {formatDistance(myTrip.totalDistanceKm)}
                  </div>
                  <div className="text-xs text-zinc-400 mt-0.5">
                    {myTrip.bundleCount} {t(myTrip.bundleCount === 1 ? 'bundle' : 'bundles')} · ~
                    {myTrip.totalEtaMinutes} min
                  </div>
                </div>
                {myTrip.stops.some((s) => s.claims.some((c) => c.pickedUpAt)) && (
                  <button
                    onClick={onToggleVehicleGps}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                      vehicleGpsActive
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : 'bg-zinc-800 text-zinc-300 hover:text-white'
                    }`}
                  >
                    <Radio className={`h-3 w-3 ${vehicleGpsActive ? 'animate-pulse' : ''}`} />
                    {vehicleGpsActive ? t('GPS on') : t('GPS')}
                  </button>
                )}
              </div>
              <button
                onClick={onStartTripNav}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 transition"
              >
                <Navigation className="h-4 w-4" />
                {t('Open Navigation')}
              </button>
            </div>
          )}

          {/* 3. Active Bundle Cards (max 4 visible) */}
          {shownActiveClaims.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 py-10 px-4 text-center space-y-3">
              <p className="text-sm text-zinc-400">{t('No active runs yet.')}</p>
              <button
                onClick={() => setMode('available')}
                className="rounded-xl bg-zinc-800 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-700"
              >
                {t('Browse available bundles')}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {visibleActive.map((claim) => {
                const isPrePickup = !claim.pickedUpAt;
                const loc = locByClaim.get(claim.id);
                const vLat = loc?.lat ?? claim.lastLat;
                const vLng = loc?.lng ?? claim.lastLng;
                const distKm =
                  !isPrePickup &&
                  vLat != null &&
                  vLng != null &&
                  claim.targetShelterLat != null &&
                  claim.targetShelterLng != null
                    ? haversineKm(vLat, vLng, claim.targetShelterLat, claim.targetShelterLng)
                    : null;

                return (
                  <div
                    key={claim.id}
                    className={`rounded-2xl border p-4 space-y-3 ${
                      claim.status === 'REROUTE_NEEDED'
                        ? 'border-rose-500/40 bg-rose-950/20'
                        : 'border-white/10 bg-zinc-900/75'
                    }`}
                  >
                    {/* Row 1: Code -> Shelter + status */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          {claim.bundleShortCode} → {claim.targetShelterName}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-400">
                          <span>{formatItemsSummary(claim.carry, t)}</span>
                          {claim.status === 'RESERVED' && claim.leaseExpiresAt && (
                            <>
                              <span>·</span>
                              <LeaseTimer expiresAt={claim.leaseExpiresAt} />
                            </>
                          )}
                          {distKm !== null && (
                            <>
                              <span>·</span>
                              <span>{formatDistance(distKm)}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <StatusBadge status={claim.status} />
                    </div>

                    {/* Reroute alert only when needed */}
                    {claim.status === 'REROUTE_NEEDED' && (
                      <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 space-y-2">
                        <div className="flex items-start gap-2 text-xs text-rose-200">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                          <span>{t('Shelter needs changed.')}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            onClick={() => onOpenReroute(claim)}
                            className="rounded-lg bg-rose-500 py-2 text-xs font-semibold text-white"
                          >
                            {t('Reroute')}
                          </button>
                          <button
                            disabled={busyId === `auto-${claim.id}`}
                            onClick={() => handleAutoReroute(claim)}
                            className="inline-flex items-center justify-center gap-1 rounded-lg bg-zinc-800 py-2 text-xs font-medium text-white hover:bg-zinc-700"
                          >
                            <Sparkles className="h-3 w-3 text-amber-400" />
                            {t('Auto-fix')}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Row 4: 1 primary action + minimal QR icon */}
                    <div className="flex items-center gap-2">
                      {claim.status === 'RESERVED' || (claim.status === 'REROUTE_NEEDED' && isPrePickup) ? (
                        <button
                          onClick={() => onOpenScanner('pickup', claim)}
                          className="flex-1 rounded-xl bg-zinc-100 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-white transition"
                        >
                          {t('Scan Pickup')}
                        </button>
                      ) : (
                        <button
                          onClick={() => onOpenScanner('deliver', claim)}
                          className="flex-1 rounded-xl bg-emerald-500 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 transition"
                        >
                          {t('Scan Delivery')}
                        </button>
                      )}
                      <button
                        onClick={() =>
                          onShowQr(
                            claim.bundleShortCode || 'Bundle',
                            claim.collectionPointName || 'Hub',
                            claim.bundleQrCode || '',
                            claim.bundleShortCode,
                            `To: ${claim.targetShelterName}`
                          )
                        }
                        className="rounded-xl border border-white/10 bg-zinc-800/80 p-2.5 text-zinc-300 hover:text-white"
                        aria-label="Show QR"
                      >
                        <QrCode className="h-4 w-4" />
                      </button>
                      {claim.status === 'RESERVED' && (
                        <button
                          disabled={busyId === claim.id}
                          onClick={() => handleCancel(claim)}
                          className="px-2 text-xs text-zinc-500 hover:text-zinc-200"
                        >
                          {t('Release')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {shownActiveClaims.length > 4 && (
                <button
                  onClick={() => setShowAllActive((v) => !v)}
                  className="w-full py-2 text-xs font-medium text-zinc-400 hover:text-white"
                >
                  {showAllActive ? t('Show less') : `${t('Show all')} (${shownActiveClaims.length})`}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* AVAILABLE BUNDLES VIEW */}
      {mode === 'available' && (
        <div className="space-y-3">
          {availableBundles.length > 0 && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {[
                  { label: t('All distances'), value: null },
                  { label: t('Within 5 km'), value: 5 },
                  { label: t('Within 10 km'), value: 10 },
                ].map((opt) => (
                  <button
                    key={String(opt.value)}
                    onClick={() => setMaxDistKm(opt.value)}
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium transition ${
                      maxDistKm === opt.value
                        ? 'bg-zinc-100 text-zinc-950'
                        : 'border border-white/10 bg-zinc-900 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button
                onClick={() => setShowPlanner(true)}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
              >
                <Sparkles className="h-3 w-3" />
                {t('Suggested Plan')}
              </button>
            </div>
          )}

          {availableBundles.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 py-10 text-center text-sm text-zinc-400">
              {t('All bundles are claimed.')}
            </div>
          ) : filteredAvail.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 py-8 px-4 text-center space-y-3">
              <p className="text-sm text-zinc-400">{t('No bundles within this distance.')}</p>
              <button
                onClick={() => setMaxDistKm(null)}
                className="rounded-xl bg-zinc-800 px-4 py-2 text-xs font-medium text-white hover:bg-zinc-700"
              >
                {t('Show all distances')}
              </button>
            </div>
          ) : (
            <>
              {visibleAvail.map(({ bundle, distKm }) => {
                const targetReqId = selectedReqByBundle[bundle.id] ?? defaultReqId;
                const selected = tripCartIds.includes(bundle.id);
                return (
                  <div
                    key={bundle.id}
                    className={`rounded-2xl border p-4 space-y-3 transition ${
                      selected
                        ? 'border-amber-500/50 bg-amber-500/5'
                        : 'border-white/10 bg-zinc-900/75'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-white">
                          {bundle.shortCode} ·{' '}
                          <span className="font-normal text-zinc-400">
                            {bundle.collectionPointName}
                          </span>
                          {distKm !== null && (
                            <span className="font-normal text-zinc-500">
                              {' '}
                              · {formatDistance(distKm)}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-zinc-400 mt-0.5">
                          {formatItemsSummary(bundle.items, t)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleCart(bundle.id)}
                        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border transition ${
                          selected
                            ? 'border-amber-400 bg-amber-500 text-zinc-950'
                            : 'border-white/15 text-transparent hover:border-white/30'
                        }`}
                        aria-label={`Select ${bundle.shortCode} for batch trip`}
                      >
                        <Check className="h-3.5 w-3.5 stroke-[3]" />
                      </button>
                    </div>

                    <select
                      value={targetReqId}
                      onChange={(e) =>
                        setSelectedReqByBundle((prev) => ({ ...prev, [bundle.id]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 focus:border-amber-500 focus:outline-none"
                    >
                      {openRequests.map((r) => (
                        <option key={r.id} value={r.id}>
                          {t('To:')} {r.shelterName} ({t('needs')} {totalItems(r.remaining)})
                        </option>
                      ))}
                    </select>

                    <button
                      disabled={busyId === bundle.id || openRequests.length === 0}
                      onClick={() => handleClaim(bundle)}
                      className="w-full rounded-xl bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50 transition"
                    >
                      {busyId === bundle.id ? t('Claiming...') : t('Claim')}
                    </button>
                  </div>
                );
              })}

              {filteredAvail.length > 4 && (
                <button
                  onClick={() => setShowAllAvail((v) => !v)}
                  className="w-full py-2 text-xs font-medium text-zinc-400 hover:text-white"
                >
                  {showAllAvail ? t('Show less') : `${t('Show all')} (${filteredAvail.length})`}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Floating Multi-Bundle Claim Bar (appears only when >= 1 checked) */}
      {tripCartIds.length > 0 && (
        <div className="fixed bottom-20 inset-x-0 z-30 flex justify-center px-4 pointer-events-none">
          <button
            disabled={busyId === 'BATCH'}
            onClick={handleBatchClaim}
            className="pointer-events-auto flex items-center gap-3 rounded-full bg-amber-500 px-5 py-3 text-sm font-semibold text-zinc-950 shadow-2xl hover:bg-amber-400"
          >
            {busyId === 'BATCH' ? t('Claiming...') : `${tripCartIds.length} · ${t('Claim to Trip')}`}
          </button>
        </div>
      )}

      {showPlanner && (
        <DispatchPlannerModal
          onClose={() => setShowPlanner(false)}
          onClaimRecommendation={async (rec: DispatchRecommendation) => {
            const targetBundle = bundles.find((b) => b.id === rec.bundleId);
            if (targetBundle) {
              await handleClaim(targetBundle, rec.requestId);
            }
          }}
        />
      )}
    </div>
  );
}
