import { Package, Truck, CheckCircle2, Activity, Play } from 'lucide-react';
import { useWorkspace } from './workspace';
import { Panel, ErrorNotice, EmptyState, StatusBadge, primaryButton } from './ui';

export default function Overview() {
  const { session, orders, connection, busy, error, initialize } = useWorkspace();

  const metrics = [
    { label: 'Session orders', value: orders.length, icon: Package },
    { label: 'Active orders', value: orders.filter(o => !['DELIVERED', 'CANCELLED'].includes(o.status)).length, icon: Activity },
    { label: 'Delivered', value: orders.filter(o => o.status === 'DELIVERED').length, icon: CheckCircle2 },
    { label: 'Demo riders', value: session?.riders.length ?? 0, icon: Truck },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map(({ label, value, icon: Icon }) => (
          <div key={label} className="rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-slate-500">{label}</span>
              <Icon size={20} className="text-red-600" />
            </div>
            <p className="mt-4 text-3xl font-semibold tracking-tight">{value}</p>
            <p className="mt-2 text-xs text-slate-400">Current workspace</p>
          </div>
        ))}
      </div>

      <Panel title="Interactive demo" description="Explore the real delivery workflow using isolated demo actors.">
        <div className="space-y-4">
          {error && <ErrorNotice message={error} />}
          {session ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
              Demo session initialized. {session.customers.length} customer, {session.restaurants.length} restaurant and {session.riders.length} riders are ready.
              Open Orders to begin.
            </div>
          ) : (
            <>
              <p className="text-sm text-slate-600">
                Initialize a customer, restaurant and two riders near central Delhi. All actors are created through the backend API.
              </p>
              <button
                className={primaryButton}
                disabled={busy || connection !== 'online'}
                onClick={() => void initialize({ lat: 28.6139, lng: 77.2090 })}
              >
                <Play size={16} />
                {busy ? 'Initializing...' : 'Initialize demo'}
              </button>
            </>
          )}
          <p className="text-xs text-slate-500">
            Session credentials remain in memory. Refreshing this page resets the workspace, not the backend records.
          </p>
        </div>
      </Panel>

      <Panel title="Recent orders" description="Orders created in this workspace.">
        {orders.length === 0 ? (
          <EmptyState title="No orders yet" description="Initialize the demo and create your first delivery order." />
        ) : (
          <div className="divide-y divide-slate-100">
            {orders.slice(0, 5).map(order => (
              <div key={order.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                <div>
                  <p className="font-mono text-sm font-medium">{order.id.slice(0, 8)}</p>
                  <p className="mt-1 text-xs text-slate-500">{new Date(order.createdAt).toLocaleString()}</p>
                </div>
                <span className="text-sm font-semibold">INR {order.total}</span>
                <StatusBadge status={order.status} />
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}
