import type { Pool } from 'pg';
import { ApiError } from '../app/errors.js';
import type { Principal } from '../auth/principal.js';
import { orderReadScopeSql } from '../orders/read-scope.js';
import type { OrderStatus, PaymentState } from '../orders/state.js';
import type { Coordinates } from '../riders/contracts.js';
import { estimateEta } from '../tracking/eta.js';

export const delayReasons=['NONE','AWAITING_PAYMENT','RESTAURANT_PENDING','AWAITING_RIDER','RIDER_OFFLINE','UNKNOWN'] as const;
export type DelayReason=typeof delayReasons[number];
export interface OrderContext {
  order_id:string;status:OrderStatus;payment_status:PaymentState;rider_id:string|null;location:Coordinates|null;
  rider_last_seen:string|null;location_fresh:boolean;eta_seconds:number|null;created_at:string;updated_at:string;tracking_sequence:string;
}
interface ContextRow { id:string;status:OrderStatus;payment_state:PaymentState;rider_id:string|null;lat:number|null;lng:number|null;last_seen:Date|null;fresh:boolean|null;distance:number|null;created_at:Date;updated_at:Date;tracking_sequence:string }

export async function readOrderContext(pool:Pool,actor:Principal,id:string):Promise<OrderContext>{
  // A single MVCC statement authorizes the requested order and reads its current facts.
  const result=await pool.query<ContextRow>(`SELECT orders.id,orders.status,orders.payment_state,orders.created_at,orders.updated_at,orders.tracking_sequence::text,
    assignments.rider_id,p.last_seen,p.last_seen>clock_timestamp()-interval '60 seconds' AS fresh,
    ST_Y(p.position::geometry) AS lat,ST_X(p.position::geometry) AS lng,
    CASE WHEN p.last_seen>clock_timestamp()-interval '60 seconds' THEN ST_Distance(p.position,CASE WHEN orders.status='PICKED_UP' THEN orders.delivery_position ELSE restaurant.pickup_position END) END AS distance
    FROM orders LEFT JOIN assignments ON assignments.order_id=orders.id AND assignments.active
    LEFT JOIN rider_positions p ON p.rider_id=assignments.rider_id JOIN actors restaurant ON restaurant.id=orders.restaurant_id
    WHERE orders.id=$1 AND ${orderReadScopeSql} AND EXISTS(SELECT 1 FROM actors viewer WHERE viewer.id=$3 AND viewer.role=$2)`,[id,actor.role,actor.id]);
  const row=result.rows[0];if(!row)throw new ApiError(404,'ORDER_NOT_FOUND','Order not found');
  return {order_id:row.id,status:row.status,payment_status:row.payment_state,rider_id:row.rider_id,
    location:row.lat!==null&&row.lng!==null?{lat:row.lat,lng:row.lng}:null,rider_last_seen:row.last_seen?.toISOString()??null,location_fresh:row.fresh===true,
    eta_seconds:estimateEta(row.status,row.distance),created_at:row.created_at.toISOString(),updated_at:row.updated_at.toISOString(),tracking_sequence:row.tracking_sequence};
}

export function classifyDelay(facts:OrderContext):DelayReason{
  if(facts.status==='DELIVERED'||facts.status==='CANCELLED')return 'NONE';
  if(facts.payment_status==='UNPAID')return 'AWAITING_PAYMENT';
  if(facts.status==='PLACED'||facts.status==='ACCEPTED')return 'RESTAURANT_PENDING';
  if(facts.status==='READY'&&!facts.rider_id)return 'AWAITING_RIDER';
  if(facts.rider_id&&facts.rider_last_seen!==null&&!facts.location_fresh)return 'RIDER_OFFLINE';
  return 'UNKNOWN';
}
