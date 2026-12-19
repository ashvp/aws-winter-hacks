import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer, X, Copy, Check } from 'lucide-react';

interface QrModalProps {
  title: string;
  subtitle: string;
  qrValue: string;
  shortCode?: string;
  details?: string;
  onClose: () => void;
}

export function QrModal({ title, subtitle, qrValue, shortCode, details, onClose }: QrModalProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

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
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-3">
      <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div>
            <h3 className="font-semibold text-white">{title}</h3>
            <p className="text-xs text-slate-400">{subtitle}</p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Close QR modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="printable-qr flex flex-col items-center p-6 text-center">
          <div className="rounded-2xl bg-white p-3 shadow-lg">
            {dataUrl ? (
              <img src={dataUrl} alt={`QR code ${qrValue}`} className="h-52 w-52" />
            ) : (
              <div className="h-52 w-52 animate-pulse rounded-xl bg-slate-200" />
            )}
          </div>
          {shortCode && (
            <div className="mt-4 rounded-xl bg-amber-500/15 border border-amber-500/40 px-4 py-1 text-lg font-bold tracking-widest text-amber-300">
              {shortCode}
            </div>
          )}
          <div className="mt-2 font-mono text-sm text-slate-300">{qrValue}</div>
          {details && <p className="mt-1.5 text-xs text-slate-400">{details}</p>}
          <p className="mt-2 text-[11px] text-slate-500">
            Scan with phone camera inside Blanket Run to verify custody & stock.
          </p>
        </div>

        <div className="flex gap-2 border-t border-slate-800 p-3">
          <button
            onClick={handleCopy}
            className="flex-1 flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-700"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copied' : 'Copy Code'}
          </button>
          <button
            onClick={() => window.print()}
            className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-amber-500 px-3 py-2.5 text-sm font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Printer className="h-4 w-4" />
            Print Label
          </button>
        </div>
      </div>
    </div>
  );
}
