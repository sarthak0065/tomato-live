import { ApiError } from '../app/errors.js';

export const orderStatuses = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] as const;
export type OrderStatus = typeof orderStatuses[number];
export type PaymentState = 'UNPAID' | 'PAID';

const legalTransitions: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export function assertLegalTransition(current: OrderStatus, target: OrderStatus, payment: PaymentState): void {
  if (!legalTransitions[current].includes(target)) {
    throw new ApiError(409, 'ILLEGAL_TRANSITION', 'Order status transition is not allowed');
  }
  if (target === 'ACCEPTED' && payment !== 'PAID') {
    throw new ApiError(409, 'PAYMENT_REQUIRED', 'Payment must succeed before acceptance');
  }
}
