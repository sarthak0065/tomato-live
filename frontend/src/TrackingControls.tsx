import { useState } from 'react';
import { backend, errorMessage } from './api';
import { useWorkspace } from './workspace';
import type { KnownOrder } from './workspace';
import type { TrackingPayload } from './tracking';
import {
  Panel,
  ErrorNotice,
  primaryButton,
  secondaryButton,
} from './ui';

export default function TrackingControls({
  order,
  snapshot,
  connected,
}: {
  order: KnownOrder;
  snapshot: TrackingPayload | null;
  connected: boolean;
}) {
  const { session, updateOrder } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rider = session?.riders.find(
    item => item.id === snapshot?.rider_id
  );

  async function execute(action: () => Promise<void>) {
    if (busy || !connected) return;

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!rider || !snapshot ||
      snapshot.order_id !== order.id ||
      !['READY', 'PICKED_UP'].includes(snapshot.status)) {
    return null;
  }

  return (
    <Panel
      title="Demo rider controls"
      description="Simulate rider operations using the assigned rider's authenticated session."
    >
      {error && <ErrorNotice message={error} />}

      {notice && (
        <p role="status" className="mb-3 text-sm text-emerald-700">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          className={secondaryButton}
          disabled={busy || !connected}
          onClick={() => void execute(async () => {
            const position = snapshot.location ?? order.destination;

            const next = {
              lat: position.lat +
                (order.destination.lat - position.lat) * 0.25,
              lng: position.lng +
                (order.destination.lng - position.lng) * 0.25,
            };

            await backend.updateLocation(rider, next);
            setNotice('Location update submitted.');
          })}
        >
          Simulate rider movement
        </button>

        {snapshot.status === 'READY' && (
          <button
            className={primaryButton}
            disabled={busy || !connected}
            onClick={() => void execute(async () => {
              updateOrder(await backend.updateStatus(
                rider, order.id, 'PICKED_UP'
              ));
              setNotice('Pickup confirmed by backend.');
            })}
          >
            Rider: Pick up order
          </button>
        )}

        {snapshot.status === 'PICKED_UP' && (
          <>
            <button
              className={secondaryButton}
              disabled={busy || !connected}
              onClick={() => void execute(async () => {
                await backend.updateLocation(
                  rider, order.destination
                );
                setNotice('Destination location submitted.');
              })}
            >
              Move rider to destination
            </button>

            <button
              className={primaryButton}
              disabled={busy || !connected}
              onClick={() => void execute(async () => {
                updateOrder(await backend.updateStatus(
                  rider, order.id, 'DELIVERED'
                ));
              })}
            >
              Rider: Complete delivery
            </button>
          </>
        )}
      </div>
    </Panel>
  );
}
