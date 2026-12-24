import { Check, Circle, CircleDot, XCircle } from 'lucide-react';
import type { OrderStatus } from './api';

const stages: { status: OrderStatus; label: string }[] = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Accepted' },
  { status: 'READY', label: 'Ready' },
  { status: 'PICKED_UP', label: 'Picked up' },
  { status: 'DELIVERED', label: 'Delivered' },
];

export default function OrderTimeline({
  status,
}: {
  status: OrderStatus;
}) {
  if (status === 'CANCELLED') {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-red-100 bg-red-50 p-2.5 text-sm text-red-700">
        <XCircle size={18} />
        Order cancelled
      </div>
    );
  }

  const current = stages.findIndex(stage => stage.status === status);

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">
        Order progress
      </p>

      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5 sm:gap-2">
        {stages.map((stage, index) => {
          const complete = index < current ||
            status === 'DELIVERED';
          const active = index === current;
          const Icon = complete ? Check : active ? CircleDot : Circle;

          return (
            <li key={stage.status}
              aria-current={active ? 'step' : undefined}
              className="relative flex items-center gap-2 sm:flex-col sm:items-start sm:gap-1.5">
              <div className="flex shrink-0 items-center gap-2 sm:w-full">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                  complete
                    ? 'bg-emerald-100 text-emerald-700'
                    : active
                      ? 'bg-red-100 text-red-600'
                      : 'bg-slate-200 text-slate-400'
                }`}>
                  <Icon size={14} />
                </span>
                {index < stages.length - 1 && (
                  <span className={`hidden h-0.5 flex-1 sm:block ${
                    complete ? 'bg-emerald-300' : 'bg-slate-200'
                  }`} />
                )}
              </div>
              <div>
                <p className="whitespace-nowrap text-xs font-semibold text-slate-700">
                  {stage.label}
                </p>
                <p className="text-xs text-slate-500">
                  {complete ? 'Complete' : active ? 'Current' : 'Pending'}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
