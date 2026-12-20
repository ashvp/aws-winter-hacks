import { CheckCircle2, Printer, QrCode, X } from 'lucide-react';
import type { ItemCounts } from '@blanket-run/shared';
import { formatItemsSummary } from './Badges';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

export interface DeliveryReceipt {
  bundleShortCode: string;
  shelterName: string;
  items: ItemCounts;
  qrCode: string;
  deliveredAt: string;
  photoProofAttached?: boolean;
}

interface DeliveryReceiptModalProps {
  receipt: DeliveryReceipt;
  onClose: () => void;
  onViewImpact: () => void;
}

export function DeliveryReceiptModal({
  receipt,
  onClose,
  onViewImpact,
}: DeliveryReceiptModalProps) {
  const { t } = useLang();
  useDialogA11y(true, onClose);

  const timeLabel = new Date(receipt.deliveredAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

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
        aria-labelledby="delivery-receipt-title"
        className="w-full max-w-sm rounded-2xl border border-emerald-500/35 bg-zinc-900 p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div>
              <h3 id="delivery-receipt-title" className="text-base font-semibold text-white">
                {t('Delivery Confirmed')}
              </h3>
              <p className="text-xs text-zinc-400">
                {receipt.bundleShortCode} → {receipt.shelterName}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label={t('Close')}
            className="inline-flex min-h-[44px] min-w-[44px] -mr-2 -mt-2 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="printable-qr rounded-xl border border-white/10 bg-zinc-950/70 p-4 space-y-2 text-center">
          <div className="text-lg font-semibold text-emerald-300">
            {formatItemsSummary(receipt.items, t)}
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-zinc-800 px-3 py-1 text-[11px] text-zinc-300">
            <QrCode className="h-3.5 w-3.5 text-emerald-400" />
            <span>{t('Verified QR handoff')}</span>
            <span>·</span>
            <span className="tabular-nums">{timeLabel}</span>
          </div>
          {receipt.photoProofAttached && (
            <div className="text-[11px] text-sky-300">{t('Photo proof attached')}</div>
          )}
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => window.print()}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-zinc-800 px-3 py-2.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
            aria-label={t('Print')}
          >
            <Printer className="h-4 w-4" />
            {t('Print')}
          </button>
          <button
            onClick={onViewImpact}
            className="flex-1 min-h-[44px] rounded-xl border border-white/10 bg-zinc-800 px-3 py-2.5 text-sm font-medium text-zinc-100 hover:bg-zinc-700"
          >
            {t('View Impact')}
          </button>
          <button
            onClick={onClose}
            className="flex-1 min-h-[44px] rounded-xl bg-emerald-500 px-3 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-emerald-400"
          >
            {t('Done')}
          </button>
        </div>
      </div>
    </div>
  );
}
