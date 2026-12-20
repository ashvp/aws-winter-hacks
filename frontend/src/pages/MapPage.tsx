import { Navigation, LocateFixed } from 'lucide-react';
import type {
  Claim,
  CollectionPoint,
  GpsPing,
  LocationMapConfig,
  NavigationRoute,
  NavigationTravelMode,
  ShelterWithRequests,
  VolunteerTrip,
} from '@blanket-run/shared';
import { MapView } from '../components/MapView';
import { NavigationPanel } from '../components/NavigationPanel';
import { useLang } from '../translations';

interface MapPageProps {
  collectionPoints: CollectionPoint[];
  shelters: ShelterWithRequests[];
  activeClaims: Claim[];
  trips: VolunteerTrip[];
  locationConfig: LocationMapConfig;
  navigationRoute: NavigationRoute | null;
  travelMode: NavigationTravelMode;
  navLoading: boolean;
  hasUserTrip: boolean;
  activeLocations: GpsPing[];
  trails: Record<string, GpsPing[]>;
  onStartNav: (mode?: NavigationTravelMode) => void;
  onCloseNav: () => void;
  onStepGps: () => void;
}

export function MapPage({
  collectionPoints,
  shelters,
  activeClaims,
  trips,
  locationConfig,
  navigationRoute,
  travelMode,
  navLoading,
  hasUserTrip,
  activeLocations,
  trails,
  onStartNav,
  onCloseNav,
  onStepGps,
}: MapPageProps) {
  const { t } = useLang();
  return (
    <div className="relative h-[calc(100dvh-7.5rem)] w-full overflow-hidden">
      <MapView
        collectionPoints={collectionPoints}
        shelters={shelters}
        activeClaims={activeClaims}
        trips={trips}
        locationConfig={locationConfig}
        navigationRoute={navigationRoute}
        activeLocations={activeLocations}
        trails={trails}
        fullHeight
      />

      {/* Floating Turn-by-Turn HUD (only when navigating) */}
      {navigationRoute && (
        <div className="absolute top-3 left-3 right-3 z-20 mx-auto max-w-md">
          <NavigationPanel
            route={navigationRoute}
            travelMode={travelMode}
            loading={navLoading}
            onChangeMode={(m) => onStartNav(m)}
            onClose={onCloseNav}
          />
        </div>
      )}

      {/* Minimal Floating Action Pills */}
      {!navigationRoute && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2">
          {hasUserTrip && (
            <button
              disabled={navLoading}
              onClick={() => onStartNav()}
              className="flex items-center gap-2 rounded-full bg-amber-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 shadow-xl hover:bg-amber-400 disabled:opacity-50"
            >
              <Navigation className="h-4 w-4" />
              {navLoading ? t('Routing...') : t('Navigate')}
            </button>
          )}
          <button
            onClick={onStepGps}
            className="flex items-center gap-1.5 rounded-full border border-white/15 bg-zinc-900/90 px-4 py-2.5 text-xs font-medium text-zinc-100 shadow-xl backdrop-blur hover:bg-zinc-800"
          >
            <LocateFixed className="h-3.5 w-3.5 text-sky-400" />
            {t('Move GPS')}
          </button>
        </div>
      )}
    </div>
  );
}
