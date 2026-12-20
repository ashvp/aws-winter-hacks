import { useState } from 'react';
import { Plus, QrCode, Snowflake, X } from 'lucide-react';
import type {
  Claim,
  ShelterRequest,
  ShelterWithRequests,
  Urgency,
  UserProfile,
} from '@blanket-run/shared';
import { totalItems } from '@blanket-run/shared';
import { api } from '../api';
import { UrgencyBadge } from '../components/Badges';
import { useDialogA11y } from '../components/useDialogA11y';
import { useLang } from '../translations';

interface SheltersPageProps {
  currentUser: UserProfile;
  shelters: ShelterWithRequests[];
  claims?: Claim[];
  onShowQr: (title: string, subtitle: string, qrValue: string, shortCode?: string, details?: string) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

export function SheltersPage({
  currentUser,
  shelters,
  claims = [],
  onShowQr,
  onRefresh,
  onToast,
}: SheltersPageProps) {
  const { t } = useLang();
  const [editing, setEditing] = useState<ShelterRequest | null>(null);
  const [editB, setEditB] = useState(0);
  const [editAJ, setEditAJ] = useState(0);
  const [editKJ, setEditKJ] = useState(0);
  const [editUrgency, setEditUrgency] = useState<Urgency>('HIGH');
  const [busy, setBusy] = useState(false);

  const [showNewModal, setShowNewModal] = useState(false);
  const [newShelterId, setNewShelterId] = useState(shelters[0]?.id ?? '');
  const [newUrgency, setNewUrgency] = useState<Urgency>('HIGH');
  const [newB, setNewB] = useState(10);
  const [newAJ, setNewAJ] = useState(4);
  const [newKJ, setNewKJ] = useState(4);

  useDialogA11y(showNewModal, () => setShowNewModal(false));
  useDialogA11y(Boolean(editing), () => setEditing(null));

  const openEditor = (req: ShelterRequest) => {
    setEditing(req);
    setEditB(req.needed.blankets);
    setEditAJ(req.needed.adultJackets);
    setEditKJ(req.needed.kidsJackets);
    setEditUrgency(req.urgency);
  };

  const handleSaveEdit = async (cancel = false) => {
    if (!editing) return;
    setBusy(true);
    try {
      const res = await api.updateShelterRequest(currentUser.id, editing.id, {
        urgency: editUrgency,
        status: cancel ? 'CANCELLED' : undefined,
        neededBlankets: editB,
        neededAdultJackets: editAJ,
        neededKidsJackets: editKJ,
      });
      await onRefresh();
      setEditing(null);
      if (res.flaggedClaimIds.length > 0) {
        onToast(`${res.flaggedClaimIds.length} run(s) flagged to reroute.`, 'warn');
      } else {
        onToast('Shelter need updated.', 'ok');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleReportOverdue = async (claim: Claim) => {
    setBusy(true);
    try {
      await api.reportOverdueClaim(currentUser.id, claim.id);
      await onRefresh();
      onToast(`${claim.bundleShortCode} reported overdue — need reopened.`, 'warn');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to report overdue', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createShelterRequest(currentUser.id, {
        shelterId: newShelterId || shelters[0]?.id,
        urgency: newUrgency,
        blankets: newB,
        adultJackets: newAJ,
        kidsJackets: newKJ,
      });
      await onRefresh();
      setShowNewModal(false);
      onToast('Request posted.', 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to post', 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 1. Header row */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-white">{t('Shelters')}</h2>
        <button
          onClick={() => setShowNewModal(true)}
          className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
        >
          <Plus className="h-3.5 w-3.5" />
          {t('Request')}
        </button>
      </div>

      {/* 2. Clean 4-shelter card list */}
      <div className="space-y-3">
        {shelters.map((s) => {
          const req =
            s.requests.find((r) => r.status === 'OPEN' || r.status === 'PARTIAL') ?? s.requests[0];
          const needTotal = req ? Math.max(1, totalItems(req.needed)) : 1;
          const delTotal = req ? totalItems(req.delivered) : 0;
          const transitTotal = req ? totalItems(req.inTransit) : 0;
          const delPct = Math.min(100, Math.round((delTotal / needTotal) * 100));
          const transitPct = Math.min(100 - delPct, Math.round((transitTotal / needTotal) * 100));

          return (
            <div
              key={s.id}
              className="rounded-2xl border border-white/10 bg-zinc-900/75 p-4 space-y-3"
            >
              {/* Name + weather + urgency */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">{s.name}</div>
                  <div className="flex items-center gap-2 text-xs text-zinc-500">
                    <span>{s.zone}</span>
                    {s.weather?.overnightLowC != null && (
                      <span
                        className={`inline-flex items-center gap-1 ${
                          s.weather.isColdWave ? 'text-sky-300 font-medium' : 'text-zinc-400'
                        }`}
                      >
                        <Snowflake className="h-3 w-3" />
                        {Math.round(s.weather.overnightLowC)}°C {t('tonight')}
                      </span>
                    )}
                  </div>
                </div>
                {req && <UrgencyBadge urgency={req.urgency} />}
              </div>

              {/* Single progress bar */}
              {req && (
                <div className="space-y-1.5">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800 flex">
                    <div className="h-full bg-emerald-500" style={{ width: `${delPct}%` }} />
                    <div className="h-full bg-sky-400" style={{ width: `${transitPct}%` }} />
                  </div>
                  <div className="text-xs text-zinc-400">
                    {delTotal} / {totalItems(req.needed)} {t('delivered')}
                    {transitTotal > 0 && (
                      <span className="text-sky-400"> · {transitTotal} {t('on the way')}</span>
                    )}
                  </div>
                </div>
              )}

              {/* Two minimal actions */}
              <div className="flex items-center gap-2 pt-0.5">
                {req && (
                  <button
                    onClick={() => openEditor(req)}
                    className="flex-1 rounded-xl border border-white/10 bg-zinc-800/80 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                  >
                    {t('Update Need')}
                  </button>
                )}
                <button
                  onClick={() =>
                    onShowQr(
                      s.name,
                      t('Shelter Door QR'),
                      s.doorQrCode,
                      s.doorQrCode.replace('BR:', ''),
                      s.address
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-800/80 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-700"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  QR
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* New Request Modal */}
      {showNewModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-3"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowNewModal(false);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-request-title"
            onSubmit={handleCreate}
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="new-request-title" className="text-base font-semibold text-white">{t('New Request')}</h3>
              <button
                type="button"
                aria-label="Close new request modal"
                onClick={() => setShowNewModal(false)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={newShelterId || shelters[0]?.id}
                onChange={(e) => setNewShelterId(e.target.value)}
                className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-white"
              >
                {shelters.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <select
                value={newUrgency}
                onChange={(e) => setNewUrgency(e.target.value as Urgency)}
                className="rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs text-white"
              >
                <option value="CRITICAL">{t('Urgent')}</option>
                <option value="HIGH">{t('High')}</option>
                <option value="NORMAL">{t('Normal')}</option>
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs text-zinc-400">
                {t('Blankets')}
                <input
                  type="number"
                  min={0}
                  value={newB}
                  onChange={(e) => setNewB(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Adult')}
                <input
                  type="number"
                  min={0}
                  value={newAJ}
                  onChange={(e) => setNewAJ(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Kids')}
                <input
                  type="number"
                  min={0}
                  value={newKJ}
                  onChange={(e) => setNewKJ(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
            </div>
            <button
              disabled={busy}
              type="submit"
              className="w-full rounded-xl bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950"
            >
              {busy ? t('Posting...') : t('Post Request')}
            </button>
          </form>
        </div>
      )}

      {/* Update Need Mid-Route Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 p-3"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditing(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="update-need-title"
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 id="update-need-title" className="text-base font-semibold text-white">{editing.shelterName}</h3>
              <button
                aria-label="Close update need modal"
                onClick={() => setEditing(null)}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <select
              value={editUrgency}
              onChange={(e) => setEditUrgency(e.target.value as Urgency)}
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
            >
              <option value="CRITICAL">{t('Urgent')}</option>
              <option value="HIGH">{t('High')}</option>
              <option value="NORMAL">{t('Normal')}</option>
            </select>

            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs text-zinc-400">
                {t('Blankets')}
                <input
                  type="number"
                  min={0}
                  value={editB}
                  onChange={(e) => setEditB(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Adult')}
                <input
                  type="number"
                  min={0}
                  value={editAJ}
                  onChange={(e) => setEditAJ(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
              <label className="text-xs text-zinc-400">
                {t('Kids')}
                <input
                  type="number"
                  min={0}
                  value={editKJ}
                  onChange={(e) => setEditKJ(Math.max(0, Number(e.target.value)))}
                  className="mt-1 w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-white"
                />
              </label>
            </div>

            <div className="flex gap-2">
              <button
                disabled={busy}
                onClick={() => handleSaveEdit(true)}
                className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs font-medium text-rose-300"
              >
                {t('Cancel Need')}
              </button>
              <button
                disabled={busy}
                onClick={() => handleSaveEdit(false)}
                className="flex-1 rounded-xl bg-amber-500 py-2.5 text-sm font-semibold text-zinc-950"
              >
                {t('Save')}
              </button>
            </div>

            {claims.some(
              (c) =>
                c.targetRequestId === editing.id &&
                (c.status === 'IN_TRANSIT' || c.status === 'REROUTE_NEEDED')
            ) && (
              <div className="border-t border-white/10 pt-3 space-y-2">
                <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  {t('Incoming runs')}
                </div>
                {claims
                  .filter(
                    (c) =>
                      c.targetRequestId === editing.id &&
                      (c.status === 'IN_TRANSIT' || c.status === 'REROUTE_NEEDED')
                  )
                  .map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-zinc-950/60 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-zinc-200">
                          {c.bundleShortCode} · {c.volunteerName}
                        </div>
                        {c.deliveryPin && (
                          <div className="font-mono text-[10px] font-semibold text-amber-300">
                            {t('Delivery PIN')}: {c.deliveryPin}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleReportOverdue(c)}
                        className="shrink-0 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20"
                      >
                        {t('Report overdue')}
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
