import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer, X, Copy, Check } from 'lucide-react';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

interface QrModalProps {
  title: string;
  subtitle: string;
  qrValue: string;
  shortCode?: string;
  details?: string;
  onClose: () => void;
}

export function QrModal({ title, subtitle, qrValue, shortCode, details, onClose }: QrModalProps) {
  const { t } = useLang();
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useDialogA11y(true, onClose);

  useEffect(() => {
    QRCode.toDataURL(qrValue, {
      width: 280,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(setDataUrl)
      .catch(() => setDataUrl(''));
  }, [qrValue]);

  const handleCopy = () => {
    navigator.clipboard?.writeText(qrValue).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-3"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="qr-modal-title"
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div>
            <h3 id="qr-modal-title" className="font-semibold text-white">{title}</h3>
            <p className="text-xs text-zinc-400">{subtitle}</p>
          </div>
          <button
            onClick={onClose}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
            aria-label={t('Close')}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="printable-qr flex flex-col items-center p-6 text-center">
          <div className="rounded-2xl bg-white p-3 shadow-lg">
            {dataUrl ? (
              <img src={dataUrl} alt={`QR code ${qrValue}`} className="h-52 w-52" />
            ) : (
              <div className="h-52 w-52 animate-pulse rounded-xl bg-zinc-200" />
            )}
          </div>
          {shortCode && (
            <div className="mt-4 rounded-xl bg-amber-500/15 border border-amber-500/40 px-4 py-1 text-lg font-bold tracking-widest text-amber-300">
              {shortCode}
            </div>
          )}
          <div className="mt-2 font-mono text-sm text-zinc-300">{qrValue}</div>
          {details && <p className="mt-1.5 text-xs text-zinc-400">{details}</p>}
          <p className="mt-2 text-[11px] text-zinc-500">
            {t('Scan with phone camera inside Blanket Run to verify custody & stock.')}
          </p>
        </div>

        <div className="flex gap-2 border-t border-white/10 p-3">
          <button
            onClick={handleCopy}
            className="flex-1 flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-zinc-800 px-3 py-2.5 text-sm font-medium text-zinc-200 hover:bg-zinc-700"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            {copied ? t('Copied') : t('Copy Code')}
          </button>
          <button
            onClick={() => window.print()}
            className="flex-1 flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400"
          >
            <Printer className="h-4 w-4" />
            {t('Print Label')}
          </button>
        </div>
      </div>
    </div>
  );
}
