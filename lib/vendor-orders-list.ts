export const ordersListTypes = ["all", "online", "offline"] as const;
export const ordersListFilters = ["all", "rx_pending", "rx_clarification", "rx_approved", "rx_rejected", "packed", "out_for_delivery", "delivered"] as const;
export const ordersListOrderStatuses = ["all", "awaiting_payment", "placed", "confirmed", "accepted", "processing", "completed", "cancelled"] as const;

export type OrdersListQuery = {
  type: typeof ordersListTypes[number];
  filter: typeof ordersListFilters[number];
  orderStatus: typeof ordersListOrderStatuses[number];
  query: string;
  from: string;
  to: string;
  page: number;
  pageSize: number;
  format: "json" | "csv";
};

function oneOf<const Values extends readonly string[]>(value: string | null, values: Values, fallback: Values[number]): Values[number] {
  return values.includes(value ?? "") ? value as Values[number] : fallback;
}

function boundedInteger(value: string | null, fallback: number, minimum: number, maximum: number) {
  if (value === null || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

/** A real calendar date in YYYY-MM-DD form, otherwise empty (filter ignored). */
export function validIsoDate(value: string | null): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? "" : value;
}

export function parseOrdersListQuery(input: URL | URLSearchParams): OrdersListQuery {
  const p = input instanceof URL ? input.searchParams : input;
  let from = validIsoDate(p.get("from"));
  let to = validIsoDate(p.get("to"));
  if (from && to && from > to) [from, to] = [to, from];
  return {
    type: oneOf(p.get("type"), ordersListTypes, "all"),
    filter: oneOf(p.get("filter"), ordersListFilters, "all"),
    orderStatus: oneOf(p.get("orderStatus"), ordersListOrderStatuses, "all"),
    query: (p.get("q") ?? "").trim().replace(/\s+/g, " ").slice(0, 100),
    from,
    to,
    page: boundedInteger(p.get("page"), 1, 1, 100_000),
    pageSize: boundedInteger(p.get("pageSize"), 20, 5, 50),
    format: p.get("format") === "csv" ? "csv" : "json",
  };
}

export const escapeLike = (value: string) => value.replace(/[\\%_]/g, (character) => `\\${character}`);

/** Builds the UNION subquery plus its bound parameters, in textual order. */
export function buildUnifiedOrdersSql(pg: boolean, vendorId: number, branchId: number | null, q: OrdersListQuery, withChips: boolean) {
  const params: Array<string | number> = [];
  const ph = (value: string | number) => { params.push(value); return pg ? `$${params.length}` : "?"; };
  const like = pg ? "ILIKE" : "LIKE";
  // Date filters mean the Indian calendar day, like the sales reports and the dashboard.
  const day = (column: string) => (pg ? `(${column} AT TIME ZONE 'Asia/Kolkata')::date` : `date(${column}, '+330 minutes')`);
  const dateCast = (value: string) => (pg ? `${ph(value)}::date` : ph(value));

  // Parameters are pushed in the same order as the SQL text (online branch first, then offline).
  const chip = q.filter;
  const onlineWhere = [`o.vendor_id = ${ph(vendorId)}`, "o.order_type = 'online'"];
  if (q.query) {
    const pattern = `%${escapeLike(q.query)}%`;
    onlineWhere.push(`(o.order_number ${like} ${ph(pattern)} ESCAPE '\\' OR o.customer_name ${like} ${ph(pattern)} ESCAPE '\\' OR o.customer_phone ${like} ${ph(pattern)} ESCAPE '\\')`);
  }
  if (q.from) onlineWhere.push(`${day("o.created_at")} >= ${dateCast(q.from)}`);
  if (q.to) onlineWhere.push(`${day("o.created_at")} <= ${dateCast(q.to)}`);
  let offlineExcluded = false;
  if (withChips) {
    if (chip === "rx_pending") onlineWhere.push("o.prescription_status = 'pending_review'");
    else if (chip === "rx_clarification") onlineWhere.push("o.prescription_status = 'clarification_required'");
    else if (chip === "rx_approved") onlineWhere.push("o.prescription_status = 'approved'");
    else if (chip === "rx_rejected") onlineWhere.push("o.prescription_status = 'rejected'");
    else if (chip === "packed") onlineWhere.push("o.delivery_status = 'packed'");
    else if (chip === "out_for_delivery") onlineWhere.push("o.delivery_status = 'out_for_delivery'");
    else if (chip === "delivered") onlineWhere.push("o.delivery_status = 'delivered'");
    // Counter sales have no prescription-review or delivery state, so a specific chip excludes them.
    offlineExcluded = chip !== "all";
    if (q.orderStatus !== "all") {
      onlineWhere.push(`o.order_status = ${ph(q.orderStatus)}`);
      if (q.orderStatus !== "completed") offlineExcluded = true;
    }
  }
  // The online SQL text is emitted first, so everything above is already in textual order.
  const onlineSqlWhere = onlineWhere.join(" AND ");

  const offlineWhere = [`s.vendor_id = ${ph(vendorId)}`,
    "EXISTS (SELECT 1 FROM offline_sale_events ev WHERE ev.offline_sale_id = s.id AND ev.event_type = 'completed')"];
  if (branchId !== null) offlineWhere.push(`s.branch_id = ${ph(branchId)}`);
  if (q.query) {
    const pattern = `%${escapeLike(q.query)}%`;
    offlineWhere.push(`(s.sale_number ${like} ${ph(pattern)} ESCAPE '\\' OR s.customer_name ${like} ${ph(pattern)} ESCAPE '\\' OR s.customer_phone ${like} ${ph(pattern)} ESCAPE '\\')`);
  }
  if (q.from) offlineWhere.push(`${day("s.created_at")} >= ${dateCast(q.from)}`);
  if (q.to) offlineWhere.push(`${day("s.created_at")} <= ${dateCast(q.to)}`);
  if (offlineExcluded) offlineWhere.push("1 = 0");

  const sql = `
    SELECT 'online' AS kind, o.id AS id, o.order_number AS number, o.customer_name AS customer_name, o.customer_phone AS customer_phone,
      o.created_at AS created_at, o.total_paise AS total_paise, o.order_status AS order_status, o.delivery_status AS delivery_status,
      o.prescription_status AS prescription_status, CASE WHEN o.prescription_id IS NULL THEN 0 ELSE 1 END AS prescription_docs,
      o.payment_status AS payment_status, o.payment_method AS payment_mode
    FROM orders o WHERE ${onlineSqlWhere}
    UNION ALL
    SELECT 'offline' AS kind, s.id AS id, s.sale_number AS number, s.customer_name AS customer_name, s.customer_phone AS customer_phone,
      s.created_at AS created_at, s.total_paise AS total_paise, 'completed' AS order_status, 'completed' AS delivery_status,
      'not_required' AS prescription_status,
      CASE WHEN s.prescription_id IS NOT NULL OR s.offline_prescription_id IS NOT NULL THEN 1 ELSE 0 END AS prescription_docs,
      'paid' AS payment_status, s.payment_mode AS payment_mode
    FROM offline_sales s WHERE ${offlineWhere.join(" AND ")}`;
  return { sql, params, ph };
}

