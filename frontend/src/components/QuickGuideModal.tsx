import { HelpCircle, X } from 'lucide-react';
import { useDialogA11y } from './useDialogA11y';
import { useLang } from '../translations';

interface QuickGuideModalProps {
  onClose: () => void;
  onOpenDemoLab: () => void;
}

export function QuickGuideModal({ onClose, onOpenDemoLab }: QuickGuideModalProps) {
  const { t } = useLang();
  useDialogA11y(true, onClose);

  const steps = [
    {
      num: '1',
      title: t('Claim & Scan at Hub'),
      desc: t('Pick a nearby bundle (locked atomically so no duplicates) and scan its bag QR at pickup.'),
    },
    {
      num: '2',
      title: t('Drive with Live Map & GPS'),
      desc: t('Follow turn-by-turn routes. If a shelter cancels mid-route, tap Auto-fix to redirect fairly.'),
    },
    {
      num: '3',
      title: t('Scan Door QR to Complete'),
      desc: t('Scan the shelter door QR on arrival to confirm handoff and update public impact live.'),
    },
  ];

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
        aria-labelledby="quick-guide-title"
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-5 w-5 text-amber-400" />
            <h3 id="quick-guide-title" className="text-base font-semibold text-white">
              {t('Quick Guide')}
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

        <ol className="space-y-3">
          {steps.map((step) => (
            <li
              key={step.num}
              className="flex items-start gap-3 rounded-xl border border-white/10 bg-zinc-950/60 p-3"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-xs font-bold text-amber-300">
                {step.num}
              </span>
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-medium text-white">{step.title}</div>
                <p className="text-xs leading-relaxed text-zinc-400">{step.desc}</p>
              </div>
            </li>
          ))}
        </ol>

        <div className="flex gap-2">
          <button
            onClick={() => {
              onClose();
              onOpenDemoLab();
            }}
            className="flex-1 min-h-[44px] rounded-xl border border-white/10 bg-zinc-800 px-3 py-2.5 text-sm font-medium text-zinc-100 hover:bg-zinc-700"
          >
            {t('Open Demo Lab')}
          </button>
          <button
            onClick={onClose}
            className="flex-1 min-h-[44px] rounded-xl bg-amber-500 px-3 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-amber-400"
          >
            {t('Got it')}
          </button>
        </div>
      </div>
    </div>
  );
}
