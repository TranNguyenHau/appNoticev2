import { LatLng, fetchWithTimeout, haversine, isValidCoord } from '../utils/geo';
import { decodePolyline, detectManeuver, getJson, polylineLength } from './goongMaps';
import type { RouteResult } from './goongMaps';
import type { Maneuver, NavStep } from './navigationState';

const BASE_URL = 'https://maps.vietmap.vn/api';

const SIGN_MAP: Record<number, Maneuver> = {
  [-98]: 'uturn',
  [-8]: 'uturn',
  [-7]: 'slight-left',
  [-3]: 'sharp-left',
  [-2]: 'left',
  [-1]: 'slight-left',
  0: 'straight',
  1: 'slight-right',
  2: 'right',
  3: 'sharp-right',
  6: 'roundabout',
  7: 'slight-right',
  8: 'uturn',
};

function apiKey(): string {
  const key = process.env.EXPO_PUBLIC_VIETMAP_API_KEY;
  if (!key) {
    throw new Error('Thiếu EXPO_PUBLIC_VIETMAP_API_KEY. Đặt key trong file .env hoặc biến môi trường EAS.');
  }
  return key;
}

function readPoints(path: any): LatLng[] {
  const raw = path?.points;
  if (typeof raw === 'string') return decodePolyline(raw);
  const coords: any[] = raw?.coordinates ?? [];
  return coords
    .map((c) => ({ lat: Number(c?.[1]), lng: Number(c?.[0]) }))
    .filter((p) => isValidCoord(p.lat, p.lng));
}

export async function getVietmapDirections(origin: LatLng, destination: LatLng): Promise<RouteResult> {
  const url =
    `${BASE_URL}/route/v4?apikey=${apiKey()}` +
    `&point=${origin.lat},${origin.lng}&point=${destination.lat},${destination.lng}` +
    `&points_encoded=true&vehicle=motorcycle`;
  const data = await getJson(url, 'VietMap Route');
  if (data?.code && data.code !== 'OK') {
    throw new Error(`VietMap không tìm được đường (${data.code}${data.messages ? `: ${data.messages}` : ''}).`);
  }
  const path = data?.paths?.[0];
  const points = readPoints(path);
  const instructions: any[] = (path?.instructions ?? []).filter(
    (i: any) => Number(i?.sign) !== 4 && Number(i?.sign) !== 5
  );
  if (points.length < 2 || instructions.length === 0) {
    throw new Error('VietMap không trả về lộ trình hợp lệ.');
  }

  const lastIdx = points.length - 1;
  const steps: NavStep[] = instructions.map((ins, idx) => {
    const interval: number[] = Array.isArray(ins.interval) ? ins.interval : [0, 0];
    const s = Math.max(0, Math.min(Number(interval[0]) || 0, lastIdx));
    let e = Math.max(s, Math.min(Number(interval[1]) || s, lastIdx));
    if (idx === instructions.length - 1) e = lastIdx;
    let poly = points.slice(s, e + 1);
    if (poly.length < 2) poly = [points[s], points[Math.min(s + 1, lastIdx)]];

    const text = String(ins.text ?? '').trim() || (idx === 0 ? 'Bắt đầu di chuyển' : 'Tiếp tục đi thẳng');
    let maneuver: Maneuver = SIGN_MAP[Number(ins.sign)] ?? 'straight';
    if (maneuver === 'straight') maneuver = detectManeuver(undefined, text, idx);
    if (idx === 0 && maneuver === 'straight') maneuver = 'depart';

    const distance = Number(ins.distance);
    return {
      instruction: text,
      streetName: String(ins.street_name ?? '').trim(),
      maneuver,
      distance: Number.isFinite(distance) && distance > 0 ? distance : polylineLength(poly),
      duration: (Number(ins.time) || 0) / 1000,
      start: poly[0],
      end: poly[poly.length - 1],
      polyline: poly,
    };
  });

  const distance = Number(path?.distance);
  const time = Number(path?.time);
  return {
    steps,
    distance: Number.isFinite(distance) && distance > 0 ? distance : steps.reduce((a, s) => a + s.distance, 0),
    duration: Number.isFinite(time) && time > 0 ? time / 1000 : steps.reduce((a, s) => a + s.duration, 0),
  };
}
