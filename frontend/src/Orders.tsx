import Lifecycle from './Lifecycle';
import { useRef, useState, type FormEvent } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { backend, errorMessage } from './api';
import { useWorkspace } from './workspace';
import {
  Panel, ErrorNotice, EmptyState, StatusBadge,
  primaryButton, secondaryButton, inputClass
} from './ui';

export default function Orders() {
  const { session, orders, saveOrder, updateOrder } = useWorkspace();
  const [total, setTotal] = useState('499.00');
  const [lat, setLat] = useState('28.6250');
  const [lng, setLng] = useState('77.2190');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<{ key: string; payload: string } | null>(null);

  const customer = session?.customers[0];
  const restaurant = session?.restaurants[0];

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!customer || !restaurant || busy) return;

    const destination = { lat: Number(lat), lng: Number(lng) };
    const payload = JSON.stringify([restaurant.id, total, destination]);

    if (!pending.current || pending.current.payload !== payload) {
      pending.current = { key: crypto.randomUUID(), payload };
    }

    setBusy(true);
    setError(null);

    try {
      const order = await backend.createOrder(
        customer, restaurant.id, total, destination, pending.current.key
      );
      saveOrder({
        ...order,
        destination,
        createdAt: new Date().toISOString(),
      });
      pending.current = null;
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function refresh(id: string) {
    if (!customer || busy) return;
    setBusy(true);
    setError(null);
    try {
      updateOrder(await backend.getOrder(customer, id));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!customer || !restaurant) {
    return (
      <Panel title="Order management">
        <EmptyState
          title="Initialize your demo first"
          description="Open Overview and initialize the demo to create authenticated orders."
        />
      </Panel>
    );
  }

  return (
    <div className="space-y-3">
      {error && <ErrorNotice message={error} />}

      <Panel title="Create delivery order" description="Submit a real order using the demo customer and restaurant.">
        <form onSubmit={create} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-3">
            <label className="space-y-1.5 text-sm font-medium">
              Order total (INR)
              <input
                className={inputClass}
                type="text"
                inputMode="decimal"
                pattern="[0-9]{1,12}([.][0-9]{1,2})?"
                value={total}
                onChange={e => setTotal(e.target.value)}
                disabled={busy}
                required
              />
            </label>
            <label className="space-y-1.5 text-sm font-medium">
              Delivery latitude
              <input
                className={inputClass}
                type="number"
                min="-90"
                max="90"
                step="any"
                value={lat}
                onChange={e => setLat(e.target.value)}
                disabled={busy}
                required
              />
            </label>
            <label className="space-y-1.5 text-sm font-medium">
              Delivery longitude
              <input
                className={inputClass}
                type="number"
                min="-180"
                max="180"
                step="any"
                value={lng}
                onChange={e => setLng(e.target.value)}
                disabled={busy}
                required
              />
            </label>
          </div>
          <button className={primaryButton} disabled={busy} type="submit">
            <Plus size={17} />
            {busy ? 'Processing...' : 'Create order'}
          </button>
        </form>
      </Panel>

      {orders.map(order => (
        <Panel
          key={order.id}
          title={`Manage order ${order.id.slice(0, 8)}`}
          description="Perform authorized restaurant and rider operations."
        >
          <div className="mb-3 flex items-center justify-between">
            <span className="text-sm font-medium">Current status</span>
            <StatusBadge status={order.status} />
          </div>
          <Lifecycle order={order} />
        </Panel>
      ))}

      <Panel title="Session orders" description="Real orders created during this workspace session.">
        {orders.length === 0 ? (
          <EmptyState title="No orders" description="Create an order to begin the delivery lifecycle." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="p-2 font-medium">Order ID</th>
                  <th className="p-2 font-medium">Total</th>
                  <th className="p-2 font-medium">Status</th>
                  <th className="p-2 font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map(order => (
                  <tr key={order.id}>
                    <td className="p-2 font-mono text-xs" title={order.id}>{order.id}</td>
                    <td className="whitespace-nowrap p-2 font-medium">INR {order.total}</td>
                    <td className="p-2"><StatusBadge status={order.status} /></td>
                    <td className="p-2">
                      <button
                        className={secondaryButton}
                        disabled={busy}
                        onClick={() => void refresh(order.id)}
                      >
                        <RefreshCw size={14} />
                        Refresh
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
