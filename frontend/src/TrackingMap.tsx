import { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { Coordinates } from './api';

type Props = {
  destination: Coordinates;
  riderLocation: Coordinates | null;
};

export default function TrackingMap({
  destination,
  riderLocation,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const riderMarker = useRef<L.CircleMarker | null>(null);
  const destinationMarker = useRef<L.CircleMarker | null>(null);
  const fitted = useRef(false);
  const riderLat = riderLocation?.lat;
  const riderLng = riderLocation?.lng;

  useEffect(() => {
    if (!container.current) return;

    const instance = L.map(container.current, {
      scrollWheelZoom: false,
    }).setView([28.6139, 77.2090], 13);

    L.tileLayer(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }
    ).addTo(instance);

    map.current = instance;

    const observer = new ResizeObserver(() => {
      instance.invalidateSize();
    });

    observer.observe(container.current);

    return () => {
      observer.disconnect();
      instance.remove();
      map.current = null;
      riderMarker.current = null;
      destinationMarker.current = null;
      fitted.current = false;
    };
  }, []);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;

    const point: L.LatLngTuple = [
      destination.lat,
      destination.lng,
    ];

    if (!destinationMarker.current) {
      destinationMarker.current = L.circleMarker(point, {
        radius: 10,
        color: '#ffffff',
        weight: 3,
        fillColor: '#dc2626',
        fillOpacity: 1,
      }).addTo(instance).bindTooltip('Delivery destination');
    } else {
      destinationMarker.current.setLatLng(point);
    }

    instance.setView(point, 14);
    fitted.current = false;
  }, [destination.lat, destination.lng]);

  useEffect(() => {
    const instance = map.current;
    if (!instance) return;

    if (riderLat === undefined || riderLng === undefined) {
      riderMarker.current?.remove();
      riderMarker.current = null;
      fitted.current = false;
      return;
    }

    const point: L.LatLngTuple = [
      riderLat,
      riderLng,
    ];

    if (!riderMarker.current) {
      riderMarker.current = L.circleMarker(point, {
        radius: 10,
        color: '#ffffff',
        weight: 3,
        fillColor: '#2563eb',
        fillOpacity: 1,
      }).addTo(instance).bindTooltip('Rider last reported position');
    } else {
      riderMarker.current.setLatLng(point);
    }

    if (!fitted.current) {
      instance.fitBounds(
        L.latLngBounds([
          point,
          [destination.lat, destination.lng],
        ]),
        { padding: [40, 40], maxZoom: 15 }
      );
      fitted.current = true;
    }
  }, [
    riderLat,
    riderLng,
    destination.lat,
    destination.lng,
  ]);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200">
      <div
        ref={container}
        className="relative z-0 h-[280px] sm:h-[340px] w-full bg-slate-100"
        aria-label="Delivery tracking map"
      />
      <div className="flex flex-wrap gap-3 border-t border-slate-200 bg-white p-3 text-xs text-slate-600">
        <span className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-full bg-blue-600" />
          Rider last reported position
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-3 rounded-full bg-red-600" />
          Delivery destination
        </span>
      </div>
    </div>
  );
}
