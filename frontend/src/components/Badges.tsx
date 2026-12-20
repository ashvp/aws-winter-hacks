import type { BundleStatus, ClaimStatus, ItemCounts, Urgency } from '@blanket-run/shared';
import { useLang } from '../translations';

export function formatItemsSummary(items: ItemCounts, t?: (english: string) => string): string {
  const tr = t ?? ((s: string) => s);
  const parts: string[] = [];
  if (items.blankets > 0) {
    parts.push(`${items.blankets} ${tr(items.blankets === 1 ? 'blanket' : 'blankets')}`);
  }
  const jackets = items.adultJackets + items.kidsJackets;
  if (jackets > 0) {
    parts.push(`${jackets} ${tr(jackets === 1 ? 'jacket' : 'jackets')}`);
  }
  return parts.length > 0 ? parts.join(' · ') : tr('0 items');
}

export function UrgencyBadge({ urgency }: { urgency: Urgency }) {
  const { t } = useLang();
  const dotColor: Record<Urgency, string> = {
    CRITICAL: 'bg-rose-400',
    HIGH: 'bg-amber-400',
    NORMAL: 'bg-sky-400',
  };
  const label: Record<Urgency, string> = {
    CRITICAL: 'Urgent',
    HIGH: 'High',
    NORMAL: 'Normal',
  };
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400">
      <span className={`h-2 w-2 rounded-full ${dotColor[urgency]}`} />
      {t(label[urgency])}
    </span>
  );
}

export function StatusBadge({ status }: { status: BundleStatus | ClaimStatus | string }) {
  const { t } = useLang();
  const styleMap: Record<string, string> = {
    AVAILABLE: 'bg-emerald-500/15 text-emerald-300',
    RESERVED: 'bg-amber-500/15 text-amber-300',
    IN_TRANSIT: 'bg-sky-500/15 text-sky-300',
    REROUTE_NEEDED: 'bg-rose-500/20 text-rose-300',
    DELIVERED: 'bg-teal-500/15 text-teal-300',
    FULFILLED: 'bg-teal-500/15 text-teal-300',
    PARTIAL: 'bg-amber-500/15 text-amber-300',
    OPEN: 'bg-sky-500/15 text-sky-300',
    EXPIRED: 'bg-zinc-800 text-zinc-400',
    CANCELLED: 'bg-zinc-800 text-zinc-400',
    RETURNED: 'bg-zinc-800 text-zinc-300',
  };
  const labelMap: Record<string, string> = {
    AVAILABLE: 'Ready',
    RESERVED: 'Reserved',
    IN_TRANSIT: 'In transit',
    REROUTE_NEEDED: 'Reroute',
    DELIVERED: 'Delivered',
    FULFILLED: 'Fulfilled',
    PARTIAL: 'Partial',
    OPEN: 'Open',
    EXPIRED: 'Expired',
    CANCELLED: 'Cancelled',
    RETURNED: 'Returned',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
        styleMap[status] ?? 'bg-zinc-800 text-zinc-300'
      }`}
    >
      {t(labelMap[status] ?? status.replace(/_/g, ' '))}
    </span>
  );
}

export function ItemPills({ items, compact = false }: { items: ItemCounts; compact?: boolean }) {
  const { t } = useLang();
  const size = compact ? 'text-xs' : 'text-sm';
  return (
    <p className={`${size} text-zinc-400`}>
      {formatItemsSummary(items, t)}
    </p>
  );
}

export function formatRelativeTime(iso: string, t?: (english: string) => string): string {
  const diffSec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (diffSec < 10) return t ? t('now') : 'now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  return `${diffHr}h ago`;
}
