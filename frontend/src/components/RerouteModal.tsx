import { useEffect, useState } from 'react';
import { GitFork, MapPin, Navigation, RotateCcw, Split, X } from 'lucide-react';
import type { Claim, RerouteOptionsResponse, UserProfile } from '@blanket-run/shared';
import { formatDistance } from '@blanket-run/shared';
import { api } from '../api';
import { ItemPills, UrgencyBadge } from './Badges';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

interface RerouteModalProps {
  claim: Claim;
  currentUser: UserProfile;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onOpenSplitDeliver: (claim: Claim) => void;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

export function RerouteModal({
  claim,
  currentUser,
  onClose,
  onRefresh,
  onOpenSplitDeliver,
  onToast,
}: RerouteModalProps) {
  const { t } = useLang();
  const [data, setData] = useState<RerouteOptionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useDialogA11y(true, onClose);

  useEffect(() => {
    setLoading(true);
    api
      .getRerouteOptions(claim.id)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load reroute options'))
      .finally(() => setLoading(false));
  }, [claim.id]);

  const handleRedirect = async (requestId: string, shelterName: string) => {
    setBusy(requestId);
    setError(null);
    try {
      await api.rerouteClaim(currentUser.id, claim.id, {
        action: 'REDIRECT',
        newTargetRequestId: requestId,
      });
      await onRefresh();
      onToast(`Redirected ${claim.bundleShortCode} to ${shelterName}!`, 'ok');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Redirect failed');
    } finally {
      setBusy(null);
    }
  };

  const handleReturn = async () => {
    setBusy('RETURN');
    setError(null);
    try {
      await api.rerouteClaim(currentUser.id, claim.id, { action: 'RETURN' });
      await onRefresh();
      onToast(`${claim.bundleShortCode} marked returned to ${claim.collectionPointName}.`, 'warn');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Return failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reroute-modal-title"
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-rose-500/40 bg-zinc-900 shadow-2xl"
      >
        <div className="sticky top-0 flex items-center justify-between border-b border-white/10 bg-zinc-900 px-4 py-3">
          <div className="flex items-center gap-2">
            <GitFork className="h-5 w-5 text-rose-400" />
            <div>
              <h3 id="reroute-modal-title" className="font-semibold text-white">
                {claim.pickedUpAt ? t('Mid-Route Reroute') : t('Pre-Pickup Reassign')} ({claim.bundleShortCode})
              </h3>
              <p className="text-xs text-zinc-400">
                Floyd-Warshall APSP detour ranking {claim.pickedUpAt ? 'from live GPS' : 'from hub'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close reroute options"
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-3 p-4">
          {claim.rerouteReason && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
              {claim.rerouteReason}
            </div>
          )}

          {data && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-zinc-950/60 px-3 py-2 text-[11px] text-zinc-400">
              <span className="flex items-center gap-1.5">
                <Navigation className="h-3.5 w-3.5 text-sky-400" />
                {data.isPrePickup ? 'Hub origin' : 'Live GPS'}: {data.volunteerLat.toFixed(4)},{' '}
                {data.volunteerLng.toFixed(4)}
              </span>
              <span className="flex items-center gap-1">
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-300 font-semibold">
                  FLOYD-WARSHALL
                </span>
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300 font-medium">
                  {data.gpsSource}
                </span>
              </span>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-xs text-rose-200">
              {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-2">
              <div className="h-20 animate-pulse rounded-xl bg-zinc-800" />
              <div className="h-20 animate-pulse rounded-xl bg-zinc-800" />
            </div>
          ) : (
            <>
              {data?.canSplitOriginal && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenSplitDeliver(claim);
                  }}
                  className="w-full flex items-center justify-between rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-left hover:bg-amber-500/20"
                >
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-amber-200">
                      <Split className="h-4 w-4" />
                      {t('Split Delivery')} · {claim.targetShelterName}
                    </div>
                    <div className="mt-1 text-xs text-amber-100/80">
                      They still need {data.originalRemaining.blankets}B /{' '}
                      {data.originalRemaining.adultJackets}AJ / {data.originalRemaining.kidsJackets}KJ
                      — drop that & forward the rest.
                    </div>
                  </div>
                </button>
              )}

              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  {t('Nearby Shelters Needing Your Items')}
                </div>
                {data?.options.length === 0 && (
                  <div className="rounded-xl border border-white/10 p-4 text-center text-xs text-zinc-400">
                    {t('No other open requests match these items right now.')}
                  </div>
                )}
                {data?.options.map((opt, idx) => (
                  <div
                    key={opt.requestId}
                    className={`rounded-xl border p-3 ${
                      idx === 0
                        ? 'border-emerald-500/50 bg-emerald-500/10'
                        : 'border-white/10 bg-zinc-800/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-white">{opt.shelterName}</span>
                          {idx === 0 && (
                            <span className="rounded bg-emerald-500/25 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                              {t('BEST MATCH')}
                            </span>
                          )}
                          {opt.alreadyOnRoute && (
                            <span className="rounded bg-sky-500/25 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">
                              {t('0 km detour · ON YOUR ROUTE')}
                            </span>
                          )}
                          {opt.fairShareBoost && (
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              {t('FairShare')} · {opt.fulfillmentPct ?? 0}%
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-400 flex-wrap">
                          <MapPin className="h-3 w-3 text-sky-400" />
                          <span>
                            {formatDistance(opt.distanceKm)} road · ~{opt.etaMinutes} min
                            {!opt.alreadyOnRoute && (
                              <span className="text-amber-300">
                                {' '}
                                (+{formatDistance(opt.detourKm)} detour)
                              </span>
                            )}
                          </span>
                        </div>
                        {opt.corridorHops.length > 0 && (
                          <div className="mt-0.5 text-[10px] text-zinc-500">
                            via {opt.corridorHops.join(' → ')}
                          </div>
                        )}
                      </div>
                      <UrgencyBadge urgency={opt.urgency} />
                    </div>
                    <div className="mt-2">
                      <ItemPills items={opt.matchedItems} compact />
                    </div>
                    <button
                      disabled={busy !== null}
                      onClick={() => handleRedirect(opt.requestId, opt.shelterName)}
                      className="mt-2.5 w-full min-h-[44px] rounded-xl bg-emerald-500 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
                    >
                      {busy === opt.requestId
                        ? t('Redirecting...')
                        : `${t('Redirect Run')} → ${opt.shelterName}`}
                    </button>
                  </div>
                ))}
              </div>

              <button
                disabled={busy !== null}
                onClick={handleReturn}
                className="w-full flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-zinc-800 py-2.5 text-xs font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('Return Bundle')} → {claim.collectionPointName}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
