CREATE INDEX orders_ready_dispatch_demand_idx ON orders (restaurant_id)
  WHERE status = 'READY' AND payment_state = 'PAID';
