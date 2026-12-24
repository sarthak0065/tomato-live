import {
  createContext, useCallback, useContext, useEffect, useState,
  type ReactNode
} from 'react';
import {
  backend, errorMessage,
  type Coordinates, type DemoSession, type Order
} from './api';

export type KnownOrder = Order & {
  destination: Coordinates;
  createdAt: string;
};

type Connection = 'checking' | 'online' | 'offline';

type WorkspaceState = {
  session: DemoSession | null;
  orders: KnownOrder[];
  connection: Connection;
  busy: boolean;
  error: string | null;
  initialize: (near: Coordinates) => Promise<void>;
  saveOrder: (order: KnownOrder) => void;
  updateOrder: (order: Order) => void;
};

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function WorkspaceProvider({ children }: {
  children: ReactNode;
}) {
  const [session, setSession] = useState<DemoSession | null>(null);
  const [orders, setOrders] = useState<KnownOrder[]>([]);
  const [connection, setConnection] = useState<Connection>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let checking = false;

    async function check() {
      if (checking) return;
      checking = true;
      try {
        const result = await backend.ready();
        if (active) {
          setConnection(result.status === 'ready' ? 'online' : 'offline');
        }
      } catch {
        if (active) setConnection('offline');
      } finally {
        checking = false;
      }
    }

    void check();
    const timer = window.setInterval(() => void check(), 15000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  async function initialize(near: Coordinates) {
    if (busy || session) return;
    setBusy(true);
    setError(null);

    try {
      const created = await backend.createSession(near);
      if (!created.customers[0] || !created.restaurants[0] || !created.riders[0]) {
        throw new Error('Backend returned an incomplete demo session.');
      }
      setSession(created);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function saveOrder(order: KnownOrder) {
    setOrders(current => [
      order,
      ...current.filter(item => item.id !== order.id),
    ]);
  }

  const updateOrder = useCallback((order: Order) => {
    setOrders(current => current.map(item =>
      item.id === order.id ? { ...item, ...order } : item
    ));
  }, []);

  return (
    <WorkspaceContext.Provider value={{
      session, orders, connection, busy, error,
      initialize, saveOrder, updateOrder
    }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('Workspace provider is missing.');
  return value;
}
