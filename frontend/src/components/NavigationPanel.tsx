import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  NavigationManeuver,
  NavigationRoute,
  NavigationStep,
  NavigationTravelMode,
} from '@blanket-run/shared';
import { formatDistance } from '@blanket-run/shared';
import { useLang } from '../translations';

interface NavigationPanelProps {
  route: NavigationRoute;
  travelMode: NavigationTravelMode;
  loading?: boolean;
  onChangeMode: (mode: NavigationTravelMode) => void;
  onClose: () => void;
}

interface FlatStep extends NavigationStep {
  legTitle: string;
  legKind: 'HUB_PICKUP' | 'SHELTER_DROP';
  stopNumber: number;
}

function ManeuverIcon({ maneuver, className }: { maneuver: NavigationManeuver; className?: string }) {
  switch (maneuver) {
    case 'TURN_LEFT':
      return <CornerUpLeft className={className} />;
    case 'TURN_RIGHT':
      return <CornerUpRight className={className} />;
    case 'ROUNDABOUT':
      return <RefreshCw className={className} />;
    case 'ARRIVE':
      return <Flag className={className} />;
    default:
      return <ArrowUp className={className} />;
  }
}

export function NavigationPanel({
  route,
  travelMode,
  loading = false,
  onChangeMode,
  onClose,
}: NavigationPanelProps) {
  const { t } = useLang();
  const flatSteps: FlatStep[] = useMemo(
    () =>
      route.legs.flatMap((leg) =>
        leg.steps.map((s) => ({
          ...s,
          legTitle: leg.targetName,
          legKind: leg.kind,
          stopNumber: leg.stopNumber,
        }))
      ),
    [route]
  );

  const [stepIdx, setStepIdx] = useState(0);
  const [voiceOn, setVoiceOn] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setStepIdx(0);
  }, [route.computedAt]);

  const currentStep = flatSteps[Math.min(stepIdx, Math.max(0, flatSteps.length - 1))];

  useEffect(() => {
    if (!voiceOn || !currentStep || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return;
    }
    window.speechSynthesis.cancel();
    const distPhrase = currentStep.distanceM > 0 ? `, for ${currentStep.distanceM} meters` : '';
    const utter = new SpeechSynthesisUtterance(`${currentStep.instruction}${distPhrase}`);
    utter.rate = 1.02;
    window.speechSynthesis.speak(utter);
  }, [voiceOn, stepIdx, currentStep?.instruction]);

  useEffect(() => {
    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  if (!currentStep) return null;

  return (
    <div className="rounded-2xl border border-white/15 bg-zinc-950/92 shadow-2xl backdrop-blur-md overflow-hidden">
      {/* Compact Next-Turn Banner */}
      <div className="p-3 flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500 text-zinc-950">
          <ManeuverIcon maneuver={currentStep.maneuver} className="h-5 w-5 stroke-[2.5]" />
        </div>

        <button
          onClick={() => setExpanded((e) => !e)}
          className="min-w-0 flex-1 text-left"
        >
          <div className="text-sm font-semibold text-white truncate">
            {currentStep.instruction}
          </div>
          <div className="text-[11px] text-zinc-400">
            {formatDistance(route.totalDistanceKm)} · ~{route.totalDurationMinutes} min
          </div>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setVoiceOn((v) => !v)}
            className={`rounded-lg p-1.5 ${
              voiceOn ? 'bg-emerald-500/20 text-emerald-300' : 'text-zinc-400 hover:text-white'
            }`}
            aria-label="Toggle voice guidance"
          >
            {voiceOn ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>
          <button
            onClick={() => setExpanded((e) => !e)}
            className="rounded-lg p-1.5 text-zinc-400 hover:text-white"
            aria-label="Toggle steps"
          >
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:text-white"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Expanded Details (collapsed by default so map stays uncluttered) */}
      {expanded && (
        <div className="border-t border-white/10">
          <div className="flex items-center justify-between px-3 py-2 bg-zinc-900/60">
            <div className="inline-flex rounded-lg bg-zinc-950 p-0.5 text-[11px]">
              {(['Car', 'Scooter', 'Walking'] as const).map((m) => (
                <button
                  key={m}
                  disabled={loading}
                  onClick={() => onChangeMode(m)}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    travelMode === m ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {m === 'Walking' ? t('Walk') : m === 'Scooter' ? t('Bike') : t('Car')}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 text-xs">
              <button
                disabled={stepIdx === 0}
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                className="rounded-lg p-1 text-zinc-300 disabled:opacity-30 hover:bg-zinc-800"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="font-mono text-[11px] text-zinc-400">
                {stepIdx + 1}/{flatSteps.length}
              </span>
              <button
                disabled={stepIdx >= flatSteps.length - 1}
                onClick={() => setStepIdx((i) => Math.min(flatSteps.length - 1, i + 1))}
                className="rounded-lg p-1 text-zinc-300 disabled:opacity-30 hover:bg-zinc-800"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="max-h-44 overflow-y-auto divide-y divide-white/5">
            {flatSteps.map((s, idx) => (
              <button
                key={`${s.stopNumber}-${idx}`}
                onClick={() => setStepIdx(idx)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs ${
                  idx === stepIdx ? 'bg-sky-500/15 text-white' : 'text-zinc-400 hover:bg-zinc-900'
                }`}
              >
                <ManeuverIcon maneuver={s.maneuver} className="h-3.5 w-3.5 shrink-0" />
                <span className="flex-1 truncate">{s.instruction}</span>
                <span className="font-mono text-[10px] text-zinc-500">
                  {s.distanceM > 0 ? `${s.distanceM}m` : 'END'}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
