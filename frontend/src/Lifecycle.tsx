import OrderTimeline from './OrderTimeline';
import { useEffect, useState } from 'react';
import { getTrackingSnapshot } from './tracking';
import { backend, dispatch, errorMessage } from './api';
import type { Actor, Rider, OrderStatus, DispatchOffer } from './api';
import { useWorkspace } from './workspace';
import type { KnownOrder } from './workspace';
import { ErrorNotice, primaryButton, secondaryButton } from './ui';

export default function Lifecycle({ order }: { order: KnownOrder }) {
  const { session, updateOrder } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [offers, setOffers] = useState<{ rider: Rider; offer: DispatchOffer }[]>([]);
  const [assigned, setAssigned] = useState<Rider | null>(null);

  const [recovering, setRecovering] = useState(true);
  const [recoveryFailed, setRecoveryFailed] = useState(false);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  const customer = session?.customers[0];

  useEffect(() => {
    if (!customer || !session) return;

    const controller = new AbortController();
    setRecovering(true);
    setRecoveryFailed(false);

    getTrackingSnapshot(customer, order.id, controller.signal)
      .then(snapshot => {
        if (controller.signal.aborted) return;
        if (snapshot.status !== order.status) {
          updateOrder({ ...order, status: snapshot.status });
        }
        setAssigned(
          session.riders.find(rider =>
            rider.id === snapshot.rider_id
          ) ?? null
        );
        if (snapshot.rider_id &&
            !session.riders.some(rider => rider.id === snapshot.rider_id)) {
          setRecoveryFailed(true);
          setError('Assigned rider is outside this demo session.');
        }
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setRecoveryFailed(true);
          setError(errorMessage(cause));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setRecovering(false);
      });

    return () => controller.abort();
  }, [customer, session, order, recoveryAttempt, updateOrder]);
  const restaurant = session?.restaurants[0];

  async function execute(action: () => Promise<void>) {
    if (busy) return;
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

  function transition(actor: Actor, status: OrderStatus) {
    void execute(async () => {
      try {
        updateOrder(await backend.updateStatus(actor, order.id, status));
      } finally {
        setRecoveryAttempt(current => current + 1);
      }
      setNotice(`Order updated to ${status.replaceAll('_', ' ')}.`);
    });
  }

  function findOffers() {
    void execute(async () => {
      if (!session) return;
      const results = await Promise.all(session.riders.map(async rider => {
        const result = await dispatch.listOffers(rider);
        return result.offers
          .filter(offer => offer.order_id === order.id)
          .map(offer => ({ rider, offer }));
      }));
      const available = results.flat();
      setOffers(available);
      setNotice(available.length
        ? 'Dispatch offer found.'
        : 'No pending offer for these demo riders. Check again shortly.');
    });
  }

  function accept(rider: Rider, offer: DispatchOffer) {
    void execute(async () => {
      try {
        await dispatch.acceptOffer(rider, offer.offer_id);
      } finally {
        setRecoveryAttempt(current => current + 1);
      }
      setAssigned(rider);
      setOffers([]);
      setNotice('Rider assignment confirmed by backend.');
    });
  }

  function pingRiders() {
    void execute(async () => {
      if (!session) return;
      const riders = assigned ? [assigned] : session.riders;
      await Promise.all(riders.map((rider, index) =>
        backend.updateLocation(rider, {
          lat: 28.6140 + index * 0.001,
          lng: 77.2091 + index * 0.001,
        })
      ));
      setNotice('Demo rider positions updated.');
    });
  }

  if (!customer || !restaurant) return null;

  return (
    <div className="space-y-3">
      <OrderTimeline status={order.status} />
      {error && <ErrorNotice message={error} />}
      {recovering && (
        <p role="status" className="text-sm text-slate-500">
          Checking rider assignment...
        </p>
      )}
      {recoveryFailed && (
        <button className={secondaryButton}
          disabled={recovering || busy}
          onClick={() => {
            setError(null);
            setRecoveryAttempt(current => current + 1);
          }}>
          Retry assignment recovery
        </button>
      )}
      {notice && (
        <p role="status" className="rounded-md bg-slate-50 p-2.5 text-sm text-slate-700">
          {notice}
        </p>
      )}

      {order.status === 'PLACED' && (
        <p className="text-xs text-slate-500">
          A valid signed payment must be recorded before restaurant acceptance.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {order.status === 'PLACED' && (
          <button className={primaryButton} disabled={busy || recovering}
            onClick={() => transition(restaurant, 'ACCEPTED')}>
            Restaurant: Accept order
          </button>
        )}

        {order.status === 'ACCEPTED' && (
          <button className={primaryButton} disabled={busy || recovering}
            onClick={() => transition(restaurant, 'READY')}>
            Restaurant: Mark ready
          </button>
        )}

        {['PLACED', 'ACCEPTED', 'READY'].includes(order.status) && (
          <button className={secondaryButton} disabled={busy || recovering || recoveryFailed}
            onClick={pingRiders}>
            Update demo rider positions
          </button>
        )}

        {order.status === 'READY' && !assigned && (
          <button className={primaryButton} disabled={busy || recovering || recoveryFailed}
            onClick={findOffers}>
            Find dispatch offers
          </button>
        )}

        {order.status === 'READY' && !assigned && offers.map(({ rider, offer }) => (
          <button key={offer.offer_id} className={primaryButton} disabled={busy || recovering || recoveryFailed}
            onClick={() => accept(rider, offer)}>
            Rider {rider.id.slice(0, 8)}: Accept offer
          </button>
        ))}

        {order.status === 'READY' && assigned && (
          <button className={primaryButton} disabled={busy || recovering || recoveryFailed}
            onClick={() => transition(assigned, 'PICKED_UP')}>
            Rider: Pick up order
          </button>
        )}

        {order.status === 'PICKED_UP' && assigned && (
          <>
            <button className={secondaryButton} disabled={busy || recovering || recoveryFailed}
              onClick={() => void execute(async () => {
                await backend.updateLocation(assigned, order.destination);
                setNotice('Rider position updated to delivery destination.');
              })}>
              Move rider to destination
            </button>
            <button className={primaryButton} disabled={busy || recovering || recoveryFailed}
              onClick={() => transition(assigned, 'DELIVERED')}>
              Rider: Complete delivery
            </button>
          </>
        )}

        {['PLACED', 'ACCEPTED', 'READY'].includes(order.status) && (
          <button className={secondaryButton} disabled={busy || recovering}
            onClick={() => {
              if (window.confirm('Cancel this order?')) {
                transition(restaurant, 'CANCELLED');
              }
            }}>
            Restaurant: Cancel order
          </button>
        )}
      </div>

      {assigned && !['DELIVERED', 'CANCELLED'].includes(order.status) && (
        <p className="text-xs text-slate-500">
          Assigned rider: {assigned.id}
        </p>
      )}
    </div>
  );
}
