import {
  LatLng,
  extractStreetName,
  fetchWithTimeout,
  haversine,
  isValidCoord,
  parseGoogleMapsDestination,
  stripHtml,
} from '../utils/geo';
import type { Maneuver, NavStep } from './navigationState';

const BASE_URL = 'https://rsapi.goong.io';

export interface GeocodeResult {
  lat: number;
  lng: number;
  label: string;
}

export interface ResolvedDestination extends GeocodeResult {
  via: 'coords' | 'geocode';
  notice: string;
}

export interface RouteResult {
  steps: NavStep[];
  distance: number;
  duration: number;
}

function apiKey(): string {
  const key = process.env.EXPO_PUBLIC_GOONG_API_KEY;
  if (!key) {
    throw new Error('Thiếu EXPO_PUBLIC_GOONG_API_KEY. Đặt key trong file .env hoặc biến môi trường EAS.');
  }
  return key;
}

export async function getJson(url: string, label: string): Promise<any> {
  const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 12000);
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 160);
    } catch {}
    throw new Error(`${label} lỗi HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return res.json();
}

export async function geocodeAddress(address: string): Promise<GeocodeResult> {
  const url = `${BASE_URL}/Geocode?address=${encodeURIComponent(address)}&api_key=${apiKey()}`;
  const data = await getJson(url, 'Goong Geocode');
  const first = data?.results?.[0];
  const loc = first?.geometry?.location;
  const lat = Number(loc?.lat);
  const lng = Number(loc?.lng);
  if (!isValidCoord(lat, lng)) {
    throw new Error(`Không tìm thấy tọa độ cho địa chỉ "${address}".`);
  }
  return { lat, lng, label: String(first?.formatted_address ?? address) };
}

export async function resolveDestination(input: string): Promise<ResolvedDestination> {
  const parsed = await parseGoogleMapsDestination(input);
  if (parsed.kind === 'coords') {
    return {
      lat: parsed.lat,
      lng: parsed.lng,
      label: `${parsed.lat.toFixed(5)}, ${parsed.lng.toFixed(5)}`,
      via: 'coords',
      notice: '',
    };
  }
  const geo = await geocodeAddress(parsed.query);
  return {
    ...geo,
    via: 'geocode',
    notice: `${parsed.reason}. Goong Geocode: ${geo.label}`,
  };
}

export function decodePolyline(encoded: string): LatLng[] {
  const out: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    out.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return out;
}

const MANEUVER_MAP: Record<string, Maneuver> = {
  'turn-left': 'left',
  'turn-right': 'right',
  'turn-slight-left': 'slight-left',
  'turn-slight-right': 'slight-right',
  'turn-sharp-left': 'sharp-left',
  'turn-sharp-right': 'sharp-right',
  'uturn-left': 'uturn',
  'uturn-right': 'uturn',
  'ramp-left': 'slight-left',
  'ramp-right': 'slight-right',
  'fork-left': 'slight-left',
  'fork-right': 'slight-right',
  'keep-left': 'slight-left',
  'keep-right': 'slight-right',
  'roundabout-left': 'roundabout',
  'roundabout-right': 'roundabout',
  straight: 'straight',
  merge: 'straight',
  depart: 'depart',
  arrive: 'arrive',
};

export function detectManeuver(raw: unknown, text: string, index: number): Maneuver {
  const key = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (MANEUVER_MAP[key]) return MANEUVER_MAP[key];
  const t = text.toLowerCase();
  if (/quay đầu|u-turn|uturn/.test(t)) return 'uturn';
  if (/vòng xuyến|bùng binh|vòng xoay|roundabout|rotary/.test(t)) return 'roundabout';
  if (/gấp trái|sharp left/.test(t)) return 'sharp-left';
  if (/gấp phải|sharp right/.test(t)) return 'sharp-right';
  if (/chếch trái|hơi trái|bám trái|slight left|keep left/.test(t)) return 'slight-left';
  if (/chếch phải|hơi phải|bám phải|slight right|keep right/.test(t)) return 'slight-right';
  if (/rẽ trái|sang trái|turn left/.test(t)) return 'left';
  if (/rẽ phải|sang phải|turn right/.test(t)) return 'right';
  if (/điểm đến|đích|destination|arrive/.test(t) && index > 0) return 'arrive';
  if (index === 0) return 'depart';
  return 'straight';
}

export function polylineLength(poly: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < poly.length; i++) total += haversine(poly[i - 1], poly[i]);
  return total;
}

function toNavStep(s: any, index: number): NavStep {
  const start: LatLng = { lat: Number(s.start_location?.lat), lng: Number(s.start_location?.lng) };
  const end: LatLng = { lat: Number(s.end_location?.lat), lng: Number(s.end_location?.lng) };
  if (!isValidCoord(start.lat, start.lng) || !isValidCoord(end.lat, end.lng)) {
    throw new Error('Goong trả về bước đi có tọa độ không hợp lệ.');
  }
  const html = String(s.html_instructions ?? '');
  const instruction = stripHtml(html) || (index === 0 ? 'Bắt đầu di chuyển' : 'Tiếp tục đi thẳng');
  let poly = decodePolyline(String(s.polyline?.points ?? ''));
  if (poly.length < 2) {
    poly = [start, end];
  } else {
    if (haversine(poly[0], start) > 3) poly.unshift(start);
    if (haversine(poly[poly.length - 1], end) > 3) poly.push(end);
  }
  const distance = Number(s.distance?.value);
  return {
    instruction,
    streetName: extractStreetName(html),
    maneuver: detectManeuver(s.maneuver, instruction, index),
    distance: Number.isFinite(distance) && distance > 0 ? distance : polylineLength(poly),
    duration: Number(s.duration?.value) || 0,
    start,
    end,
    polyline: poly,
  };
}

export async function getDirections(origin: LatLng, destination: LatLng): Promise<RouteResult> {
  const url =
    `${BASE_URL}/Direction?origin=${origin.lat},${origin.lng}` +
    `&destination=${destination.lat},${destination.lng}&vehicle=bike&api_key=${apiKey()}`;
  const data = await getJson(url, 'Goong Direction');
  const route = data?.routes?.[0];
  const rawSteps: any[] = (route?.legs ?? []).flatMap((leg: any) => leg?.steps ?? []);
  if (!rawSteps.length) {
    throw new Error(`Goong không tìm được đường đi${data?.status ? ` (${data.status})` : ''}.`);
  }
  const steps = rawSteps.map(toNavStep);
  const distance = steps.reduce((sum, s) => sum + s.distance, 0);
  const duration = steps.reduce((sum, s) => sum + s.duration, 0);
  return { steps, distance, duration };
}
