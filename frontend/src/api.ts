export type Coordinates = {
  lat: number;
  lng: number;
};

export type Actor = {
  id: string;
  token: string;
};

export type Rider = Actor & {
  capacity: number;
};

export type DemoSession = {
  customers: Actor[];
  restaurants: Actor[];
  riders: Rider[];
};

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type Order = {
  id: string;
  status: OrderStatus;
  total: number;
};

export type SupportAnswer = {
  order_id: string;
  answer: string;
  status: OrderStatus;
  delay_reason: string;
  eta_seconds: number | null;
};

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly retryAfter: string | null = null
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(
  path: string,
  options: RequestInit = {},
  token?: string
): Promise<T> {
  const headers = new Headers(options.headers);

  if (options.body) {
    headers.set('Content-Type', 'application/json');
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(path, {
    ...options,
    headers,
    cache: 'no-store',
    signal: options.signal ?? AbortSignal.timeout(45000),
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error?.code ?? 'REQUEST_FAILED',
      data?.error?.message ?? `Request failed (${response.status})`,
      response.headers.get('Retry-After')
    );
  }

  return data as T;
}

export const backend = {
  ready: () => api<{ status: string }>('/ready'),

  createSession: (near: Coordinates) =>
    api<DemoSession>('/api/eval/actors', {
      method: 'POST',
      body: JSON.stringify({
        customers: 1,
        restaurants: 1,
        riders: 2,
        rider_capacity: 1,
        near,
      }),
    }),

  createOrder: (
    customer: Actor,
    restaurantId: string,
    total: string,
    destination: Coordinates,
    idempotencyKey: string
  ) =>
    api<Order>('/api/orders', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({
        restaurant_id: restaurantId,
        total,
        delivery_location: destination,
      }),
    }, customer.token),

  getOrder: (actor: Actor, id: string) =>
    api<Order>(`/api/orders/${encodeURIComponent(id)}`, {}, actor.token),

  updateStatus: (actor: Actor, id: string, status: OrderStatus) =>
    api<Order>(`/api/orders/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }, actor.token),

  updateLocation: (rider: Rider, location: Coordinates) =>
    api<unknown>(`/api/riders/${encodeURIComponent(rider.id)}/location`, {
      method: 'POST',
      body: JSON.stringify(location),
    }, rider.token),

  askSupport: (actor: Actor, orderId: string, question: string) =>
    api<SupportAnswer>('/api/support/ask', {
      method: 'POST',
      body: JSON.stringify({ order_id: orderId, question }),
    }, actor.token),
};

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 429) {
    return `Request limit reached. Retry after ${error.retryAfter ?? '60'} seconds.`;
  }
  if (error instanceof Error) return error.message;
  return 'An unexpected error occurred.';
}

export type DispatchOffer = {
  offer_id: string;
  order_id: string;
};

export const dispatch = {
  listOffers: (rider: Rider) =>
    api<{ offers: DispatchOffer[] }>(
      `/api/riders/${encodeURIComponent(rider.id)}/offers`,
      {},
      rider.token
    ),

  acceptOffer: (rider: Rider, offerId: string) =>
    api<{ status: 'ok' }>(
      `/api/riders/${encodeURIComponent(rider.id)}/offers/${encodeURIComponent(offerId)}/accept`,
      { method: 'POST' },
      rider.token
    ),
};
