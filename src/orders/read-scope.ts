// Common order-reader scope. Queries use orders and active assignments aliases.
export const orderReadScopeSql = `($2='admin' OR ($2='customer' AND orders.customer_id=$3) OR
  ($2='restaurant' AND orders.restaurant_id=$3) OR ($2='rider' AND assignments.rider_id=$3))`;
