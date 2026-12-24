import TrackingControls from './TrackingControls';
import { useEffect, useState } from 'react';
import { Clock, Radio, MapPin, Truck } from 'lucide-react';
import { useWorkspace } from './workspace';
import { useLiveTracking } from './useLiveTracking';
import TrackingMap from './TrackingMap';
import OrderTimeline from './OrderTimeline';
import { Panel, EmptyState, StatusBadge, inputClass } from './ui';

export default function Tracking() {
  const { session, orders } = useWorkspace();
  const [selectedId, setSelectedId] = useState('');
  const [now, setNow] = useState(Date.now());

  const selected = orders.find(order => order.id === selectedId)
    ?? orders.find(order =>
      !['DELIVERED', 'CANCELLED'].includes(order.status)
    )
    ?? orders[0];

  const {
    connection,
    snapshot,
    events,
    error,
    lastReceivedAt,
    lastLocationAt,
  } = useLiveTracking(
    session?.customers[0],
    selected?.id ?? ''
  );

  useEffect(() => {
    const timer = window.setInterval(
      () => setNow(Date.now()),
      1000
    );

    return () => window.clearInterval(timer);
  }, []);

  if (!session || !selected) {
    return (
      <EmptyState
        title="No orders to track"
        description="Initialize a demo session and create an order first."
      />
    );
  }

  const current = snapshot?.order_id === selected.id
    ? snapshot
    : null;

  const status = current?.status ?? selected.status;
  const terminal = status === 'DELIVERED' ||
    status === 'CANCELLED';

  const age = !current || lastReceivedAt === null
    ? null
    : Math.max(0, Math.floor((now - lastReceivedAt) / 1000));

  const eta = current?.eta_seconds ?? null;
  const stale = !current || lastLocationAt === null ||
    now - lastLocationAt >= 60000;

  const etaText = status === 'DELIVERED'
    ? 'Delivered'
    : status === 'CANCELLED'
      ? 'Cancelled'
      : eta === null || stale || connection !== 'live'
      ? 'Unavailable'
      : eta === 0
        ? (status === 'PICKED_UP' ? 'At destination' : 'At restaurant')
        : `${Math.ceil(eta / 60)} min`;

  return (
    <div className="space-y-4">
      <Panel title="Track an order">
        <label htmlFor="tracking-order" className="mb-2 block text-xs font-medium text-slate-600">
          Select order
        </label>

        <select
          id="tracking-order"
          className={inputClass}
          value={selected.id}
          onChange={event => setSelectedId(event.target.value)}
        >
          {orders.map(order => (
            <option key={order.id} value={order.id}>
              {order.id.slice(0, 8)} - {order.status}
            </option>
          ))}
        </select>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <StatusBadge status={status} />

          <span role="status" className={`flex items-center gap-2 text-xs font-medium ${
            connection === 'live'
              ? 'text-emerald-700'
              : connection === 'failed' ? 'text-red-700' : 'text-amber-700'
          }`}>
            <Radio size={15} />
            {connection === 'live'
              ? 'Live connection'
              : connection === 'reconnecting'
                ? 'Reconnecting'
                : connection === 'failed' ? 'Connection failed' : 'Connecting'}
          </span>
        </div>

        {error && (
          <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
            {error} {connection === 'failed' ? 'Select another order or reopen tracking to retry.' : 'Retrying automatically.'}
          </p>
        )}
      </Panel>

      <div className="grid gap-3 sm:grid-cols-3">
        <Panel title="Estimated arrival">
          <Clock size={17} className="mb-1.5 text-red-600" />
          <p className="text-xl font-semibold">{etaText}</p>
          <p className="mt-1 text-xs text-slate-500">
            {status === 'PICKED_UP'
              ? 'Customer delivery'
              : terminal
                ? 'Final order state'
                : 'Restaurant pickup'}
          </p>
        </Panel>

        <Panel title="Assigned rider">
          <Truck size={17} className="mb-1.5 text-blue-600" />
          <p className="text-lg font-semibold">
            {current ? (current.rider_id?.slice(0, 8) ?? 'None') : 'Unknown'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Active backend assignment
          </p>
        </Panel>

        <Panel title="Last tracking update">
          <MapPin size={17} className="mb-1.5 text-emerald-600" />
          <p className="text-lg font-semibold">
            {age === null ? 'Waiting' : `${age}s ago`}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Browser receipt time
          </p>
        </Panel>
      </div>

      <Panel title="Delivery map">
        <TrackingMap
          key={selected.id}
          destination={selected.destination}
          riderLocation={current?.location ?? null}
        />

        <p className="mt-3 text-xs leading-relaxed text-slate-500">
          Rider position is the last reported location. Location freshness is estimated from browser receipt time; the actual position may be older.
          ETA is a straight-line distance estimate,
          not a traffic-aware road navigation prediction.
        </p>

        {stale && !terminal && (
          <p className="mt-2 text-xs font-medium text-amber-700">
            No recent usable location update. Rider position may be stale or unavailable.
          </p>
        )}
      </Panel>

      <OrderTimeline status={status} />

      <TrackingControls
        key={selected.id}
        order={selected}
        snapshot={current}
        connected={connection === 'live' && current !== null}
      />

      <Panel title="Live event feed"
        description="Latest 100 received tracking events.">
        {events.length === 0 ? (
          <p className="text-sm text-slate-500">
            Waiting for tracking events...
          </p>
        ) : (
          <div className="max-h-64 space-y-1.5 overflow-y-auto">
            {events
              .filter(event =>
                event.payload.order_id === selected.id
              )
              .map(event => (
                <div
                  key={event.sequence}
                  className="flex items-center justify-between gap-2 rounded-md border border-slate-100 p-2.5"
                >
                  <div>
                    <p className="text-sm font-semibold capitalize">
                      {event.event_type}
                    </p>
                    <p className="text-xs text-slate-500">
                      {event.payload.status} - Sequence {event.sequence}
                    </p>
                  </div>
                  <span className="text-xs text-slate-500">
                    {new Date(event.receivedAt).toLocaleTimeString()}
                  </span>
                </div>
              ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
