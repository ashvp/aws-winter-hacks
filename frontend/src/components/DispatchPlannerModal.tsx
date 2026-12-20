import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { DispatchPlanResponse, DispatchRecommendation } from '@blanket-run/shared';
import { api } from '../api';
import { formatItemsSummary, UrgencyBadge } from './Badges';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

interface DispatchPlannerModalProps {
  onClose: () => void;
  onClaimRecommendation: (rec: DispatchRecommendation) => Promise<void>;
}

export function DispatchPlannerModal({
  onClose,
  onClaimRecommendation,
}: DispatchPlannerModalProps) {
  const { t } = useLang();
  useDialogA11y(true, onClose);

  const [plan, setPlan] = useState<DispatchPlanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getDispatchPlan()
      .then(setPlan)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to compute plan'))
      .finally(() => setLoading(false));
  }, []);

  const handleClaim = async (rec: DispatchRecommendation) => {
    setBusyId(rec.bundleId);
    try {
      await onClaimRecommendation(rec);
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-3"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="dispatch-plan-title"
        className="w-full max-w-md max-h-[88vh] overflow-y-auto rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-400" />
            <h3 id="dispatch-plan-title" className="text-base font-semibold text-white">
              {t('Suggested Plan')}
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label={t('Close')}
            className="inline-flex min-h-[44px] min-w-[44px] -mr-2 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-xs text-rose-200">
            {error}
          </div>
        )}

        {loading ? (
          <div className="space-y-2.5">
            <div className="h-24 animate-pulse rounded-xl bg-zinc-800" />
            <div className="h-24 animate-pulse rounded-xl bg-zinc-800" />
          </div>
        ) : !plan || plan.recommendations.length === 0 ? (
          <p className="py-8 text-center text-sm text-zinc-400">{t('All bundles are claimed.')}</p>
        ) : (
          <div className="space-y-2.5">
            {plan.recommendations.slice(0, 4).map((rec) => (
              <div
                key={rec.bundleId}
                className="rounded-xl border border-white/10 bg-zinc-950/70 p-3.5 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">
                      {rec.bundleShortCode} → {rec.shelterName}
                    </div>
                    <div className="text-xs text-zinc-400 mt-0.5">{rec.reason}</div>
                  </div>
                  <UrgencyBadge urgency={rec.urgency} />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-zinc-400">
                    {formatItemsSummary(rec.matchedItems, t)}
                  </span>
                  <button
                    disabled={busyId !== null}
                    onClick={() => handleClaim(rec)}
                    className="rounded-xl bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    {busyId === rec.bundleId ? t('Claiming...') : t('Claim')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
