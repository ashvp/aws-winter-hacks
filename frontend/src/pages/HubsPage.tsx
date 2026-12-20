import { useState } from 'react';
import { Pencil, Plus, QrCode, X } from 'lucide-react';
import type { Bundle, Claim, CollectionPoint, UserProfile } from '@blanket-run/shared';
import { api } from '../api';
import { StatusBadge, formatItemsSummary } from '../components/Badges';
import { useDialogA11y } from '../components/useDialogA11y';
import { useLang } from '../translations';

interface HubsPageProps {
  currentUser: UserProfile;
  collectionPoints: CollectionPoint[];
  bundles: Bundle[];
  claims?: Claim[];
  onShowQr: (title: string, subtitle: string, qrValue: string, shortCode?: string, details?: string) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

export function HubsPage({
  currentUser,
  collectionPoints,
  bundles,
  claims = [],
  onShowQr,
  onRefresh,
  onToast,
}: HubsPageProps) {
  const { t } = useLang();
  const [filterCpId, setFilterCpId] = useState<string>('ALL');
  const [showAll, setShowAll] = useState(false);

  // Pack modal
  const [showPackModal, setShowPackModal] = useState(false);
  const [cpId, setCpId] = useState(collectionPoints[0]?.id ?? 'cp-cp');
  const [blankets, setBlankets] = useState(8);
  const [adultJackets, setAdultJackets] = useState(4);
  const [kidsJackets, setKidsJackets] = useState(2);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  // Recount modal
  const [recounting, setRecounting] = useState<Bundle | null>(null);
  const [rcB, setRcB] = useState(0);
  const [rcAJ, setRcAJ] = useState(0);
  const [rcKJ, setRcKJ] = useState(0);

  useDialogA11y(showPackModal, () => setShowPackModal(false));
  useDialogA11y(Boolean(recounting), () => setRecounting(null));

  const filtered =
    filterCpId === 'ALL' ? bundles : bundles.filter((b) => b.collectionPointId === filterCpId);
  const visible = showAll ? filtered : filtered.slice(0, 4);

  const handlePack = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await api.createBundle(currentUser.id, {
        collectionPointId: cpId,
        blankets,
        adultJackets,
        kidsJackets,
        conditionNote: note || undefined,
      });
      await onRefresh();
      setShowPackModal(false);
      setNote('');
      onToast(`Packed ${created.shortCode}.`, 'ok');
      onShowQr(
        created.shortCode,
        created.collectionPointName || 'Hub',
        created.qrCode,
        created.shortCode,
        formatItemsSummary(created.items)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to pack', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleRecountSave = async () => {
    if (!recounting) return;
    setBusy(true);
    try {
      await api.recountBundle(currentUser.id, recounting.id, {
        blankets: rcB,
        adultJackets: rcAJ,
        kidsJackets: rcKJ,
      });
      await onRefresh();
      setRecounting(null);
      onToast(`Updated ${recounting.shortCode}.`, 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed', 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. Header row */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">{t('Hubs')}</h2>
        <button
          onClick={() => setShowPackModal(true)}
          className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
        >
          <Plus className="h-3.5 w-3.5" />
          {t('Pack')}
        </button>
      </div>

      {/* 2. Hub filter pills */}
      <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
        <button
          onClick={() => setFilterCpId('ALL')}
          className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
            filterCpId === 'ALL'
              ? 'bg-zinc-100 text-zinc-950'
              : 'bg-zinc-900 text-zinc-400 border border-white/10 hover:text-white'
          }`}
        >
          {t('All')} ({bundles.filter((b) => b.status === 'AVAILABLE').length})
        </button>
        {collectionPoints.map((cp) => (
          <button
            key={cp.id}
            onClick={() => setFilterCpId(cp.id)}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
              filterCpId === cp.id
                ? 'bg-zinc-100 text-zinc-950'
                : 'bg-zinc-900 text-zinc-400 border border-white/10 hover:text-white'
            }`}
          >
            {cp.name.replace(' Hub', '').replace(' Youth Center', '').replace(' Drop-off', '')} (
            {cp.summary?.availableBundles ?? 0})
          </button>
        ))}
      </div>

      {/* 3. Bundle list (capped at 4) */}
      <div className="space-y-2.5">
        {visible.map((b) => {
          const activeClaim = claims.find((c) => c.id === b.activeClaimId && c.status === 'RESERVED');
          return (
          <div
            key={b.id}
            className="rounded-2xl border border-white/10 bg-zinc-900/75 p-4 flex items-center justify-between gap-3"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">{b.shortCode}</span>
                <StatusBadge status={b.status} />
                {activeClaim?.pickupPin && (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                    {t('Pickup PIN')}: {activeClaim.pickupPin}
                  </span>
                )}
              </div>
              <div className="mt-1 text-xs text-zinc-400 truncate">
                {formatItemsSummary(b.items, t)} · {b.collectionPointName}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {b.status === 'AVAILABLE' && (
                <button
                  onClick={() => {
                    setRecounting(b);
                    setRcB(b.items.blankets);
                    setRcAJ(b.items.adultJackets);
                    setRcKJ(b.items.kidsJackets);
                  }}
                  className="rounded-xl border border-white/10 bg-zinc-800/80 p-2 text-zinc-300 hover:text-white"
                  aria-label="Recount bundle"
                >
                  <Pencil className="h-4 w-4" />
                </button>
              )}
              <button
                onClick={() =>
                  onShowQr(
                    b.shortCode,
                    b.collectionPointName || 'Hub',
                    b.qrCode,
                    b.shortCode,
                    formatItemsSummary(b.items)
                  )
                }
                className="rounded-xl border border-white/10 bg-zinc-800/80 p-2 text-zinc-300 hover:text-white"
                aria-label="Show QR"
              >
                <QrCode className="h-4 w-4" />
              </button>
            </div>
          </div>
          );
        })}

        {filtered.length > 4 && (
          <button
            onClick={() => setShowAll((s) => !s)}
            className="w-full py-2 text-xs font-medium text-zinc-400 hover:text-white"
          >
            {showAll ? t('Show less') : `${t('Show all')} (${filtered.length})`}
          </button>
        )}
      </div>

      {/* Pack Modal */}
      {showPackModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-3"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowPackModal(false);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="pack-modal-title"
            onSubmit={handlePack}
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="pack-modal-title" className="text-base font-semibold text-white">{t('Pack Bundle')}</h3>
              <button
                type="button"
                aria-label="Close pack modal"
                onClick={() => setShowPackModal(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <select
              value={cpId}
              onChange={(e) => setCpId(e.target.value)}
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white"
            >
              {collectionPoints.map((cp) => (
                <option key={cp.id} value={cp.id}>
                  {cp.name}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs text-zinc-400">
                {t('Blankets')}
                <input
                  type="number"
                  min={0}
                  value={blankets}
                  onChange={(e) => setBlankets(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Adult')}
                <input
                  type="number"
                  min={0}
                  value={adultJackets}
                  onChange={(e) => setAdultJackets(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Kids')}
                <input
                  type="number"
                  min={0}
                  value={kidsJackets}
                  onChange={(e) => setKidsJackets(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
            </div>

            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('Note (optional)')}
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white placeholder:text-zinc-600"
            />

            <button
              disabled={busy}
              type="submit"
              className="w-full rounded-xl bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {busy ? t('Creating...') : t('Create & Show QR')}
            </button>
          </form>
        </div>
      )}

      {/* Recount Modal */}
      {recounting && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRecounting(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="recount-modal-title"
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="recount-modal-title" className="text-base font-semibold text-white">{t('Recount')} {recounting.shortCode}</h3>
              <button
                aria-label="Close recount modal"
                onClick={() => setRecounting(null)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs text-zinc-400">
                {t('Blankets')}
                <input
                  type="number"
                  min={0}
                  value={rcB}
                  onChange={(e) => setRcB(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Adult')}
                <input
                  type="number"
                  min={0}
                  value={rcAJ}
                  onChange={(e) => setRcAJ(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Kids')}
                <input
                  type="number"
                  min={0}
                  value={rcKJ}
                  onChange={(e) => setRcKJ(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
            </div>
            <button
              disabled={busy}
              onClick={handleRecountSave}
              className="w-full rounded-xl bg-zinc-100 py-2.5 text-sm font-semibold text-zinc-950"
            >
              {t('Save Count')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
