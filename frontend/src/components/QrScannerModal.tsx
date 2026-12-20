import { useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import {
  Camera,
  CameraOff,
  Keyboard,
  X,
  CheckCircle2,
  Package,
  MapPin,
  AlertTriangle,
} from 'lucide-react';
import type { Bundle, Claim, QrScanResult, ShelterWithRequests, UserProfile } from '@blanket-run/shared';
import { totalItems } from '@blanket-run/shared';
import { api } from '../api';
import { enqueueOfflineAction } from '../offlineQueue';
import { ItemPills, StatusBadge, formatRelativeTime } from './Badges';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

import type { DeliveryReceipt } from './DeliveryReceiptModal';

interface QrScannerModalProps {
  currentUser: UserProfile;
  bundles: Bundle[];
  shelters: ShelterWithRequests[];
  initialMode?: 'lookup' | 'pickup' | 'deliver';
  initialClaim?: Claim | null;
  onClose: () => void;
  onDelivered?: (receipt: DeliveryReceipt) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'warn' | 'err') => void;
}

export function QrScannerModal({
  currentUser,
  bundles,
  shelters,
  initialMode = 'lookup',
  initialClaim = null,
  onClose,
  onDelivered,
  onRefresh,
  onToast,
}: QrScannerModalProps) {
  const { t } = useLang();
  const [manualCode, setManualCode] = useState('');
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scanResult, setScanResult] = useState<QrScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Pickup variance state
  const [actualBlankets, setActualBlankets] = useState(initialClaim?.carry.blankets ?? 0);
  const [actualAdult, setActualAdult] = useState(initialClaim?.carry.adultJackets ?? 0);
  const [actualKids, setActualKids] = useState(initialClaim?.carry.kidsJackets ?? 0);

  // Delivery / split state
  const [delBlankets, setDelBlankets] = useState(initialClaim?.carry.blankets ?? 0);
  const [delAdult, setDelAdult] = useState(initialClaim?.carry.adultJackets ?? 0);
  const [delKids, setDelKids] = useState(initialClaim?.carry.kidsJackets ?? 0);
  const [nextTargetReqId, setNextTargetReqId] = useState('');

  // Claim from QR scan state
  const [claimTargetReqId, setClaimTargetReqId] = useState('');
  const [proofAttached, setProofAttached] = useState(false);
  const [proofBusy, setProofBusy] = useState(false);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const readerId = 'blanket-run-qr-reader';

  const openRequests = shelters.flatMap((s) =>
    s.requests.filter((r) => r.status === 'OPEN' || r.status === 'PARTIAL')
  );

  useEffect(() => {
    if (!claimTargetReqId && openRequests.length > 0) {
      setClaimTargetReqId(openRequests[0].id);
    }
    if (!nextTargetReqId && initialClaim) {
      const other = openRequests.find((r) => r.id !== initialClaim.targetRequestId);
      if (other) setNextTargetReqId(other.id);
    }
  }, [openRequests.length]);

  useEffect(() => {
    return () => {
      if (scannerRef.current?.isScanning) {
        scannerRef.current.stop().catch(() => undefined);
      }
    };
  }, []);

  const stopCamera = async () => {
    if (scannerRef.current?.isScanning) {
      await scannerRef.current.stop().catch(() => undefined);
    }
    setCameraActive(false);
  };

  const handleClose = () => {
    stopCamera().catch(() => undefined);
    onClose();
  };

  useDialogA11y(true, handleClose);

  const startCamera = async () => {
    setCameraError(null);
    setError(null);
    try {
      const instance = new Html5Qrcode(readerId);
      scannerRef.current = instance;
      await instance.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        (decodedText) => {
          stopCamera().catch(() => undefined);
          setManualCode(decodedText);
          handleCodeSubmit(decodedText).catch(() => undefined);
        },
        () => undefined
      );
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Camera unavailable (${err.message}). Use short-code entry or tap a quick demo QR below.`
          : 'Camera unavailable. Use short-code entry below.'
      );
      setCameraActive(false);
    }
  };

  const getCurrentCoords = (): Promise<{ lat?: number; lng?: number }> =>
    new Promise((resolve) => {
      if (!navigator.geolocation) return resolve({});
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => resolve({}),
        { timeout: 3000, maximumAge: 10000 }
      );
    });

  const handleProofFile = async (file: File | null) => {
    if (!file || !initialClaim) return;
    setProofBusy(true);
    setError(null);
    try {
      const kind = initialMode === 'pickup' ? 'PICKUP' : 'DELIVERY';
      const contentType = file.type || 'image/jpeg';
      const presigned = await api.getProofUploadUrl(initialClaim.id, kind, contentType);
      if (presigned.uploadUrl) {
        await fetch(presigned.uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': contentType },
          body: file,
        });
      }
      await api.recordClaimProof(initialClaim.id, kind, presigned.storageKey, contentType);
      setProofAttached(true);
      onToast(t('Photo proof attached'), 'ok');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo upload failed');
    } finally {
      setProofBusy(false);
    }
  };

  const handleCodeSubmit = async (codeOverride?: string) => {
    const code = (codeOverride ?? manualCode).trim();
    if (!code) return;
    setError(null);
    setBusy(true);

    try {
      if (initialMode === 'pickup' && initialClaim) {
        const coords = await getCurrentCoords();
        const payload = {
          qrCode: code,
          actualBlankets,
          actualAdultJackets: actualAdult,
          actualKidsJackets: actualKids,
          ...coords,
        };
        const idemKey = crypto.randomUUID();
        try {
          if (!navigator.onLine) throw new TypeError('offline');
          await api.pickupClaim(currentUser.id, initialClaim.id, payload, idemKey);
          await onRefresh();
          onToast(`Picked up ${initialClaim.bundleShortCode}! Live GPS tracking started.`, 'ok');
        } catch (err) {
          if (!navigator.onLine || err instanceof TypeError) {
            await enqueueOfflineAction({
              path: `/api/claims/${initialClaim.id}/pickup`,
              method: 'POST',
              body: payload,
              idempotencyKey: idemKey,
              label: `Pickup ${initialClaim.bundleShortCode}`,
            });
            onToast(t('Saved offline — will sync automatically'), 'warn');
          } else {
            throw err;
          }
        }
        onClose();
        return;
      }

      if (initialMode === 'deliver' && initialClaim) {
        const coords = await getCurrentCoords();
        const isSplit =
          delBlankets < initialClaim.carry.blankets ||
          delAdult < initialClaim.carry.adultJackets ||
          delKids < initialClaim.carry.kidsJackets;
        const payload = {
          qrCode: code,
          deliveredBlankets: delBlankets,
          deliveredAdultJackets: delAdult,
          deliveredKidsJackets: delKids,
          nextTargetRequestId: isSplit ? nextTargetReqId : undefined,
          ...coords,
        };
        const idemKey = crypto.randomUUID();
        try {
          if (!navigator.onLine) throw new TypeError('offline');
          await api.deliverClaim(currentUser.id, initialClaim.id, payload, idemKey);
          await onRefresh();
          onToast(
            isSplit
              ? `Split delivery logged! Continuing with remaining items.`
              : `Delivery QR verified for ${initialClaim.bundleShortCode}! GPS stopped.`,
            'ok'
          );
          if (!isSplit && onDelivered) {
            onDelivered({
              bundleShortCode: initialClaim.bundleShortCode || 'Bundle',
              shelterName: initialClaim.targetShelterName || 'Shelter',
              items: {
                blankets: delBlankets,
                adultJackets: delAdult,
                kidsJackets: delKids,
              },
              qrCode: code,
              deliveredAt: new Date().toISOString(),
              photoProofAttached: proofAttached,
            });
          }
        } catch (err) {
          if (!navigator.onLine || err instanceof TypeError) {
            await enqueueOfflineAction({
              path: `/api/claims/${initialClaim.id}/deliver`,
              method: 'POST',
              body: payload,
              idempotencyKey: idemKey,
              label: `Deliver ${initialClaim.bundleShortCode}`,
            });
            onToast(t('Saved offline — will sync automatically'), 'warn');
          } else {
            throw err;
          }
        }
        onClose();
        return;
      }

      const result = await api.scanQr(currentUser.id, code);
      setScanResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Scan failed');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickClaimFromScan = async (bundle: Bundle) => {
    if (!claimTargetReqId) return;
    setBusy(true);
    setError(null);
    try {
      await api.createClaim(currentUser.id, {
        bundleId: bundle.id,
        targetRequestId: claimTargetReqId,
        expectedVersion: bundle.version,
      });
      await onRefresh();
      onToast(`Claimed ${bundle.shortCode} atomically via QR!`, 'ok');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not claim bundle');
    } finally {
      setBusy(false);
    }
  };

  const isSplitSelected =
    initialMode === 'deliver' &&
    initialClaim &&
    (delBlankets < initialClaim.carry.blankets ||
      delAdult < initialClaim.carry.adultJackets ||
      delKids < initialClaim.carry.kidsJackets);

  const quickChips =
    initialMode === 'pickup' && initialClaim
      ? [{ label: `Simulate: ${initialClaim.bundleShortCode}`, code: initialClaim.bundleQrCode || initialClaim.bundleShortCode || '' }]
      : initialMode === 'deliver' && initialClaim
        ? [
            { label: `Bundle QR: ${initialClaim.bundleShortCode}`, code: initialClaim.bundleQrCode || '' },
            {
              label: `Door QR: ${initialClaim.targetShelterDoorQrCode}`,
              code: initialClaim.targetShelterDoorQrCode || '',
            },
          ]
        : [
            ...bundles.slice(0, 4).map((b) => ({ label: b.shortCode, code: b.qrCode })),
            ...shelters.slice(0, 2).map((s) => ({ label: s.name.split(' ')[0] + ' Door', code: s.doorQrCode })),
          ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-scanner-title"
        className="w-full max-w-md max-h-[92vh] overflow-y-auto rounded-2xl border border-white/10 bg-zinc-900 shadow-2xl"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-white/10 bg-zinc-900/95 px-4 py-3 backdrop-blur">
          <div>
            <h3 id="qr-scanner-title" className="font-semibold text-white">
              {initialMode === 'pickup'
                ? `${t('Verify Pickup QR')} (${initialClaim?.bundleShortCode})`
                : initialMode === 'deliver'
                  ? `${t('Verify Delivery QR')} (${initialClaim?.bundleShortCode})`
                  : t('Scan Bundle or Shelter QR')}
            </h3>
            <p className="text-xs text-zinc-400">
              {initialMode === 'pickup'
                ? t('Scan the bag sticker to start IN_TRANSIT & GPS tracking')
                : initialMode === 'deliver'
                  ? t('Scan either the bag QR OR the shelter door QR')
                  : t('Check contents, custody trail, or claim on the spot')}
            </p>
          </div>
          <button
            onClick={handleClose}
            aria-label={t('Close')}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 p-4">
          {/* Camera viewport */}
          <div className="overflow-hidden rounded-xl border border-white/10 bg-zinc-950">
            <div id={readerId} className={cameraActive ? 'min-h-[220px]' : 'hidden'} />
            {!cameraActive && (
              <div className="flex flex-col items-center justify-center gap-2 py-6 px-4 text-center">
                <Camera className="h-8 w-8 text-amber-400" />
                <p className="text-xs text-zinc-400">
                  {t('Use your phone camera to scan printed QR labels, or type the short code below.')}
                </p>
                <button
                  onClick={startCamera}
                  className="mt-1 inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-400"
                >
                  <Camera className="h-4 w-4" />
                  {t('Start Camera Scanner')}
                </button>
              </div>
            )}
            {cameraActive && (
              <div className="flex justify-center border-t border-white/10 p-2">
                <button
                  onClick={() => stopCamera()}
                  className="inline-flex min-h-[36px] items-center gap-1 text-xs text-zinc-300 hover:text-white"
                >
                  <CameraOff className="h-3.5 w-3.5" />
                  {t('Stop camera')}
                </button>
              </div>
            )}
          </div>

          {cameraError && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              {cameraError}
            </div>
          )}

          {/* Pickup count reconciliation */}
          {initialMode === 'pickup' && initialClaim && (
            <div className="rounded-xl border border-white/10 bg-zinc-800/50 p-3 space-y-2">
              <div className="text-xs font-semibold text-zinc-300">
                {t('Confirm Actual Physical Count (reconciles variance)')}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="text-[11px] text-zinc-400">
                  {t('Blankets')}
                  <input
                    type="number"
                    min={0}
                    value={actualBlankets}
                    onChange={(e) => setActualBlankets(Math.max(0, Number(e.target.value)))}
                    className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-950 px-2 py-1.5 text-sm text-white"
                  />
                </label>
                <label className="text-[11px] text-zinc-400">
                  {t('Adult Jkt')}
                  <input
                    type="number"
                    min={0}
                    value={actualAdult}
                    onChange={(e) => setActualAdult(Math.max(0, Number(e.target.value)))}
                    className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-950 px-2 py-1.5 text-sm text-white"
                  />
                </label>
                <label className="text-[11px] text-zinc-400">
                  {t('Kids Jkt')}
                  <input
                    type="number"
                    min={0}
                    value={actualKids}
                    onChange={(e) => setActualKids(Math.max(0, Number(e.target.value)))}
                    className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-950 px-2 py-1.5 text-sm text-white"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Delivery / split-delivery counts */}
          {initialMode === 'deliver' && initialClaim && (
            <div className="rounded-xl border border-white/10 bg-zinc-800/50 p-3 space-y-2">
              <div className="text-xs font-semibold text-zinc-300">
                {t('Quantity Dropped')} · {initialClaim.targetShelterName}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <label className="text-[11px] text-zinc-400">
                  {t('Blankets')} (/{initialClaim.carry.blankets})
                  <input
                    type="number"
                    min={0}
                    max={initialClaim.carry.blankets}
                    value={delBlankets}
                    onChange={(e) =>
                      setDelBlankets(
                        Math.min(initialClaim.carry.blankets, Math.max(0, Number(e.target.value)))
                      )
                    }
                    className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-950 px-2 py-1.5 text-sm text-white"
                  />
                </label>
                <label className="text-[11px] text-zinc-400">
                  {t('Adult')} (/{initialClaim.carry.adultJackets})
                  <input
                    type="number"
                    min={0}
                    max={initialClaim.carry.adultJackets}
                    value={delAdult}
                    onChange={(e) =>
                      setDelAdult(
                        Math.min(initialClaim.carry.adultJackets, Math.max(0, Number(e.target.value)))
                      )
                    }
                    className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-950 px-2 py-1.5 text-sm text-white"
                  />
                </label>
                <label className="text-[11px] text-zinc-400">
                  {t('Kids')} (/{initialClaim.carry.kidsJackets})
                  <input
                    type="number"
                    min={0}
                    max={initialClaim.carry.kidsJackets}
                    value={delKids}
                    onChange={(e) =>
                      setDelKids(
                        Math.min(initialClaim.carry.kidsJackets, Math.max(0, Number(e.target.value)))
                      )
                    }
                    className="mt-1 w-full rounded-lg border border-white/10 bg-zinc-950 px-2 py-1.5 text-sm text-white"
                  />
                </label>
              </div>
              {isSplitSelected && (
                <label className="block pt-1 text-[11px] text-amber-300">
                  {t('Send remaining items to shelter:')}
                  <select
                    value={nextTargetReqId}
                    onChange={(e) => setNextTargetReqId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-amber-500/40 bg-zinc-950 px-2 py-2 text-xs text-white"
                  >
                    {openRequests
                      .filter((r) => r.id !== initialClaim.targetRequestId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.shelterName} ({t(r.urgency === 'CRITICAL' ? 'Urgent' : r.urgency === 'HIGH' ? 'High' : 'Normal')} · {t('needs')} {totalItems(r.remaining)})
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {/* Manual fallback */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleCodeSubmit().catch(() => undefined);
            }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Keyboard className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
              <input
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder={
                  initialMode === 'lookup'
                    ? t('Type B101 or BR:SHL-YAMUNA')
                    : 'B101, Door QR, or 4-digit PIN'
                }
                aria-label="Bundle or shelter QR code"
                className="w-full rounded-xl border border-white/10 bg-zinc-950 pl-9 pr-3 py-2 text-sm text-white placeholder:text-zinc-500 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={busy || !manualCode.trim()}
              className="min-h-[44px] rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {busy ? '...' : initialMode === 'lookup' ? t('Lookup') : t('Verify')}
            </button>
          </form>

          {/* Optional photo proof upload on pickup/delivery */}
          {(initialMode === 'pickup' || initialMode === 'deliver') && initialClaim && (
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-white/15 bg-zinc-950/60 px-3 py-2 text-xs text-zinc-300 hover:border-amber-400/50 hover:text-white">
              <Camera className="h-3.5 w-3.5 text-amber-400" />
              <span>
                {proofBusy
                  ? 'Uploading...'
                  : proofAttached
                    ? t('Photo proof attached')
                    : t('Attach photo proof')}
              </span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={proofBusy}
                className="hidden"
                onChange={(e) => handleProofFile(e.target.files?.[0] ?? null)}
              />
            </label>
          )}

          {/* 1-tap demo QR simulation chips */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
              {t('Quick Demo Scan Chips')}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {quickChips.map((chip) => (
                <button
                  key={chip.code}
                  type="button"
                  disabled={busy || !chip.code}
                  onClick={() => {
                    setManualCode(chip.code);
                    handleCodeSubmit(chip.code).catch(() => undefined);
                  }}
                  className="rounded-lg border border-white/10 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-amber-200 hover:border-amber-500/60 hover:bg-zinc-700"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-xs text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Lookup Result */}
          {scanResult?.kind === 'BUNDLE' && scanResult.bundle && (
            <div className="rounded-xl border border-white/10 bg-zinc-800/60 p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Package className="h-4 w-4 text-amber-400" />
                    <span className="font-bold text-white">{scanResult.bundle.shortCode}</span>
                    <span className="font-mono text-xs text-zinc-400">
                      {scanResult.bundle.qrCode}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-zinc-400">
                    Hub: {scanResult.bundle.collectionPointName} · v{scanResult.bundle.version}
                  </div>
                </div>
                <StatusBadge status={scanResult.bundle.status} />
              </div>

              <ItemPills items={scanResult.bundle.items} compact />

              {scanResult.bundle.status === 'AVAILABLE' && openRequests.length > 0 && (
                <div className="space-y-2 border-t border-white/10 pt-2.5">
                  <select
                    value={claimTargetReqId}
                    onChange={(e) => setClaimTargetReqId(e.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-zinc-950 px-2.5 py-2 text-xs text-white"
                  >
                    {openRequests.map((r) => (
                      <option key={r.id} value={r.id}>
                        Deliver to: {r.shelterName} ({r.urgency})
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => handleQuickClaimFromScan(scanResult.bundle!)}
                    disabled={busy}
                    className="w-full min-h-[44px] rounded-xl bg-amber-500 py-2 text-sm font-semibold text-zinc-950 hover:bg-amber-400"
                  >
                    {t('Claim This Bundle Now')}
                  </button>
                </div>
              )}

              {scanResult.events && scanResult.events.length > 0 && (
                <div className="border-t border-white/10 pt-2.5 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    {t('Chain of Custody Timeline')}
                  </div>
                  {scanResult.events.slice(0, 5).map((ev) => (
                    <div key={ev.id} className="flex items-start gap-2 text-xs">
                      <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-emerald-400" />
                      <div className="min-w-0">
                        <span className="text-zinc-200">{ev.message}</span>
                        <span className="ml-1.5 text-[10px] text-zinc-500">
                          {formatRelativeTime(ev.createdAt, t)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {scanResult?.kind === 'SHELTER' && scanResult.shelter && (
            <div className="rounded-xl border border-white/10 bg-zinc-800/60 p-3.5 space-y-2">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-sky-400" />
                <span className="font-semibold text-white">{scanResult.shelter.name}</span>
              </div>
              <div className="text-xs text-zinc-400">
                Door QR: <span className="font-mono text-zinc-200">{scanResult.shelter.doorQrCode}</span> ·{' '}
                {scanResult.shelter.address}
              </div>
              <div className="pt-1 text-xs text-emerald-300">
                {scanResult.matchingClaims?.length ?? 0} incoming run(s) ready to verify drop-off here.
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
