import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LatLng } from '../utils/geo';

export type Maneuver =
  | 'depart'
  | 'straight'
  | 'left'
  | 'right'
  | 'slight-left'
  | 'slight-right'
  | 'sharp-left'
  | 'sharp-right'
  | 'uturn'
  | 'roundabout'
  | 'arrive';

export type RouteProvider = 'goong' | 'vietmap';

export const PROVIDER_LABEL: Record<RouteProvider, string> = {
  goong: 'Goong',
  vietmap: 'VietMap',
};

export type TrackingProfile = 'near' | 'far';

export interface NavStep {
  instruction: string;
  streetName: string;
  maneuver: Maneuver;
  distance: number;
  duration: number;
  start: LatLng;
  end: LatLng;
  polyline: LatLng[];
}

export interface LiveStatus {
  distanceToTurn: number | null;
  distanceToDestination: number | null;
  accuracy: number | null;
  nextManeuver: Maneuver | null;
  nextInstruction: string;
  offRoute: boolean;
  note: string;
  updatedAt: number;
}

export interface LastFix {
  lat: number;
  lng: number;
  accuracy: number;
  speed: number;
  heading: number;
  timestamp: number;
}

export interface NavigationSession {
  routeId: string;
  provider: RouteProvider;
  startedAt: number;
  destination: LatLng & { label: string };
  steps: NavStep[];
  currentStepIndex: number;
  lastNotifiedPrepIndex: number;
  lastNotifiedTurnIndex: number;
  offRouteCount: number;
  reRouteCount: number;
  isRerouting: boolean;
  rerouteStartedAt: number;
  lastRerouteAt: number;
  lastRerouteAnchor: LatLng;
  maxRerouteNotified: boolean;
  profile: TrackingProfile;
  lastProfileSwitchAt: number;
  lastFix: LastFix | null;
  status: LiveStatus;
}

export const MAX_REROUTES_PER_TRIP = 5;

const META_KEY = 'headless-nav:session:v1';
const ROUTE_KEY = 'headless-nav:route:v1';
const PROVIDER_KEY = 'headless-nav:provider:v1';

type SessionMeta = Omit<NavigationSession, 'steps'>;

let routeCache: { routeId: string; steps: NavStep[] } | null = null;

export const MANEUVER_INFO: Record<Maneuver, { icon: string; text: string }> = {
  depart: { icon: '🚦', text: 'xuất phát' },
  straight: { icon: '⬆️', text: 'đi thẳng' },
  left: { icon: '⬅️', text: 'rẽ trái' },
  right: { icon: '➡️', text: 'rẽ phải' },
  'slight-left': { icon: '↖️', text: 'chếch trái' },
  'slight-right': { icon: '↗️', text: 'chếch phải' },
  'sharp-left': { icon: '↙️', text: 'rẽ gấp trái' },
  'sharp-right': { icon: '↘️', text: 'rẽ gấp phải' },
  uturn: { icon: '↩️', text: 'quay đầu' },
  roundabout: { icon: '🔄', text: 'vào vòng xuyến' },
  arrive: { icon: '🏁', text: 'đến nơi' },
};

export function newRouteId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyStatus(): LiveStatus {
  return {
    distanceToTurn: null,
    distanceToDestination: null,
    accuracy: null,
    nextManeuver: null,
    nextInstruction: 'Đang chờ tín hiệu GPS...',
    offRoute: false,
    note: '',
    updatedAt: Date.now(),
  };
}

export function createSession(params: {
  origin: LatLng;
  destination: LatLng & { label: string };
  steps: NavStep[];
  provider: RouteProvider;
}): NavigationSession {
  const now = Date.now();
  return {
    routeId: newRouteId(),
    provider: params.provider,
    startedAt: now,
    destination: params.destination,
    steps: params.steps,
    currentStepIndex: 0,
    lastNotifiedPrepIndex: -1,
    lastNotifiedTurnIndex: -1,
    offRouteCount: 0,
    reRouteCount: 0,
    isRerouting: false,
    rerouteStartedAt: 0,
    lastRerouteAt: now,
    lastRerouteAnchor: params.origin,
    maxRerouteNotified: false,
    profile: 'near',
    lastProfileSwitchAt: now,
    lastFix: null,
    status: emptyStatus(),
  };
}

function splitMeta(session: NavigationSession): SessionMeta {
  const { steps: _steps, ...meta } = session;
  return meta;
}

export async function saveSession(session: NavigationSession): Promise<void> {
  routeCache = { routeId: session.routeId, steps: session.steps };
  await AsyncStorage.multiSet([
    [ROUTE_KEY, JSON.stringify({ routeId: session.routeId, steps: session.steps })],
    [META_KEY, JSON.stringify(splitMeta(session))],
  ]);
}

export async function updateSessionMeta(session: NavigationSession): Promise<void> {
  await AsyncStorage.setItem(META_KEY, JSON.stringify(splitMeta(session)));
}

export async function loadSession(): Promise<NavigationSession | null> {
  try {
    const metaRaw = await AsyncStorage.getItem(META_KEY);
    if (!metaRaw) return null;
    const meta = JSON.parse(metaRaw) as SessionMeta;
    if (routeCache && routeCache.routeId === meta.routeId) {
      return { ...meta, provider: meta.provider ?? 'goong', steps: routeCache.steps };
    }
    const routeRaw = await AsyncStorage.getItem(ROUTE_KEY);
    if (!routeRaw) return null;
    const route = JSON.parse(routeRaw) as { routeId: string; steps: NavStep[] };
    if (route.routeId !== meta.routeId || !Array.isArray(route.steps) || route.steps.length === 0) {
      return null;
    }
    routeCache = route;
    return { ...meta, provider: meta.provider ?? 'goong', steps: route.steps };
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  routeCache = null;
  await AsyncStorage.multiRemove([META_KEY, ROUTE_KEY]);
}

export async function loadProvider(): Promise<RouteProvider> {
  try {
    const v = await AsyncStorage.getItem(PROVIDER_KEY);
    return v === 'vietmap' ? 'vietmap' : 'goong';
  } catch {
    return 'goong';
  }
}

export async function saveProvider(provider: RouteProvider): Promise<void> {
  try {
    await AsyncStorage.setItem(PROVIDER_KEY, provider);
  } catch {}
}
