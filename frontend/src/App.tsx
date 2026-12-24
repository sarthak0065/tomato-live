import SupportPage from './SupportPage';
import TrackingPage from './TrackingPage';
import { useState } from 'react';
import { useWorkspace } from './workspace';
import Overview from './Overview';
import Orders from './Orders';
import {
  LayoutDashboard, Package, MapPin, MessageSquare,
  BookOpen, Menu, X, Truck, ArrowUpRight
} from 'lucide-react';

const navigation = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'orders', label: 'Orders', icon: Package },
  { id: 'tracking', label: 'Live tracking', icon: MapPin },
  { id: 'support', label: 'AI support', icon: MessageSquare },
] as const;

type Page = typeof navigation[number]['id'];

const descriptions: Record<Page, string> = {
  overview: 'Monitor delivery operations from one workspace.',
  orders: 'Create orders and manage the delivery lifecycle.',
  tracking: 'Follow rider locations and estimated arrival times.',
  support: 'Get answers grounded in real order information.',
};

export default function App() {
  const { connection } = useWorkspace();
  const [page, setPage] = useState<Page>('overview');
  const [menuOpen, setMenuOpen] = useState(false);
  const active = navigation.find(item => item.id === page)!;

  return (
    <div className="min-h-screen bg-slate-50">
      {menuOpen && (
        <button
          aria-label="Close navigation overlay"
          className="fixed inset-0 z-30 bg-slate-950/40 lg:hidden"
          onClick={() => setMenuOpen(false)}
        />
      )}

      <aside className={`fixed inset-y-0 left-0 z-40 flex w-56 flex-col border-r border-slate-200 bg-white transition-transform lg:translate-x-0 ${menuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-16 items-center gap-2.5 px-4">
          <div className="rounded-lg bg-red-600 p-2 text-white">
            <Truck size={20} />
          </div>
          <div>
            <div className="text-lg font-bold tracking-tight">
              Tomato<span className="text-red-600">Live</span>
            </div>
            <div className="text-xs text-slate-500">
              Delivery operations
            </div>
          </div>
          <button
            className="ml-auto lg:hidden"
            aria-label="Close menu"
            onClick={() => setMenuOpen(false)}
          >
            <X size={20} />
          </button>
        </div>

        <nav aria-label="Main navigation" className="space-y-1 px-3 py-3">
          <p className="mb-2 px-2 text-xs font-semibold uppercase tracking-widest text-slate-400">
            Workspace
          </p>
          {navigation.map(item => (
            <button
              key={item.id}
              aria-current={page === item.id ? 'page' : undefined}
              onClick={() => {
                setPage(item.id);
                setMenuOpen(false);
              }}
              className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2.5 text-left text-sm font-medium transition-colors ${page === item.id ? 'bg-red-50 text-red-700' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              <item.icon size={17} />
              {item.label}
            </button>
          ))}
        </nav>

        <div className="mt-auto border-t border-slate-200 p-3">
          <a
            href="/docs"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 rounded-md px-2 py-2.5 text-sm text-slate-600 hover:bg-slate-50"
          >
            <BookOpen size={18} />
            API documentation
            <ArrowUpRight size={15} className="ml-auto" />
          </a>
          <div className="px-2 pt-3 text-xs text-slate-400">
            Tomato Live v0.1.0
          </div>
        </div>
      </aside>

      <div className="lg:pl-56">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-200 bg-white px-4 lg:px-6">
          <button
            className="lg:hidden"
            aria-label="Open navigation"
            onClick={() => setMenuOpen(true)}
          >
            <Menu size={23} />
          </button>
          <span className="text-sm text-slate-500">Workspace</span>
          <span className="text-slate-300">/</span>
          <span className="text-sm font-medium">{active.label}</span>
          <div role="status" className="ml-auto flex items-center gap-2 text-xs font-medium text-slate-600">
            <span className={`h-2 w-2 rounded-full ${connection === 'online' ? 'bg-emerald-500' : connection === 'checking' ? 'bg-amber-500 animate-pulse' : 'bg-red-500'}`} />
            <span>
              {connection === 'online' ? 'Backend ready' : connection === 'checking' ? 'Connecting' : 'Backend unavailable'}
            </span>
          </div>
        </header>

        <main className="mx-auto max-w-[1440px] p-4 lg:p-6">
          <div className="mb-5">
            <h1 className="text-2xl font-semibold tracking-tight">
              {active.label}
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              {descriptions[page]}
            </p>
          </div>

          {page === 'overview' ? <Overview /> : page === 'orders' ? <Orders /> : page === 'tracking' ? <TrackingPage /> : <SupportPage />}
        </main>
      </div>
    </div>
  );
}
