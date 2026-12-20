import { CheckCircle2, AlertCircle } from 'lucide-react';
import type { ImpactStats } from '@blanket-run/shared';
import { useLang } from '../translations';

export function ImpactPage({ impact }: { impact: ImpactStats }) {
  const { t } = useLang();

  const cards = [
    {
      label: t('Items Delivered'),
      value: impact.totalDelivered,
      sub: `${impact.blanketsDelivered} ${t('blankets')} · ${impact.jacketsDelivered} ${t('jackets')}`,
      accent: 'text-emerald-300',
    },
    {
      label: t('In Transit'),
      value: impact.itemsInTransit,
      sub: `${impact.activeRuns} ${t('active')} · ${impact.itemsAvailable} ${t('Ready').toLowerCase()}`,
      accent: 'text-sky-300',
    },
    {
      label: t('Double-Claims Blocked'),
      value: impact.conflictsPrevented,
      sub: `${impact.leasesAutoReleased} ${t('expired auto-released')}`,
      accent: 'text-amber-300',
    },
    {
      label: t('Mid-Route Reroutes'),
      value: impact.reroutesCompleted,
      sub: `${impact.completedDeliveries} ${t('completed')}`,
      accent: 'text-violet-300',
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-white">{t('Public Impact')}</h2>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
            impact.integrityOk
              ? 'bg-emerald-500/15 text-emerald-300'
              : 'bg-rose-500/20 text-rose-300'
          }`}
        >
          {impact.integrityOk ? (
            <CheckCircle2 className="h-3.5 w-3.5" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5" />
          )}
          {impact.integrityOk ? t('Integrity verified') : t('Check needed')}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3">
        {cards.map((card) => (
          <div
            key={card.label}
            className="rounded-2xl border border-white/10 bg-zinc-900/75 p-4 space-y-1.5"
          >
            <div className={`text-3xl font-bold tabular-nums ${card.accent}`}>{card.value}</div>
            <div className="text-xs font-medium text-zinc-200">{card.label}</div>
            <div className="text-[11px] text-zinc-500">{card.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
