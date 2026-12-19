import type { LatLng } from '../utils/geo';
import { getDirections } from './goongMaps';
import type { RouteResult } from './goongMaps';
import type { RouteProvider } from './navigationState';
import { getVietmapDirections } from './vietmapMaps';

export async function getRoute(
  provider: RouteProvider,
  origin: LatLng,
  destination: LatLng
): Promise<RouteResult> {
  return provider === 'vietmap'
    ? getVietmapDirections(origin, destination)
    : getDirections(origin, destination);
}
