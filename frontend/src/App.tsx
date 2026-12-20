import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  FlaskConical,
  HelpCircle,
  Home,
  Map as MapIcon,
  Package,
  QrCode,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import type {
  Claim,
  DashboardSnapshot,
  GpsPing,
  NavigationRoute,
  NavigationTravelMode,
  UserProfile,
} from '@blanket-run/shared';
import { haversineKm } from '@blanket-run/shared';
import { api, getStoredToken, setStoredToken } from './api';
import { flushOfflineQueue, listOfflineActions } from './offlineQueue';
import { AuthModal } from './components/AuthModal';
import { DemoLabDrawer } from './components/DemoLabDrawer';
import { DeliveryReceiptModal, type DeliveryReceipt } from './components/DeliveryReceiptModal';
import { QrModal } from './components/QrModal';
import { QrScannerModal } from './components/QrScannerModal';
import { QuickGuideModal } from './components/QuickGuideModal';
import { RerouteModal } from './components/RerouteModal';
import { ActivityPage } from './pages/ActivityPage';
import { HubsPage } from './pages/HubsPage';
import { ImpactPage } from './pages/ImpactPage';
import { MapPage } from './pages/MapPage';
import { RunsPage } from './pages/RunsPage';
import { SheltersPage } from './pages/SheltersPage';
import { LANG_LABELS, useLang } from './translations';

type Tab = 'runs' | 'map' | 'hubs' | 'shelters' | 'activity' | 'impact';

interface ToastState {
  msg: string;
  tone: 'ok' | 'warn' | 'err';
}

export function App() {
  const { lang, cycleLang, t } = useLang();
  const [data, setData] = useState<DashboardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [authUser, setAuthUser] = useState<UserProfile | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const [userId, setUserId] = useState<string>('vol-aarav');
  const [tab, setTab] = useState<Tab>(() =>
    typeof window !== 'undefined' && window.location.hash === '#/impact' ? 'impact' : 'runs'
  );
  const [toast, setToast] = useState<ToastState | null>(null);
  const [trails, setTrails] = useState<Record<string, GpsPing[]>>({});

  // Modals
  const [showDemoLab, setShowDemoLab] = useState(false);
  const [showQuickGuide, setShowQuickGuide] = useState(false);
  const [deliveryReceipt, setDeliveryReceipt] = useState<DeliveryReceipt | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [syncError, setSyncError] = useState(false);
  const [scannerState, setScannerState] = useState<{
    open: boolean;
    mode: 'lookup' | 'pickup' | 'deliver';
    claim: Claim | null;
  }>({ open: false, mode: 'lookup', claim: null });
  const [rerouteClaim, setRerouteClaim] = useState<Claim | null>(null);
  const [qrModal, setQrModal] = useState<{
    title: string;
    subtitle: string;
    qrValue: string;
    shortCode?: string;
    details?: string;
  } | null>(null);

  // Navigation state
  const [navRoute, setNavRoute] = useState<NavigationRoute | null>(null);
  const [navMode, setNavMode] = useState<NavigationTravelMode>('Car');
  const [navLoading, setNavLoading] = useState(false);
  const navStopSigRef = useRef<string | null>(null);

  // Shared vehicle phone GPS watcher
  const [vehicleGpsActive, setVehicleGpsActive] = useState(false);
  const watchIdRef = useRef<number | null>(null);
  const lastPingRef = useRef<{ lat: number; lng: number; ts: number } | null>(null);

  // Cost-safe Live City Autopilot (auto-stops after 40 ticks / ~3 min, pauses when tab hidden)
  const [autopilotOn, setAutopilotOn] = useState(false);
  const autopilotTickRef = useRef(0);
  const autopilotBusyRef = useRef(false);

  const showToast = useCallback((msg: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    setToast({ msg, tone });
    if (tone === 'err' && /sign in required|401|auth/i.test(msg)) {
      setShowAuthModal(true);
    }
    setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, 3200);
  }, []);

  const syncOfflineQueue = useCallback(async () => {
    const res = await flushOfflineQueue(async (item) => {
      await api.replayQueuedAction(item.path, item.method, item.body, item.idempotencyKey);
    });
    setQueuedCount(res.remaining);
    if (res.synced > 0) {
      showToast(`Synced ${res.synced} queued action(s).`, 'ok');
    }
  }, [showToast]);

  useEffect(() => {
    if (!getStoredToken()) return;
    api
      .me()
      .then((res) => {
        setAuthUser(res.user);
        setUserId(res.user.id);
      })
      .catch(() => {
        setStoredToken(null);
        setAuthUser(null);
      });
  }, []);

  useEffect(() => {
    listOfflineActions().then((items) => setQueuedCount(items.length)).catch(() => undefined);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const snap = await api.bootstrap(userId);
      setData(snap);
      setSyncError(false);
      const activeIds = snap.claims
        .filter((c) => c.status === 'IN_TRANSIT' || c.status === 'REROUTE_NEEDED')
        .map((c) => c.id);
      if (activeIds.length > 0) {
        const entries = await Promise.all(
          activeIds.map(async (id) => {
            try {
              const res = await api.getTrail(id);
              return [id, res.trail] as const;
            } catch {
              return [id, []] as const;
            }
          })
        );
        setTrails(Object.fromEntries(entries));
      }
    } catch (err) {
      console.error('Refresh error:', err);
      setSyncError(true);
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false);
      syncOfflineQueue()
        .then(() => refresh())
        .catch(() => undefined);
    };
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refresh, syncOfflineQueue]);

  useEffect(() => {
    refresh().catch(() => undefined);
    const id = setInterval(() => {
      refresh().catch(() => undefined);
    }, 5000);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    if (!vehicleGpsActive || !data) return;
    const stillActive = data.claims.some(
      (c) =>
        c.volunteerId === userId &&
        (c.status === 'IN_TRANSIT' || c.status === 'REROUTE_NEEDED')
    );
    if (!stillActive) {
      if (watchIdRef.current !== null) navigator.geolocation?.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
      setVehicleGpsActive(false);
      showToast('Trip finished — GPS stopped.', 'ok');
    }
  }, [data, vehicleGpsActive, userId, showToast]);

  const toggleVehicleGps = () => {
    if (vehicleGpsActive) {
      if (watchIdRef.current !== null) navigator.geolocation?.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
      setVehicleGpsActive(false);
      showToast('GPS stopped.', 'warn');
      return;
    }

    if (!navigator.geolocation) {
      showToast('GPS unavailable on this device.', 'warn');
      return;
    }

    if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
    lastPingRef.current = null;
    setVehicleGpsActive(true);
    showToast('Vehicle GPS enabled.', 'ok');

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const { latitude: lat, longitude: lng, accuracy, speed } = pos.coords;
        const now = Date.now();
        const prev = lastPingRef.current;
        if (prev) {
          const movedKm = haversineKm(prev.lat, prev.lng, lat, lng);
          if (movedKm < 0.04 && now - prev.ts < 15_000) return;
        }
        lastPingRef.current = { lat, lng, ts: now };
        api
          .sendVehicleGpsPing(userId, {
            lat,
            lng,
            accuracyM: accuracy ? Math.round(accuracy) : undefined,
            speedKmh: speed ? Math.round(speed * 3.6) : undefined,
            source: 'PHONE_GPS',
          })
          .then(() => refresh())
          .catch(() => undefined);
      },
      (err) => {
        showToast(`GPS error: ${err.message}`, 'warn');
        setVehicleGpsActive(false);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
    );
  };

  const startTripNavigation = useCallback(
    async (modeOverride?: NavigationTravelMode) => {
      const mode = modeOverride ?? navMode;
      setNavMode(mode);
      setNavLoading(true);
      try {
        const route = await api.getTripNavigation(userId, mode);
        setNavRoute(route);
        setTab('map');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'No active route', 'warn');
      } finally {
        setNavLoading(false);
      }
    },
    [userId, navMode, showToast]
  );

  const startSingleStopNavigation = useCallback(
    async (target: {
      id: string;
      name: string;
      kind: 'HUB_PICKUP' | 'SHELTER_DROP';
      lat: number;
      lng: number;
    }) => {
      const trip = data?.trips.find((t) => t.volunteerId === userId);
      setNavLoading(true);
      try {
        const route = await api.calculateRoute({
          originLat: trip?.currentLat ?? 28.6315,
          originLng: trip?.currentLng ?? 77.2167,
          stops: [target],
          travelMode: navMode,
        });
        setNavRoute(route);
        setTab('map');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Route failed', 'warn');
      } finally {
        setNavLoading(false);
      }
    },
    [data, userId, navMode, showToast]
  );

  useEffect(() => {
    if (!navRoute || !data) return;
    const myTrip = data.trips.find((t) => t.volunteerId === userId);
    const sig = myTrip ? myTrip.stops.map((s) => s.shelterId).join(',') : '';
    if (navStopSigRef.current !== null && sig && sig !== navStopSigRef.current) {
      startTripNavigation().catch(() => undefined);
    }
    navStopSigRef.current = sig;
  }, [data, userId, navRoute, startTripNavigation]);

  useEffect(() => {
    if (!autopilotOn) return;
    const runTick = async () => {
      if (document.visibilityState === 'hidden' || autopilotBusyRef.current) return;
      autopilotTickRef.current += 1;
      if (autopilotTickRef.current > 40) {
        setAutopilotOn(false);
        showToast('Autopilot paused after 3 min.', 'warn');
        return;
      }
      autopilotBusyRef.current = true;
      try {
        const res = await api.demoAutopilotTick(autopilotTickRef.current);
        await refresh();
        if (res.actions.length > 0) {
          showToast(res.actions[0], 'ok');
        }
      } catch {
        // Ignore transient network errors during demo
      } finally {
        autopilotBusyRef.current = false;
      }
    };
    runTick().catch(() => undefined);
    const id = setInterval(() => {
      runTick().catch(() => undefined);
    }, 4500);
    return () => clearInterval(id);
  }, [autopilotOn, refresh, showToast]);

  const toggleAutopilot = () => {
    setAutopilotOn((prev) => {
      const next = !prev;
      if (next) {
        autopilotTickRef.current = 0;
        showToast('Live City Autopilot started (auto-stops in 3 min).', 'ok');
      } else {
        showToast('Autopilot stopped.', 'warn');
      }
      return next;
    });
  };

  const currentUser =
    data?.users.find((u) => u.id === userId) ??
    data?.users[0] ?? {
      id: 'vol-aarav',
      name: 'Aarav Sharma',
      role: 'VOLUNTEER' as const,
      phone: '',
      zone: 'Central Delhi',
    };

  const rerouteAlertCount =
    data?.claims.filter((c) => c.status === 'REROUTE_NEEDED').length ?? 0;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-amber-500 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-zinc-950"
      >
        {t('Skip to main content')}
      </a>

      {/* Minimal 1-row Top Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-white/10 bg-zinc-950/90 backdrop-blur-md">
        <div className="mx-auto flex h-full max-w-lg items-center justify-between gap-2 px-4">
          <div className="flex items-center gap-2 min-w-0">
            <img src="/icon.svg" alt="Blanket Run" className="h-7 w-7 rounded-lg shrink-0" />
            <span className="font-semibold tracking-tight text-white text-sm truncate">
              {t('Blanket Run')}
            </span>
            {autopilotOn && (
              <button
                onClick={toggleAutopilot}
                className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 shrink-0"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {t('Stop')}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={() => setShowAuthModal(true)}
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition max-w-[132px] truncate ${
                authUser
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                  : 'border-white/10 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
              }`}
              aria-label={authUser ? `${authUser.name} (${authUser.role})` : t('Sign In')}
            >
              <ShieldCheck className={`h-3.5 w-3.5 shrink-0 ${authUser ? 'text-emerald-400' : 'text-zinc-400'}`} />
              <span className="truncate">
                {authUser ? authUser.name.split(' ')[0] : t('Sign In')}
              </span>
            </button>
            <button
              onClick={cycleLang}
              className="rounded-lg border border-white/10 bg-zinc-900 px-2 py-1.5 text-[11px] font-semibold text-zinc-200 hover:bg-zinc-800 transition"
              aria-label="Switch language"
              title="Switch language (EN / தமிழ் / हिन्दी)"
            >
              {LANG_LABELS[lang]}
            </button>
            <button
              onClick={() => setTab('impact')}
              aria-current={tab === 'impact' ? 'page' : undefined}
              className={`inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 transition ${
                tab === 'impact'
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:bg-zinc-900 hover:text-white'
              }`}
              aria-label={t('Impact')}
              title={t('Impact')}
            >
              <BarChart3 className="h-4 w-4" />
            </button>
            <button
              onClick={() => setTab('activity')}
              aria-current={tab === 'activity' ? 'page' : undefined}
              className={`inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 transition ${
                tab === 'activity'
                  ? 'bg-zinc-800 text-white'
                  : 'text-zinc-400 hover:bg-zinc-900 hover:text-white'
              }`}
              aria-label={t('Activity')}
              title={t('Activity')}
            >
              <Activity className="h-4 w-4" />
            </button>
            <button
              onClick={() => setShowQuickGuide(true)}
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-zinc-400 hover:bg-zinc-900 hover:text-white transition"
              aria-label={t('Quick Guide')}
              title={t('Quick Guide')}
            >
              <HelpCircle className="h-4 w-4" />
            </button>
            <button
              onClick={() => setShowDemoLab(true)}
              className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-amber-400 hover:bg-zinc-900 transition"
              aria-label={t('Demo Lab')}
              title={t('Demo Lab')}
            >
              <FlaskConical className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Quiet Offline / Sync Error / Queued Actions Bar */}
      {(isOffline || syncError || queuedCount > 0) && (
        <div
          role="status"
          aria-live="polite"
          className="border-b border-amber-500/30 bg-amber-950/60 px-4 py-2 text-xs text-amber-200"
        >
          <div className="mx-auto flex max-w-lg items-center justify-between gap-2">
            <span>
              {isOffline
                ? t('Offline — showing last saved data')
                : queuedCount > 0
                  ? `${queuedCount} ${t('queued offline')}`
                  : t('Connection issue')}
            </span>
            <button
              onClick={() => {
                if (queuedCount > 0 && !isOffline) {
                  syncOfflineQueue().then(() => refresh()).catch(() => undefined);
                } else {
                  refresh();
                }
              }}
              className="rounded-lg border border-amber-400/40 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/20"
            >
              {queuedCount > 0 && !isOffline ? t('Sync now') : t('Retry')}
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      {loading || !data ? (
        <main id="main-content" className="mx-auto max-w-lg px-4 pt-6 space-y-3">
          <div className="h-12 animate-pulse rounded-2xl bg-zinc-900" />
          <div className="h-36 animate-pulse rounded-2xl bg-zinc-900" />
          <div className="h-36 animate-pulse rounded-2xl bg-zinc-900" />
        </main>
      ) : tab === 'map' ? (
        <main id="main-content" className="pb-16">
          <MapPage
            collectionPoints={data.collectionPoints}
            shelters={data.shelters}
            activeClaims={data.claims}
            trips={data.trips}
            locationConfig={data.locationConfig}
            navigationRoute={navRoute}
            travelMode={navMode}
            navLoading={navLoading}
            hasUserTrip={data.trips.some((t) => t.volunteerId === userId)}
            activeLocations={data.activeLocations}
            trails={trails}
            onStartNav={(m) => startTripNavigation(m)}
            onCloseNav={() => {
              setNavRoute(null);
              navStopSigRef.current = null;
            }}
            onStepGps={() =>
              api
                .demoStepGps()
                .then((r) => {
                  showToast(`${r.distanceKm.toFixed(1)} km to ${r.targetShelterName}`, 'ok');
                  return refresh();
                })
                .catch((e) => showToast(e.message, 'warn'))
            }
          />
        </main>
      ) : (
        <main id="main-content" className="mx-auto max-w-lg px-4 pt-5 pb-24">
          {tab === 'runs' && (
            <RunsPage
              currentUser={currentUser}
              bundles={data.bundles}
              claims={data.claims}
              trips={data.trips}
              routingInfo={data.routingInfo}
              shelters={data.shelters}
              activeLocations={data.activeLocations}
              vehicleGpsActive={vehicleGpsActive}
              onToggleVehicleGps={toggleVehicleGps}
              onStartTripNav={() => startTripNavigation()}
              onNavigateTarget={startSingleStopNavigation}
              onOpenScanner={(mode, claim) => setScannerState({ open: true, mode, claim })}
              onOpenReroute={(claim) => setRerouteClaim(claim)}
              onShowQr={(title, subtitle, qrValue, shortCode, details) =>
                setQrModal({ title, subtitle, qrValue, shortCode, details })
              }
              onRefresh={refresh}
              onToast={showToast}
            />
          )}

          {tab === 'hubs' && (
            <HubsPage
              currentUser={currentUser}
              collectionPoints={data.collectionPoints}
              bundles={data.bundles}
              claims={data.claims}
              onShowQr={(title, subtitle, qrValue, shortCode, details) =>
                setQrModal({ title, subtitle, qrValue, shortCode, details })
              }
              onRefresh={refresh}
              onToast={showToast}
            />
          )}

          {tab === 'shelters' && (
            <SheltersPage
              currentUser={currentUser}
              shelters={data.shelters}
              claims={data.claims}
              onShowQr={(title, subtitle, qrValue, shortCode, details) =>
                setQrModal({ title, subtitle, qrValue, shortCode, details })
              }
              onRefresh={refresh}
              onToast={showToast}
            />
          )}

          {tab === 'activity' && <ActivityPage events={data.recentEvents} />}

          {tab === 'impact' && data.impact && <ImpactPage impact={data.impact} />}
        </main>
      )}

      {/* Minimal Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 w-[90%] max-w-sm pointer-events-none"
        >
          <div
            className={`rounded-full px-4 py-2 text-xs font-medium shadow-2xl text-center border ${
              toast.tone === 'err'
                ? 'border-rose-500/40 bg-zinc-900 text-rose-200'
                : toast.tone === 'warn'
                  ? 'border-amber-500/40 bg-zinc-900 text-amber-200'
                  : 'border-emerald-500/40 bg-zinc-900 text-emerald-200'
            }`}
          >
            {toast.msg}
          </div>
        </div>
      )}

      {/* Bottom Navigation Bar (kept intact) */}
      <nav
        aria-label="Primary navigation"
        className="fixed bottom-0 inset-x-0 z-40 border-t border-white/10 bg-zinc-950/95 backdrop-blur-md"
      >
        <div className="mx-auto max-w-lg grid grid-cols-5 items-center h-16 px-1">
          <button
            onClick={() => setTab('runs')}
            aria-current={tab === 'runs' ? 'page' : undefined}
            className={`relative flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              tab === 'runs' ? 'text-amber-400' : 'text-zinc-500 hover:text-zinc-200'
            }`}
          >
            <Truck className="h-5 w-5" />
            <span>{t('Runs')}</span>
            {rerouteAlertCount > 0 && (
              <span
                aria-label={`${rerouteAlertCount} reroute alerts`}
                className="absolute top-1 right-4 h-2 w-2 rounded-full bg-rose-500"
              />
            )}
          </button>

          <button
            onClick={() => setTab('map')}
            aria-current={tab === 'map' ? 'page' : undefined}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              tab === 'map' ? 'text-amber-400' : 'text-zinc-500 hover:text-zinc-200'
            }`}
          >
            <MapIcon className="h-5 w-5" />
            <span>{t('Map')}</span>
          </button>

          <button
            onClick={() => setScannerState({ open: true, mode: 'lookup', claim: null })}
            className="flex min-h-[44px] flex-col items-center justify-center -mt-4"
            aria-label={t('Scan')}
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500 text-zinc-950 shadow-lg ring-4 ring-zinc-950">
              <QrCode className="h-6 w-6" />
            </span>
            <span className="text-[10px] font-semibold text-amber-400 mt-0.5">{t('Scan')}</span>
          </button>

          <button
            onClick={() => setTab('hubs')}
            aria-current={tab === 'hubs' ? 'page' : undefined}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              tab === 'hubs' ? 'text-amber-400' : 'text-zinc-500 hover:text-zinc-200'
            }`}
          >
            <Package className="h-5 w-5" />
            <span>{t('Hubs')}</span>
          </button>

          <button
            onClick={() => setTab('shelters')}
            aria-current={tab === 'shelters' ? 'page' : undefined}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
              tab === 'shelters' ? 'text-amber-400' : 'text-zinc-500 hover:text-zinc-200'
            }`}
          >
            <Home className="h-5 w-5" />
            <span>{t('Shelters')}</span>
          </button>
        </div>
      </nav>

      {/* Modals */}
      {scannerState.open && data && (
        <QrScannerModal
          currentUser={currentUser}
          bundles={data.bundles}
          shelters={data.shelters}
          initialMode={scannerState.mode}
          initialClaim={scannerState.claim}
          onClose={() => {
            setScannerState({ open: false, mode: 'lookup', claim: null });
            listOfflineActions().then((items) => setQueuedCount(items.length)).catch(() => undefined);
          }}
          onDelivered={(receipt) => setDeliveryReceipt(receipt)}
          onRefresh={refresh}
          onToast={showToast}
        />
      )}

      {rerouteClaim && (
        <RerouteModal
          claim={rerouteClaim}
          currentUser={currentUser}
          onClose={() => setRerouteClaim(null)}
          onRefresh={refresh}
          onOpenSplitDeliver={(claim) => setScannerState({ open: true, mode: 'deliver', claim })}
          onToast={showToast}
        />
      )}

      {qrModal && (
        <QrModal
          title={qrModal.title}
          subtitle={qrModal.subtitle}
          qrValue={qrModal.qrValue}
          shortCode={qrModal.shortCode}
          details={qrModal.details}
          onClose={() => setQrModal(null)}
        />
      )}

      {deliveryReceipt && (
        <DeliveryReceiptModal
          receipt={deliveryReceipt}
          onClose={() => setDeliveryReceipt(null)}
          onViewImpact={() => {
            setDeliveryReceipt(null);
            setTab('impact');
          }}
        />
      )}

      {showQuickGuide && (
        <QuickGuideModal
          onClose={() => {
            try {
              window.localStorage.setItem('br_guide_seen', '1');
            } catch {
              // Ignore storage quota errors
            }
            setShowQuickGuide(false);
          }}
          onOpenDemoLab={() => setShowDemoLab(true)}
        />
      )}

      {showAuthModal && (
        <AuthModal
          currentUser={authUser}
          onAuthenticated={(session) => {
            setAuthUser(session.user);
            setUserId(session.user.id);
            if (session.user.role === 'HUB') setTab('hubs');
            else if (session.user.role === 'SHELTER') setTab('shelters');
            else setTab('runs');
            refresh().catch(() => undefined);
          }}
          onSignedOut={() => {
            setAuthUser(null);
            refresh().catch(() => undefined);
          }}
          onClose={() => setShowAuthModal(false)}
          onToast={showToast}
        />
      )}

      {showDemoLab && (
        <DemoLabDrawer
          systemInfo={data?.systemInfo}
          routingInfo={data?.routingInfo}
          autopilotOn={autopilotOn}
          onToggleAutopilot={toggleAutopilot}
          onClose={() => setShowDemoLab(false)}
          onRefresh={refresh}
          onToast={showToast}
          onNavigateTab={(t) => setTab(t)}
        />
      )}
    </div>
  );
}
