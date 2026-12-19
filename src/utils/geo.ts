export interface LatLng {
  lat: number;
  lng: number;
}

export interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number;
  speed: number;
  heading: number;
  timestamp: number;
}

export interface FixVerdict {
  ok: boolean;
  reason?: string;
}

export interface PolylineProjection {
  distance: number;
  along: number;
  total: number;
  remaining: number;
  segmentIndex: number;
  segmentBearing: number;
}

export type ParsedDestination =
  | { kind: 'coords'; lat: number; lng: number; source: 'raw' | 'pin' | 'query' | 'viewport' }
  | { kind: 'address'; query: string; reason: string };

export const GPS_MAX_ACCURACY = 35;
export const MAX_PLAUSIBLE_SPEED = 50;

const EARTH_RADIUS = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function haversine(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function bearing(a: LatLng, b: LatLng): number {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

export function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function toXY(origin: LatLng, p: LatLng) {
  return {
    x: rad(p.lng - origin.lng) * EARTH_RADIUS * Math.cos(rad(origin.lat)),
    y: rad(p.lat - origin.lat) * EARTH_RADIUS,
  };
}

function projectOnSegment(p: LatLng, a: LatLng, b: LatLng) {
  const A = toXY(p, a);
  const B = toXY(p, b);
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const len2 = dx * dx + dy * dy;
  let t = 0;
  if (len2 > 1e-9) {
    t = -(A.x * dx + A.y * dy) / len2;
    t = Math.max(0, Math.min(1, t));
  }
  return { distance: Math.hypot(A.x + t * dx, A.y + t * dy), t, length: Math.sqrt(len2) };
}

export function distanceToSegment(p: LatLng, a: LatLng, b: LatLng): number {
  return projectOnSegment(p, a, b).distance;
}

export function projectOnPolyline(p: LatLng, poly: LatLng[]): PolylineProjection {
  if (poly.length === 0) {
    return { distance: Infinity, along: 0, total: 0, remaining: 0, segmentIndex: 0, segmentBearing: 0 };
  }
  if (poly.length === 1) {
    return {
      distance: haversine(p, poly[0]),
      along: 0,
      total: 0,
      remaining: 0,
      segmentIndex: 0,
      segmentBearing: 0,
    };
  }
  let bestDistance = Infinity;
  let bestAlong = 0;
  let bestIndex = 0;
  let acc = 0;
  for (let i = 0; i < poly.length - 1; i++) {
    const seg = projectOnSegment(p, poly[i], poly[i + 1]);
    if (seg.distance < bestDistance) {
      bestDistance = seg.distance;
      bestAlong = acc + seg.t * seg.length;
      bestIndex = i;
    }
    acc += seg.length;
  }
  return {
    distance: bestDistance,
    along: bestAlong,
    total: acc,
    remaining: Math.max(0, acc - bestAlong),
    segmentIndex: bestIndex,
    segmentBearing: bearing(poly[bestIndex], poly[bestIndex + 1]),
  };
}

export function distanceToPolyline(p: LatLng, poly: LatLng[]): number {
  return projectOnPolyline(p, poly).distance;
}

export function isValidCoord(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

export function checkGpsFix(next: GpsFix, prev: GpsFix | null): FixVerdict {
  if (!isValidCoord(next.lat, next.lng)) return { ok: false, reason: 'Tọa độ không hợp lệ' };
  if (!Number.isFinite(next.accuracy) || next.accuracy < 0) {
    return { ok: false, reason: 'GPS chưa có độ chính xác' };
  }
  if (next.accuracy > GPS_MAX_ACCURACY) {
    return { ok: false, reason: `Độ chính xác kém (${Math.round(next.accuracy)}m)` };
  }
  if (next.speed > MAX_PLAUSIBLE_SPEED) return { ok: false, reason: 'Tốc độ GPS vô lý' };
  if (prev) {
    const dt = (next.timestamp - prev.timestamp) / 1000;
    if (dt <= 0) return { ok: false, reason: 'Mẫu GPS cũ' };
    if (dt <= 30) {
      const dist = haversine(prev, next);
      if (dist > 30 && dist / dt > MAX_PLAUSIBLE_SPEED) {
        return { ok: false, reason: 'GPS nhảy vị trí' };
      }
    }
  }
  return { ok: true };
}

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
};

export function stripHtml(html: string): string {
  return (html || '')
    .replace(/<div[\s\S]*?<\/div>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|amp|lt|gt|quot|apos|#39);/gi, (m) => ENTITIES[m.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

const DIRECTION_WORDS =
  /^(trái|phải|bắc|nam|đông|tây|đông bắc|đông nam|tây bắc|tây nam|left|right|north|south|east|west|northeast|northwest|southeast|southwest)$/i;

export function extractStreetName(html: string): string {
  const withoutDiv = (html || '').replace(/<div[\s\S]*?<\/div>/gi, ' ');
  const matches = [...withoutDiv.matchAll(/<b[^>]*>([\s\S]*?)<\/b>/gi)]
    .map((m) => stripHtml(m[1]))
    .filter((s) => s.length > 0 && !DIRECTION_WORDS.test(s));
  return matches.length ? matches[matches.length - 1] : '';
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const SHORT_HOSTS = /(^|\.)(maps\.app\.goo\.gl|goo\.gl|g\.co|share\.google)$/i;
const PIN_RE = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/g;
const VIEWPORT_RE = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/;
const RAW_COORD_A = /^\s*\(?\s*(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)\s*\)?\s*$/;
const RAW_COORD_B = /^\s*(-?\d+\.\d+)\s+(-?\d+\.\d+)\s*$/;

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

function hostOf(url: string): string {
  const m = url.match(/^https?:\/\/([^/?#:]+)/i);
  return m ? m[1].toLowerCase() : '';
}

function parseRawCoords(text: string): ParsedDestination | null {
  const m = text.match(RAW_COORD_A) ?? text.match(RAW_COORD_B);
  if (!m) return null;
  const lat = parseFloat(m[1]);
  const lng = parseFloat(m[2]);
  return isValidCoord(lat, lng) ? { kind: 'coords', lat, lng, source: 'raw' } : null;
}

function parseQueryString(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  const q = url.split('#')[0].split('?')[1];
  if (!q) return out;
  for (const part of q.split('&')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    out[part.slice(0, i).toLowerCase()] = safeDecode(part.slice(i + 1));
  }
  return out;
}

function pathPlaceText(url: string): string {
  const path = url.replace(/^https?:\/\/[^/]+/i, '').split('?')[0].split('#')[0];
  const segs = path.split('/').filter(Boolean);
  const mapsIdx = segs.findIndex((s) => s.toLowerCase() === 'maps');
  const rest = mapsIdx >= 0 ? segs.slice(mapsIdx + 1) : segs;
  const kind = rest[0]?.toLowerCase();
  if (kind === 'place' || kind === 'search') {
    const name = rest[1];
    return name && !name.startsWith('@') && !name.startsWith('data=') ? safeDecode(name) : '';
  }
  if (kind === 'dir') {
    const cands = rest.slice(1).filter((s) => !s.startsWith('@') && !s.startsWith('data='));
    return cands.length ? safeDecode(cands[cands.length - 1]) : '';
  }
  return '';
}

function coordsFromText(text: string): ParsedDestination | null {
  const decoded = safeDecode(text);
  const pins = [...decoded.matchAll(PIN_RE)];
  if (pins.length) {
    const last = pins[pins.length - 1];
    const lat = parseFloat(last[1]);
    const lng = parseFloat(last[2]);
    if (isValidCoord(lat, lng)) return { kind: 'coords', lat, lng, source: 'pin' };
  }
  return null;
}

function parseFromUrl(url: string): { coords: ParsedDestination | null; text: string } {
  const pin = coordsFromText(url);
  if (pin) return { coords: pin, text: '' };

  const query = parseQueryString(url);
  const textKeys = ['destination', 'daddr', 'q', 'query'];
  let text = '';
  for (const key of [...textKeys, 'll', 'center', 'sll']) {
    const v = query[key];
    if (!v) continue;
    const raw = parseRawCoords(v);
    if (raw && raw.kind === 'coords') {
      return { coords: { ...raw, source: 'query' }, text: '' };
    }
    if (!text && textKeys.includes(key)) text = v;
  }

  const decoded = safeDecode(url.split('?')[0].split('#')[0]);
  const vp = decoded.match(VIEWPORT_RE);
  if (vp) {
    const lat = parseFloat(vp[1]);
    const lng = parseFloat(vp[2]);
    if (isValidCoord(lat, lng)) return { coords: { kind: 'coords', lat, lng, source: 'viewport' }, text };
  }

  return { coords: null, text: text || pathPlaceText(url) };
}

async function resolveShortLink(url: string): Promise<{ finalUrl: string; read: () => Promise<string> }> {
  const res = await fetchWithTimeout(
    url,
    { method: 'GET', redirect: 'follow', headers: { Accept: 'text/html', 'Accept-Language': 'vi,en;q=0.8' } },
    10000
  );
  let finalUrl = res.url || url;
  if (/consent\.google\./i.test(hostOf(finalUrl))) {
    const cont = parseQueryString(finalUrl)['continue'];
    if (cont) finalUrl = cont;
  }
  return {
    finalUrl,
    read: async () => {
      try {
        return (await res.text()).slice(0, 600000);
      } catch {
        return '';
      }
    },
  };
}

function coordsFromHtml(html: string): ParsedDestination | null {
  const pin = coordsFromText(html);
  if (pin) return pin;
  const og = html.match(/center=(-?\d+(?:\.\d+)?)(?:%2C|,)(-?\d+(?:\.\d+)?)/i);
  const vp = og ?? html.match(VIEWPORT_RE);
  if (vp) {
    const lat = parseFloat(vp[1]);
    const lng = parseFloat(vp[2]);
    if (isValidCoord(lat, lng)) return { kind: 'coords', lat, lng, source: 'viewport' };
  }
  return null;
}

export async function parseGoogleMapsDestination(input: string): Promise<ParsedDestination> {
  const raw = (input ?? '').trim();
  if (!raw) throw new Error('Chưa nhập điểm đến.');

  const direct = parseRawCoords(raw);
  if (direct) return direct;

  const urlMatch = raw.match(/https?:\/\/[^\s]+/i);
  if (!urlMatch) {
    return {
      kind: 'address',
      query: raw,
      reason: 'Đầu vào không phải tọa độ hay link Google Maps, tìm theo địa chỉ',
    };
  }

  let url = urlMatch[0].replace(/[)\].,;]+$/, '');
  const surrounding = raw.replace(urlMatch[0], ' ').replace(/\s+/g, ' ').trim();
  let readBody: (() => Promise<string>) | null = null;

  if (SHORT_HOSTS.test(hostOf(url))) {
    try {
      const resolved = await resolveShortLink(url);
      url = resolved.finalUrl;
      readBody = resolved.read;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (surrounding) {
        return {
          kind: 'address',
          query: surrounding,
          reason: `Không mở được link rút gọn (${msg}), tìm theo phần chữ kèm theo`,
        };
      }
      throw new Error(`Không mở được link rút gọn Google Maps (${msg}). Hãy mở link trong Google Maps rồi dán link đầy đủ hoặc tọa độ.`);
    }
  }

  const parsed = parseFromUrl(url);
  if (parsed.coords) return parsed.coords;

  if (readBody) {
    const fromBody = coordsFromHtml(await readBody());
    if (fromBody) return fromBody;
  }

  const text = parsed.text || surrounding;
  if (text) {
    return {
      kind: 'address',
      query: text,
      reason: 'Link không chứa tọa độ hợp lệ, chuyển sang tìm theo địa chỉ',
    };
  }
  throw new Error('Không tách được tọa độ hay địa chỉ từ link. Hãy dán tọa độ (vd 10.7626, 106.6601) hoặc nhập địa chỉ.');
}
