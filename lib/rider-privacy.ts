/**
 * What a delivery rider may read from the shared order APIs. Other roles are not affected.
 * `GET /api/delivery` applies the same rule in its own query.
 */

/** A rider does not need to know who placed or changed an order on the customer's side. */
export function riderSafeEvent<Event extends object>(event: Event): Event {
  const actor = event as { actorRole?: unknown };
  return actor.actorRole === "customer" ? { ...event, actorName: "Customer" } : event;
}

/** Once an order is delivered, or the delivery has failed, the rider no longer needs the customer's name, address or what they bought. */
export function riderSafeOrder<Order extends { deliveryStatus: string; trackingEvents: object[] }>(order: Order): Order {
  return {
    ...order,
    ...(["delivered", "delivery_failed"].includes(order.deliveryStatus) ? { customerName: "", deliveryAddress: "", items: "" } : {}),
    trackingEvents: order.trackingEvents.map(riderSafeEvent),
  };
}
