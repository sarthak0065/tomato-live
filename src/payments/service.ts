import type { Pool } from 'pg';
import { ApiError } from '../app/errors.js';
import type { ApiRateLimiter } from '../app/rate-limit.js';
import type { PaymentEvent } from './contracts.js';

function paymentConflict(): ApiError {
  return new ApiError(409, 'PAYMENT_CONFLICT', 'Payment already recorded or order is ineligible');
}

export async function recordPayment(pool: Pool, event: PaymentEvent, admission?: { limiter: ApiRateLimiter; subject: string }): Promise<void> {
  const { order_id: orderId, amount } = event.data;
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    // The order lock serializes with acceptance, cancellation and other payments
    // for this order. Event uniqueness and quota admission follow that lock.
    const locked = await client.query<{ status: string; payment_state: string; amount_matches: boolean }>(
      'SELECT status,payment_state,total=$2::numeric AS amount_matches FROM orders WHERE id=$1 FOR UPDATE',
      [orderId, amount],
    );
    const order = locked.rows[0];
    if (!order) throw new ApiError(404, 'NOT_FOUND', 'Order not found');
    if (!order.amount_matches) throw new ApiError(400, 'AMOUNT_MISMATCH', 'Payment amount does not match order total');
    if (order.payment_state !== 'UNPAID' || order.status !== 'PLACED') throw paymentConflict();

    // Both the global event ID and per-order uniqueness constraints arbitrate concurrent inserts.
    const inserted = await client.query(
      `INSERT INTO payment_events(provider_event_id,order_id,verified_at,amount)
       VALUES ($1,$2,clock_timestamp(),$3::numeric) ON CONFLICT DO NOTHING RETURNING provider_event_id`,
      [event.id, orderId, amount],
    );
    if (inserted.rowCount !== 1) throw paymentConflict();

    // Only a distinct eligible payment charges the source quota. Keep the charge
    // and payment event in this transaction so a rejected admission leaves no effects.
    await admission?.limiter.admitPayment(client, admission.subject);

    const updated = await client.query(
      `UPDATE orders SET payment_state='PAID',paid_event_id=$2,updated_at=clock_timestamp()
       WHERE id=$1 AND payment_state='UNPAID' AND status='PLACED'`,
      [orderId, event.id],
    );
    if (updated.rowCount !== 1) throw paymentConflict();
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}
