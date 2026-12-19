import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import {
  GpsFix,
  LatLng,
  angleDiff,
  checkGpsFix,
  haversine,
  projectOnPolyline,
} from '../utils/geo';
import { getRoute } from './routing';
import {
  MANEUVER_INFO,
  MAX_REROUTES_PER_TRIP,
  NavStep,
  NavigationSession,
  TrackingProfile,
  clearSession,
  loadSession,
  newRouteId,
  saveSession,
  updateSessionMeta,
} from './navigationState';

export const NAV_TASK_NAME = 'headless-nav-location-task';

const PREP_DISTANCE = 150;
const TURN_DISTANCE = 40;
const ARRIVE_DISTANCE = 50;
const REROUTE_MIN_DEST_DISTANCE = 120;
const OFF_ROUTE_DISTANCE = 75;
const OFF_ROUTE_CONFIRM_COUNT = 3;
const REROUTE_MIN_MOVE = 40;
const REROUTE_COOLDOWN_MS = 45_000;
const REROUTE_LOCK_TIMEOUT_MS = 30_000;
const NEAR_TURN_DISTANCE = 250;
const FAR_TURN_DISTANCE = 300;
const PROFILE_SWITCH_MIN_INTERVAL_MS = 20_000;
const MAX_TRIP_AGE_MS = 12 * 60 * 60 * 1000;
const ON_ROUTE_DISTANCE = 50;

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

let abortEpoch = 0;
let chain: Promise<unknown> = Promise.resolve();

function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn);
  chain = run.catch(() => undefined);
  return run;
}

function trackingOptions(profile: TrackingProfile): Location.LocationTaskOptions {
  const near = profile === 'near';
  return {
    accuracy: near ? Location.Accuracy.BestForNavigation : Location.Accuracy.High,
    distanceInterval: near ? 5 : 25,
    activityType: Location.ActivityType.AutomotiveNavigation,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
  };
}

export async function isTracking(): Promise<boolean> {
  try {
    return await Location.hasStartedLocationUpdatesAsync(NAV_TASK_NAME);
  } catch {
    return false;
  }
}

async function startTracking(profile: TrackingProfile): Promise<void> {
  if (await isTracking()) {
    await Location.stopLocationUpdatesAsync(NAV_TASK_NAME).catch(() => undefined);
  }
  await Location.startLocationUpdatesAsync(NAV_TASK_NAME, trackingOptions(profile));
}

async function stopTracking(): Promise<void> {
  try {
    if (await isTracking()) await Location.stopLocationUpdatesAsync(NAV_TASK_NAME);
  } catch {}
}

async function notify(title: string, body: string): Promise<void> {
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: true },
      trigger: null,
    });
  } catch {}
}

async function cancelPendingNotifications(): Promise<void> {
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch {}
}

async function persist(
  session: NavigationSession,
  epoch: number,
  withSteps = false
): Promise<boolean> {
  if (epoch !== abortEpoch) return false;
  if (withSteps) await saveSession(session);
  else await updateSessionMeta(session);
  return true;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function notifiable(step: NavStep | undefined): step is NavStep {
  return !!step && step.maneuver !== 'straight' && step.maneuver !== 'depart' && step.maneuver !== 'arrive';
}

async function notifyPrep(step: NavStep, distance: number): Promise<void> {
  const info = MANEUVER_INFO[step.maneuver];
  const rounded = Math.max(TURN_DISTANCE, Math.round(distance / 10) * 10);
  await notify(`${info.icon} Chuẩn bị ${info.text} - ${rounded}m`, truncate(step.instruction, 120));
}

async function notifyTurn(step: NavStep): Promise<void> {
  const info = MANEUVER_INFO[step.maneuver];
  const body = step.streetName ? `Vào ${step.streetName}` : truncate(step.instruction, 60);
  await notify(`${info.icon} ${info.text.toUpperCase()} NGAY`, body);
}

function toFix(loc: Location.LocationObject): GpsFix {
  return {
    lat: loc.coords.latitude,
    lng: loc.coords.longitude,
    accuracy: loc.coords.accuracy ?? -1,
    speed: loc.coords.speed ?? -1,
    heading: loc.coords.heading ?? -1,
    timestamp: loc.timestamp,
  };
}

function advanceStep(session: NavigationSession, p: LatLng, heading: number | null): number {
  let idx = session.currentStepIndex;
  const last = session.steps.length - 1;
  for (let guard = 0; guard < 6 && idx < last; guard++) {
    const cur = projectOnPolyline(p, session.steps[idx].polyline);
    const dEnd = haversine(p, session.steps[idx].end);
    if (!(cur.remaining <= 30 || dEnd <= 25)) break;
    let advanced = false;
    for (let j = idx + 1; j <= Math.min(last, idx + 3); j++) {
      const pj = projectOnPolyline(p, session.steps[j].polyline);
      const minAlong = Math.min(12, Math.max(3, pj.total * 0.5));
      const headingOk = heading === null || angleDiff(heading, pj.segmentBearing) <= 80;
      const closerThanCurrent = j > idx + 1 || pj.distance <= cur.distance + 8;
      if (pj.distance <= 35 && pj.along >= minAlong && headingOk && closerThanCurrent) {
        idx = j;
        advanced = true;
        break;
      }
    }
    if (!advanced) break;
  }
  return idx;
}

async function finishTrip(session: NavigationSession, epoch: number): Promise<void> {
  if (epoch !== abortEpoch) return;
  abortEpoch += 1;
  await notify('🏁 Đã đến nơi', truncate(session.destination.label, 100));
  await stopTracking();
  await clearSession();
  await cancelPendingNotifications();
}

function applyNewRoute(session: NavigationSession, steps: NavStep[]): void {
  session.steps = steps;
  session.routeId = newRouteId();
  session.currentStepIndex = 0;
  session.lastNotifiedPrepIndex = -1;
  session.lastNotifiedTurnIndex = -1;
  session.offRouteCount = 0;
}

async function autoReroute(session: NavigationSession, p: LatLng, epoch: number): Promise<void> {
  const now = Date.now();
  session.isRerouting = true;
  session.rerouteStartedAt = now;
  session.lastRerouteAt = now;
  session.lastRerouteAnchor = p;
  session.reRouteCount += 1;
  if (!(await persist(session, epoch))) return;
  await notify('⚠️ Lệch tuyến', 'Đang tính lại đường...');
  try {
    const route = await getRoute(session.provider, p, session.destination);
    if (epoch !== abortEpoch) return;
    applyNewRoute(session, route.steps);
    session.isRerouting = false;
    session.status.note = 'Đã tính lại đường';
    await persist(session, epoch, true);
  } catch (e) {
    if (epoch !== abortEpoch) return;
    session.isRerouting = false;
    session.status.note = `Tính lại đường lỗi: ${e instanceof Error ? e.message : 'không rõ'}`;
    await persist(session, epoch);
  }
}

interface FixOutcome {
  finished: boolean;
  distanceToNext: number | null;
  offRoute: boolean;
}

async function handleFix(
  session: NavigationSession,
  fix: GpsFix,
  epoch: number
): Promise<FixOutcome> {
  const p: LatLng = { lat: fix.lat, lng: fix.lng };
  const distDest = haversine(p, session.destination);

  if (distDest <= ARRIVE_DISTANCE) {
    await finishTrip(session, epoch);
    return { finished: true, distanceToNext: null, offRoute: false };
  }

  const heading = fix.speed >= 2 && fix.heading >= 0 ? fix.heading : null;
  session.currentStepIndex = advanceStep(session, p, heading);

  const idx = session.currentStepIndex;
  const step = session.steps[idx];
  const next: NavStep | undefined = session.steps[idx + 1];
  const isLast = idx >= session.steps.length - 1;
  const proj = projectOnPolyline(p, step.polyline);
  const onRoute = proj.distance <= ON_ROUTE_DISTANCE;
  const distToTurn = isLast ? distDest : onRoute ? proj.remaining : haversine(p, step.end);
  const dStart = haversine(p, step.start);
  const movingAway = heading !== null && angleDiff(heading, proj.segmentBearing) > 100;
  const approaching = onRoute && !movingAway;
  const justEntered = dStart < 10 && proj.along < 10;

  if (approaching && !isLast && notifiable(next)) {
    if (distToTurn <= TURN_DISTANCE && session.lastNotifiedTurnIndex < idx) {
      await notifyTurn(next);
      session.lastNotifiedTurnIndex = idx;
      session.lastNotifiedPrepIndex = Math.max(session.lastNotifiedPrepIndex, idx);
      await persist(session, epoch);
    } else if (
      distToTurn > TURN_DISTANCE &&
      distToTurn <= PREP_DISTANCE &&
      session.lastNotifiedPrepIndex < idx &&
      !justEntered
    ) {
      await notifyPrep(next, distToTurn);
      session.lastNotifiedPrepIndex = idx;
      await persist(session, epoch);
    }
  }

  const windowSteps = session.steps.slice(Math.max(0, idx - 1), Math.min(session.steps.length, idx + 4));
  let crossDist = Infinity;
  for (const s of windowSteps) {
    crossDist = Math.min(crossDist, projectOnPolyline(p, s.polyline).distance);
  }
  session.offRouteCount = crossDist > OFF_ROUTE_DISTANCE ? session.offRouteCount + 1 : 0;
  const offRouteConfirmed = session.offRouteCount >= OFF_ROUTE_CONFIRM_COUNT;

  if (offRouteConfirmed && distDest > REROUTE_MIN_DEST_DISTANCE && fix.accuracy <= 35) {
    if (session.reRouteCount >= MAX_REROUTES_PER_TRIP) {
      if (!session.maxRerouteNotified) {
        session.maxRerouteNotified = true;
        await notify('📍 Lệch tuyến nhiều lần', 'Mở app và bấm "Tính lại đường" để dẫn đường tiếp.');
        await persist(session, epoch);
      }
    } else {
      const now = Date.now();
      const lockActive =
        session.isRerouting && now - session.rerouteStartedAt < REROUTE_LOCK_TIMEOUT_MS;
      const moved = haversine(p, session.lastRerouteAnchor) >= REROUTE_MIN_MOVE;
      const cooled = now - session.lastRerouteAt >= REROUTE_COOLDOWN_MS;
      if (!lockActive && moved && cooled) {
        await autoReroute(session, p, epoch);
      }
    }
  }

  const stepNow = session.steps[session.currentStepIndex];
  const nextNow: NavStep | undefined = session.steps[session.currentStepIndex + 1];
  const lastNow = session.currentStepIndex >= session.steps.length - 1;
  const projNow = projectOnPolyline(p, stepNow.polyline);
  const distToTurnNow = lastNow
    ? distDest
    : projNow.distance <= ON_ROUTE_DISTANCE
      ? projNow.remaining
      : haversine(p, stepNow.end);

  session.status = {
    distanceToTurn: lastNow ? null : distToTurnNow,
    distanceToDestination: distDest,
    accuracy: fix.accuracy,
    nextManeuver: nextNow ? nextNow.maneuver : null,
    nextInstruction: nextNow ? nextNow.instruction : 'Đi tới điểm đích',
    offRoute: session.offRouteCount > 0,
    note: session.status.note && session.offRouteCount === 0 ? '' : session.status.note,
    updatedAt: Date.now(),
  };

  return {
    finished: false,
    distanceToNext: distToTurnNow,
    offRoute: session.offRouteCount > 0,
  };
}

async function maybeSwitchProfile(
  session: NavigationSession,
  epoch: number,
  distanceToNext: number | null,
  offRoute: boolean
): Promise<void> {
  let desired = session.profile;
  if (offRoute || (distanceToNext !== null && distanceToNext <= NEAR_TURN_DISTANCE)) {
    desired = 'near';
  } else if (distanceToNext !== null && distanceToNext > FAR_TURN_DISTANCE) {
    desired = 'far';
  }
  if (desired === session.profile) return;
  const now = Date.now();
  if (now - session.lastProfileSwitchAt < PROFILE_SWITCH_MIN_INTERVAL_MS) return;
  if (epoch !== abortEpoch) return;
  try {
    await startTracking(desired);
  } catch {
    try {
      await startTracking(session.profile);
    } catch {}
    return;
  }
  session.profile = desired;
  session.lastProfileSwitchAt = now;
  await persist(session, epoch);
}

async function processLocations(locations: Location.LocationObject[]): Promise<void> {
  const epoch = abortEpoch;
  const session = await loadSession();
  if (!session) {
    await stopTracking();
    return;
  }
  const ordered = [...locations].sort((a, b) => a.timestamp - b.timestamp);
  let last: FixOutcome | null = null;
  let touched = false;

  for (const loc of ordered) {
    if (epoch !== abortEpoch) return;
    const fix = toFix(loc);
    const verdict = checkGpsFix(fix, session.lastFix);
    if (!verdict.ok) {
      session.status = {
        ...session.status,
        accuracy: Number.isFinite(fix.accuracy) && fix.accuracy >= 0 ? fix.accuracy : session.status.accuracy,
        note: `Bỏ qua GPS xấu: ${verdict.reason}`,
        updatedAt: Date.now(),
      };
      touched = true;
      continue;
    }
    session.lastFix = fix;
    const outcome = await handleFix(session, fix, epoch);
    touched = true;
    if (outcome.finished) return;
    last = outcome;
  }

  if (epoch !== abortEpoch) return;
  if (touched) await persist(session, epoch);
  if (last) await maybeSwitchProfile(session, epoch, last.distanceToNext, last.offRoute);
}

TaskManager.defineTask(NAV_TASK_NAME, async ({ data, error }) => {
  if (error) return;
  const locations = (data as { locations?: Location.LocationObject[] } | undefined)?.locations;
  if (!locations || locations.length === 0) return;
  try {
    await runExclusive(() => processLocations(locations));
  } catch {}
});

export async function startNavigation(session: NavigationSession): Promise<void> {
  abortEpoch += 1;
  await saveSession(session);
  try {
    await startTracking(session.profile);
  } catch (e) {
    await clearSession();
    throw e;
  }
  const first = session.steps.find((s) => notifiable(s)) ?? session.steps[0];
  await notify('▶️ Bắt đầu dẫn đường', truncate(`Tới ${session.destination.label}. ${first.instruction}`, 120));
}

export async function stopNavigation(): Promise<void> {
  abortEpoch += 1;
  await stopTracking();
  await clearSession();
  await cancelPendingNotifications();
  try {
    await Notifications.dismissAllNotificationsAsync();
  } catch {}
}

export async function restoreNavigation(): Promise<{
  session: NavigationSession | null;
  restored: boolean;
  error?: string;
}> {
  const session = await loadSession();
  if (!session) {
    await stopTracking();
    return { session: null, restored: false };
  }
  if (Date.now() - session.startedAt > MAX_TRIP_AGE_MS) {
    await stopNavigation();
    return { session: null, restored: false };
  }
  if (await isTracking()) return { session, restored: false };
  try {
    await startTracking(session.profile);
    return { session, restored: true };
  } catch (e) {
    return {
      session,
      restored: false,
      error: e instanceof Error ? e.message : 'Không khôi phục được GPS nền',
    };
  }
}

export async function manualReroute(): Promise<void> {
  const epoch = abortEpoch;
  await runExclusive(async () => {
    const session = await loadSession();
    if (!session) throw new Error('Không có chuyến đi đang chạy.');
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    const p: LatLng = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    const route = await getRoute(session.provider, p, session.destination);
    if (epoch !== abortEpoch) return;
    applyNewRoute(session, route.steps);
    session.isRerouting = false;
    session.lastRerouteAt = Date.now();
    session.lastRerouteAnchor = p;
    session.maxRerouteNotified = false;
    session.status = { ...session.status, offRoute: false, note: 'Đã tính lại đường (thủ công)', updatedAt: Date.now() };
    await persist(session, epoch, true);
  });
}
