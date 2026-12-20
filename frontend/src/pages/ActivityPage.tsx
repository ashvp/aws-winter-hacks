import { useState } from 'react';
import type { CustodyEvent } from '@blanket-run/shared';
import { formatRelativeTime } from '../components/Badges';
import { useLang } from '../translations';

export function ActivityPage({ events }: { events: CustodyEvent[] }) {
  const { t } = useLang();
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? events : events.slice(0, 12);

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-white">{t('Activity')}</h2>

      <div className="divide-y divide-white/5 rounded-2xl border border-white/10 bg-zinc-900/75 overflow-hidden">
        {visible.map((ev) => (
          <div key={ev.id} className="p-3.5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-200">
                {ev.bundleShortCode ? `${ev.bundleShortCode} · ` : ''}
                {ev.eventType.replace(/_/g, ' ').toLowerCase()}
              </span>
              <span className="text-[11px] text-zinc-500 shrink-0">
                {formatRelativeTime(ev.createdAt, t)}
              </span>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">{ev.message}</p>
          </div>
        ))}
      </div>

      {events.length > 12 && (
        <button
          onClick={() => setShowAll((s) => !s)}
          className="w-full py-2 text-xs font-medium text-zinc-400 hover:text-white"
        >
          {showAll ? t('Show less') : `${t('Show all')} (${events.length})`}
        </button>
      )}
    </div>
  );
}
