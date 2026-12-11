import type { DbClient } from "../../../../db/client";
import { withDomainDb } from "../../../../db/runtime";
import { requireAdminProfile } from "../../../../lib/admin-access";
import { appendAuditEvent, appendAuditEventInTransaction } from "../../../../lib/audit";
import { CategoryGovernanceError, saveProductCategory } from "../../../../lib/category-governance";
import { errorResponse } from "../../../../lib/auth-server";
import { postAdminExpense } from "../../../../lib/admin-expense";
import { getAdminCodCustodyOverview, getCodCustodyPolicy } from "../../../../lib/cod-custody";
import { GlDomainError } from "../../../../lib/gl-shared";
import { getRuntimeEnv } from "../../../../lib/runtime-env";

function isPgClient(db: D1Database | DbClient): db is DbClient {
  return "engine" in db && db.engine === "postgres";
}

export async function GET(request: Request) {
  try {
    await requireAdminProfile(request);
    return await withDomainDb(async (conn) => {
      const runtime=getRuntimeEnv();
      const eInvoiceReady = Boolean(runtime.EINVOICE_API_URL && runtime.EINVOICE_API_KEY);
      if (isPgClient(conn)) {
        return conn.transaction(async (tx) => {
          const [summary, categories, stores, stock, sales, expenses, ledger, deliveries, deliveryAgents, governance, codOverview] = await Promise.all([
            tx.queryOne<Record<string, unknown>>(
              `
                SELECT
                  (SELECT COUNT(*)::int FROM vendors) AS vendors,
                  (SELECT COUNT(*)::int FROM vendors WHERE compliance_status = 'verified') AS "verifiedVendors",
                  (SELECT COUNT(*)::int FROM products WHERE active = TRUE) AS products,
                  (SELECT COUNT(*)::int FROM orders) AS orders,
                  (SELECT COALESCE(SUM(total_paise), 0)::bigint FROM orders WHERE order_status = 'completed') AS "onlineSalesPaise",
                  (SELECT COALESCE(SUM(total_paise), 0)::bigint FROM offline_sales) AS "offlineSalesPaise",
                  (SELECT COALESCE(SUM(amount_paise), 0)::bigint FROM expenses) AS "expensesPaise",
                  (SELECT COUNT(*)::int FROM delivery_assignments WHERE status NOT IN ('delivered', 'cancelled')) AS "activeDeliveries"
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT category.id, category.name, category.status,
                  (SELECT COUNT(*)::int FROM products product
                    WHERE COALESCE(product.display_category_id, product.category_id) = category.id) AS "productCount"
                FROM categories category ORDER BY lower(category.name), category.id
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT v.id, v.business_name AS "businessName", v.owner_name AS "ownerName",
                  v.approval_status AS "approvalStatus", v.compliance_status AS "complianceStatus",
                  v.home_delivery AS "homeDelivery"
                FROM vendors v ORDER BY v.id DESC LIMIT 250
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT p.name AS "productName", p.manufacturer,
                  SUM(i.quantity)::bigint AS quantity, SUM(i.reserved_quantity)::bigint AS "reservedQuantity",
                  COUNT(DISTINCT i.vendor_id)::int AS stores, MIN(i.expiry_date::text) AS "nearestExpiry"
                FROM pharmacy_inventory i
                JOIN products p ON p.id = i.product_id
                WHERE i.active = TRUE
                GROUP BY p.id, p.name, p.manufacturer
                ORDER BY quantity ASC, p.name
                LIMIT 250
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS "saleDate",
                  'online' AS channel, COUNT(*)::int AS transactions, SUM(total_paise)::bigint AS "totalPaise"
                FROM orders GROUP BY 1
                UNION ALL
                SELECT to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD'),
                  'offline', COUNT(*)::int, SUM(total_paise)::bigint
                FROM offline_sales GROUP BY 1
                ORDER BY "saleDate" DESC
                LIMIT 120
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT e.id, e.purpose, e.expense_head AS "expenseHead", e.amount_paise AS "amountPaise",
                  e.expense_date::text AS "expenseDate", e.payment_mode AS "paymentMode",
                  e.reference_number AS "referenceNumber", v.business_name AS "businessName"
                FROM expenses e
                LEFT JOIN vendors v ON v.id = e.vendor_id
                ORDER BY e.expense_date DESC, e.id DESC
                LIMIT 100
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT l.id, l.account_code AS "accountCode", l.entry_date::text AS "entryDate",
                  l.description, l.debit_paise AS "debitPaise", l.credit_paise AS "creditPaise",
                  l.reference_type AS "referenceType", v.business_name AS "businessName"
                FROM ledger_entries l
                LEFT JOIN vendors v ON v.id = l.vendor_id
                ORDER BY l.entry_date DESC, l.id DESC
                LIMIT 200
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT o.id AS "orderId", o.order_number AS "orderNumber", o.customer_name AS "customerName",
                  o.delivery_method AS "deliveryMethod", o.delivery_status AS "deliveryStatus",
                  o.created_at::text AS "createdAt", v.business_name AS "businessName",
                  agent.name AS "agentName", a.status AS "assignmentStatus",
                  a.assigned_at::text AS "assignedAt", a.delivered_at::text AS "deliveredAt"
                FROM orders o
                JOIN vendors v ON v.id = o.vendor_id
                LEFT JOIN delivery_assignments a ON a.id = (
                  SELECT latest.id FROM delivery_assignments latest
                  WHERE latest.order_id = o.id AND latest.status <> 'cancelled'
                  ORDER BY latest.id DESC LIMIT 1
                )
                LEFT JOIN delivery_agents da ON da.id = a.agent_id
                LEFT JOIN account_profiles agent ON agent.id = da.profile_id
                WHERE o.delivery_method <> 'pickup'
                ORDER BY o.id DESC
                LIMIT 150
              `,
            ),
            tx.query<Record<string, unknown>>(
              `
                SELECT da.id, profile.name, da.vehicle_type AS "vehicleType", da.vehicle_number AS "vehicleNumber",
                  da.availability_status AS "availabilityStatus",
                  (SELECT COUNT(*)::int FROM delivery_assignments a
                    WHERE a.agent_id = da.id AND a.status NOT IN ('delivered', 'cancelled')) AS "activeAssignments"
                FROM delivery_agents da
                JOIN account_profiles profile ON profile.id = da.profile_id
                WHERE profile.status = 'active'
                ORDER BY CASE da.availability_status WHEN 'available' THEN 1 WHEN 'online' THEN 2 ELSE 3 END, profile.name
              `,
            ),
            tx.queryOne<Record<string, unknown>>(
              `
                SELECT
                  (SELECT COUNT(*)::int FROM data_consents) AS "consentEvents",
                  (SELECT COUNT(*)::int FROM audit_events) AS "auditEvents",
                  (SELECT COUNT(*)::int FROM retention_policies) AS "retentionPolicies",
                  (SELECT COUNT(*)::int FROM breach_incidents WHERE closed_at IS NULL) AS "openBreaches",
                  (SELECT COUNT(*)::int FROM backup_runs WHERE verification_status = 'verified') AS "verifiedBackups",
                  (SELECT COUNT(*)::int FROM tax_invoices WHERE irn <> '') AS "irnInvoices",
                  (SELECT COUNT(*)::int FROM tax_invoices) AS "taxInvoices"
              `,
            ),
            getAdminCodCustodyOverview(tx),
          ]);

          const riderMap = new Map(codOverview.riders.map((r) => [r.agentId, r]));
          const enrichedAgents = deliveryAgents.rows.map((agent) => {
            const metrics = riderMap.get(Number(agent.id));
            return {
              ...agent,
              id: Number(agent.id),
              unremittedCashPaise: metrics?.unremittedCashPaise ?? 0,
              oldestUnremittedAgeHours: metrics?.oldestUnremittedAgeHours ?? 0,
              maxCodCustodyPaise: metrics?.maxCodCustodyPaise ?? codOverview.defaultPolicy.maxCodCustodyPaise,
              maxRemittanceAgeHours: metrics?.maxRemittanceAgeHours ?? codOverview.defaultPolicy.maxRemittanceAgeHours,
              custodyLimitBreached: metrics?.custodyLimitBreached ?? false,
              remittanceSlaBreached: metrics?.remittanceSlaBreached ?? false,
            };
          });

          return Response.json(
            {
              summary: summary
                ? {
                    ...summary,
                    onlineSalesPaise: Number(summary.onlineSalesPaise),
                    offlineSalesPaise: Number(summary.offlineSalesPaise),
                    expensesPaise: Number(summary.expensesPaise),
                  }
                : null,
              categories: categories.rows.map((row) => ({ ...row, id: Number(row.id) })),
              stores: stores.rows.map((row) => ({ ...row, id: Number(row.id) })),
              stock: stock.rows.map((row) => ({
                ...row,
                quantity: Number(row.quantity),
                reservedQuantity: Number(row.reservedQuantity),
              })),
              sales: sales.rows.map((row) => ({ ...row, totalPaise: Number(row.totalPaise) })),
              expenses: expenses.rows.map((row) => ({ ...row, id: Number(row.id), amountPaise: Number(row.amountPaise) })),
              ledger: ledger.rows.map((row) => ({
                ...row,
                id: Number(row.id),
                debitPaise: Number(row.debitPaise),
                creditPaise: Number(row.creditPaise),
              })),
              deliveries: deliveries.rows.map((row) => ({ ...row, orderId: Number(row.orderId) })),
              deliveryAgents: enrichedAgents,
              governance,
              eInvoice: {
                ready: eInvoiceReady,
                message: eInvoiceReady ? "Government e-invoice connector configured" : "Awaiting authorized GST e-invoice provider credentials",
              },
            },
            { headers: { "Cache-Control": "private, no-store" } },
          );
        }, { isolationLevel: "repeatable_read", readOnly: true });
      }

      const db = conn as D1Database;
      const [summary,categories,stores,stock,sales,expenses,ledger,deliveries,deliveryAgents,governance] = await Promise.all([
        db.prepare(`SELECT
          (SELECT COUNT(*) FROM vendors) AS vendors,
          (SELECT COUNT(*) FROM vendors WHERE compliance_status='verified') AS verifiedVendors,
          (SELECT COUNT(*) FROM products WHERE active=1) AS products,
          (SELECT COUNT(*) FROM orders) AS orders,
          (SELECT COALESCE(SUM(total_paise),0) FROM orders WHERE order_status='completed') AS onlineSalesPaise,
          (SELECT COALESCE(SUM(total_paise),0) FROM offline_sales) AS offlineSalesPaise,
          (SELECT COALESCE(SUM(amount_paise),0) FROM expenses) AS expensesPaise,
          (SELECT COUNT(*) FROM delivery_assignments WHERE status NOT IN ('delivered','cancelled')) AS activeDeliveries`).first(),
        db.prepare(`SELECT category.id,category.name,category.status,
          (SELECT COUNT(*) FROM products product
            WHERE COALESCE(product.display_category_id,product.category_id)=category.id) AS productCount
          FROM categories category ORDER BY lower(category.name),category.id`).all(),
        db.prepare(`SELECT v.id,v.business_name AS businessName,v.owner_name AS ownerName,
          v.approval_status AS approvalStatus,v.compliance_status AS complianceStatus,v.home_delivery AS homeDelivery
          FROM vendors v ORDER BY v.id DESC LIMIT 250`).all(),
        db.prepare(`SELECT p.name AS productName,p.manufacturer,SUM(i.quantity) AS quantity,SUM(i.reserved_quantity) AS reservedQuantity,COUNT(DISTINCT i.vendor_id) AS stores,MIN(i.expiry_date) AS nearestExpiry FROM pharmacy_inventory i JOIN products p ON p.id=i.product_id WHERE i.active=1 GROUP BY p.id,p.name,p.manufacturer ORDER BY quantity ASC,p.name LIMIT 250`).all(),
        db.prepare(`SELECT date(created_at) AS saleDate,'online' AS channel,COUNT(*) AS transactions,SUM(total_paise) AS totalPaise FROM orders GROUP BY date(created_at) UNION ALL SELECT date(created_at),'offline',COUNT(*),SUM(total_paise) FROM offline_sales GROUP BY date(created_at) ORDER BY saleDate DESC LIMIT 120`).all(),
        db.prepare(`SELECT e.id,e.purpose,e.expense_head AS expenseHead,e.amount_paise AS amountPaise,e.expense_date AS expenseDate,e.payment_mode AS paymentMode,e.reference_number AS referenceNumber,v.business_name AS businessName FROM expenses e LEFT JOIN vendors v ON v.id=e.vendor_id ORDER BY e.expense_date DESC,e.id DESC LIMIT 100`).all(),
        db.prepare(`SELECT l.id,l.account_code AS accountCode,l.entry_date AS entryDate,l.description,l.debit_paise AS debitPaise,l.credit_paise AS creditPaise,l.reference_type AS referenceType,v.business_name AS businessName FROM ledger_entries l LEFT JOIN vendors v ON v.id=l.vendor_id ORDER BY l.entry_date DESC,l.id DESC LIMIT 200`).all(),
        db.prepare(`SELECT o.id AS orderId,o.order_number AS orderNumber,o.customer_name AS customerName,
          o.delivery_method AS deliveryMethod,o.delivery_status AS deliveryStatus,o.created_at AS createdAt,
          v.business_name AS businessName,agent.name AS agentName,a.status AS assignmentStatus,
          a.assigned_at AS assignedAt,a.delivered_at AS deliveredAt FROM orders o JOIN vendors v ON v.id=o.vendor_id
          LEFT JOIN delivery_assignments a ON a.id=(SELECT id FROM delivery_assignments latest
            WHERE latest.order_id=o.id AND latest.status<>'cancelled' ORDER BY latest.id DESC LIMIT 1)
          LEFT JOIN delivery_agents da ON da.id=a.agent_id LEFT JOIN account_profiles agent ON agent.id=da.profile_id
          WHERE o.delivery_method<>'pickup' ORDER BY o.id DESC LIMIT 150`).all(),
        db.prepare(`SELECT da.id,profile.name,da.vehicle_type AS vehicleType,da.vehicle_number AS vehicleNumber,
          da.availability_status AS availabilityStatus,
          (SELECT COUNT(*) FROM delivery_assignments a WHERE a.agent_id=da.id AND a.status NOT IN ('delivered','cancelled')) AS activeAssignments
          FROM delivery_agents da JOIN account_profiles profile ON profile.id=da.profile_id
          WHERE profile.status='active' ORDER BY CASE da.availability_status WHEN 'available' THEN 1 WHEN 'online' THEN 2 ELSE 3 END,profile.name`).all(),
        db.prepare(`SELECT
          (SELECT COUNT(*) FROM data_consents) AS consentEvents,
          (SELECT COUNT(*) FROM audit_events) AS auditEvents,
          (SELECT COUNT(*) FROM retention_policies) AS retentionPolicies,
          (SELECT COUNT(*) FROM breach_incidents WHERE closed_at IS NULL) AS openBreaches,
          (SELECT COUNT(*) FROM backup_runs WHERE verification_status='verified') AS verifiedBackups,
          (SELECT COUNT(*) FROM tax_invoices WHERE irn<>'') AS irnInvoices,
          (SELECT COUNT(*) FROM tax_invoices) AS taxInvoices`).first(),
      ]);
      let enrichedAgents = (deliveryAgents.results ?? []) as Array<Record<string, unknown>>;
      try {
        const codOverview = await getAdminCodCustodyOverview(db);
        const riderMap = new Map(codOverview.riders.map((r) => [r.agentId, r]));
        enrichedAgents = enrichedAgents.map((agent) => {
          const metrics = riderMap.get(Number(agent.id));
          return {
            ...agent,
            unremittedCashPaise: metrics?.unremittedCashPaise ?? 0,
            oldestUnremittedAgeHours: metrics?.oldestUnremittedAgeHours ?? 0,
            maxCodCustodyPaise: metrics?.maxCodCustodyPaise ?? codOverview.defaultPolicy.maxCodCustodyPaise,
            maxRemittanceAgeHours: metrics?.maxRemittanceAgeHours ?? codOverview.defaultPolicy.maxRemittanceAgeHours,
            custodyLimitBreached: metrics?.custodyLimitBreached ?? false,
            remittanceSlaBreached: metrics?.remittanceSlaBreached ?? false,
          };
        });
      } catch (err) {
        if (!(err instanceof Error && /no such table/i.test(err.message))) throw err;
      }
      return Response.json({summary,categories:categories.results,stores:stores.results,stock:stock.results,sales:sales.results,expenses:expenses.results,ledger:ledger.results,deliveries:deliveries.results,deliveryAgents:enrichedAgents,governance,eInvoice:{ready:eInvoiceReady,message:eInvoiceReady?"Government e-invoice connector configured":"Awaiting authorized GST e-invoice provider credentials"}}, { headers: { "Cache-Control": "private, no-store" } });
    });
  } catch(error){return errorResponse(error);}
}

const NOT_MOVABLE = "This delivery can only be moved before the rider picks it up. Afterwards, the rider uses \"Couldn't deliver\".";

export async function POST(request: Request){
  try{
    const profile=await requireAdminProfile(request); const body=await request.json() as Record<string,unknown>; const action=String(body.action??"");
    return await withDomainDb(async (conn) => {
      if (isPgClient(conn)) {
        const requestId = request.headers.get("cf-ray") ?? "";
        if (action === "category") {
          const name = String(body.name ?? "").trim().slice(0, 100);
          const status = String(body.status ?? "active");
          const id = Number(body.id || 0);
          if (!name || !["active", "inactive"].includes(status)) {
            return Response.json({ error: "Category name and status are required" }, { status: 400 });
          }
          const saved = await saveProductCategory({
            db: conn,
            id: id || undefined,
            name,
            status: status as "active" | "inactive",
            actorProfileId: profile.id,
            requestId,
          });
          return Response.json({ updated: true, id: saved.id }, { status: saved.created ? 201 : 200 });
        }
        if (action === "expense") {
          const purpose = String(body.purpose ?? "").trim().slice(0, 200);
          const expenseHead = String(body.expenseHead ?? "").trim().slice(0, 100);
          const paymentMode = String(body.paymentMode ?? "").trim().slice(0, 50);
          const reference = String(body.referenceNumber ?? "").trim().slice(0, 100);
          const amountPaise = Math.round(Number(body.amount) * 100);
          const expenseDate = String(body.expenseDate ?? "");
          const vendorId = body.vendorId ? Number(body.vendorId) : null;
          if (!purpose || !expenseHead || !paymentMode || !Number.isInteger(amountPaise) || amountPaise < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) {
            return Response.json({ error: "Complete all expense fields with a positive amount" }, { status: 400 });
          }
          const { expenseId } = await postAdminExpense({
            db: conn,
            vendorId,
            purpose,
            expenseHead,
            amountPaise,
            expenseDate,
            paymentMode,
            referenceNumber: reference,
            actorProfileId: profile.id,
            requestId,
          });
          return Response.json({ created: true, expenseId }, { status: 201 });
        }
        if (action === "retention_policy") {
          const recordType = String(body.recordType ?? "").trim().slice(0, 100);
          const legalBasis = String(body.legalBasis ?? "").trim().slice(0, 300);
          const disposalMethod = String(body.disposalMethod ?? "").trim().slice(0, 150);
          const activeFrom = String(body.activeFrom ?? "");
          const months = Number(body.retentionMonths);
          if (!recordType || !legalBasis || !disposalMethod || !Number.isInteger(months) || months < 1 || months > 240 || !/^\d{4}-\d{2}-\d{2}$/.test(activeFrom)) {
            return Response.json({ error: "Retention policy details are invalid" }, { status: 400 });
          }
          await conn.transaction(async (tx) => {
            await tx.execute(
              `INSERT INTO retention_policies (record_type, retention_months, legal_basis, disposal_method, active_from) VALUES ($1, $2, $3, $4, $5::date)`,
              [recordType, months, legalBasis, disposalMethod, activeFrom],
            );
            await appendAuditEventInTransaction(tx, {
              actorProfileId: profile.id,
              action: "retention_policy.created",
              entityType: "retention_policy",
              entityId: recordType,
              after: { months, legalBasis, disposalMethod, activeFrom },
              requestId,
            });
          });
          return Response.json({ created: true }, { status: 201 });
        }
        if (action === "assign_delivery") {
          const orderId = Number(body.orderId);
          const agentId = Number(body.agentId);
          const actorId = profile.id;
          // Moving a delivery is only for an order a rider has been given but not yet picked up.
          const moving = body.reassign === true;
          if (!Number.isInteger(orderId) || !Number.isInteger(agentId)) {
            return Response.json({ error: "Order and delivery agent are required" }, { status: 400 });
          }
          try {
            return await conn.transaction(async (tx) => {
              const order = await tx.queryOne<{ id: number; vendorId: number; deliveryMethod: string; deliveryStatus: string; orderStatus: string }>(
                `SELECT id, vendor_id AS "vendorId", delivery_method AS "deliveryMethod", delivery_status AS "deliveryStatus", order_status AS "orderStatus" FROM orders WHERE id = $1 FOR UPDATE`,
                [orderId],
              );
              const agent = await tx.queryOne<{ id: number; availabilityStatus: string; status: string }>(
                `
                  SELECT da.id, da.availability_status AS "availabilityStatus", profile.status
                  FROM delivery_agents da
                  JOIN account_profiles profile ON profile.id = da.profile_id
                  WHERE da.id = $1
                  FOR UPDATE OF da
                `,
                [agentId],
              );
              if (!order || order.deliveryMethod !== "urmed" || order.deliveryStatus !== (moving ? "assigned" : "ready_for_pickup") || ["completed", "cancelled"].includes(order.orderStatus)) {
                return Response.json({ error: moving ? NOT_MOVABLE : "Only ready-for-pickup Medby orders can be assigned" }, { status: 409 });
              }
              if (moving && await tx.queryOne("SELECT id FROM delivery_assignments WHERE order_id = $1 AND agent_id = $2 AND status <> 'cancelled'", [orderId, agentId])) {
                return Response.json({ error: "This rider already has the delivery" }, { status: 409 });
              }
              if (!agent || agent.status !== "active" || !["available", "online"].includes(agent.availabilityStatus)) {
                return Response.json({ error: "Delivery agent is unavailable" }, { status: 409 });
              }

              const policy = await getCodCustodyPolicy(tx, agentId);
              if (policy.autoBlockDispatch) {
                const overview = await getAdminCodCustodyOverview(tx, { agentId });
                const metrics = overview.riders[0];
                if (metrics && (metrics.custodyLimitBreached || metrics.remittanceSlaBreached)) {
                  return Response.json(
                    { error: "Delivery agent has exceeded configured COD custody cap or remittance SLA and auto-block is enabled" },
                    { status: 409 },
                  );
                }
              }

              await tx.execute(
                `UPDATE delivery_assignments SET status = 'cancelled' WHERE order_id = $1 AND status NOT IN ('delivered', 'cancelled')`,
                [orderId],
              );
              if (moving) {
                await tx.execute("UPDATE orders SET delivery_status = 'ready_for_pickup' WHERE id = $1 AND delivery_status = 'assigned'", [orderId]);
              }
              await tx.execute(
                `INSERT INTO delivery_assignments (order_id, agent_id, assigned_by_profile_id, status) VALUES ($1, $2, $3, 'assigned')`,
                [orderId, agentId, actorId],
              );
              await tx.execute(
                `
                  UPDATE orders
                  SET delivery_status = 'assigned', order_status = 'processing', updated_at = CURRENT_TIMESTAMP
                  WHERE id = $1 AND delivery_method = 'urmed' AND delivery_status = 'ready_for_pickup' AND order_status NOT IN ('completed', 'cancelled')
                `,
                [orderId],
              );
              await tx.execute(
                "INSERT INTO delivery_events (order_id, status, actor_profile_id, note) VALUES ($1, 'assigned', $2, $3)",
                [orderId, actorId, moving ? "Delivery moved to another rider" : "Medby delivery agent assigned"],
              );
              await appendAuditEventInTransaction(tx, {
                vendorId: Number(order.vendorId),
                actorProfileId: actorId,
                action: moving ? "delivery.reassigned" : "delivery.assigned",
                entityType: "order",
                entityId: orderId,
                before: { deliveryStatus: order.deliveryStatus },
                after: { deliveryStatus: "assigned", agentId },
                requestId,
              });
              return Response.json({ assigned: true });
            });
          } catch (error) {
            if (/delivery_assignment_invalid/i.test(error instanceof Error ? error.message : "")) {
              return Response.json({ error: "Order or rider availability changed. Refresh dispatch and retry." }, { status: 409 });
            }
            throw error;
          }
        }
        if (action === "unassign_delivery") {
          const orderId = Number(body.orderId);
          if (!Number.isInteger(orderId)) return Response.json({ error: "Order is required" }, { status: 400 });
          return conn.transaction(async (tx) => {
            const order = await tx.queryOne<{ vendorId: number }>(
              `SELECT vendor_id AS "vendorId" FROM orders WHERE id = $1 AND delivery_method = 'urmed' AND delivery_status = 'assigned' AND order_status NOT IN ('completed', 'cancelled') FOR UPDATE`,
              [orderId],
            );
            if (!order) return Response.json({ error: NOT_MOVABLE }, { status: 409 });
            await tx.execute("UPDATE delivery_assignments SET status = 'cancelled' WHERE order_id = $1 AND status NOT IN ('delivered', 'cancelled')", [orderId]);
            await tx.execute("UPDATE orders SET delivery_status = 'ready_for_pickup', updated_at = CURRENT_TIMESTAMP WHERE id = $1", [orderId]);
            await tx.execute("INSERT INTO delivery_events (order_id, status, actor_profile_id, note) VALUES ($1, 'ready_for_pickup', $2, 'Rider removed from this delivery')", [orderId, profile.id]);
            await appendAuditEventInTransaction(tx, { vendorId: Number(order.vendorId), actorProfileId: profile.id, action: "delivery.unassigned", entityType: "order", entityId: orderId, requestId });
            return Response.json({ unassigned: true });
          });
        }
        return Response.json({ error: "Admin operation is invalid" }, { status: 400 });
      }

      const db = conn as D1Database;
      if(action==="category"){
        const name=String(body.name??"").trim().slice(0,100); const status=String(body.status??"active"); const id=Number(body.id||0);
        if(!name||!["active","inactive"].includes(status)) return Response.json({error:"Category name and status are required"},{status:400});
        const saved=await saveProductCategory({db,id:id||undefined,name,status:status as "active"|"inactive",
          actorProfileId:profile.id,requestId:request.headers.get("cf-ray")??""});
        return Response.json({updated:true,id:saved.id},{status:saved.created?201:200});
      }
      if(action==="expense"){
        const purpose=String(body.purpose??"").trim().slice(0,200), expenseHead=String(body.expenseHead??"").trim().slice(0,100), paymentMode=String(body.paymentMode??"").trim().slice(0,50), reference=String(body.referenceNumber??"").trim().slice(0,100);
        const amountPaise=Math.round(Number(body.amount)*100), expenseDate=String(body.expenseDate??""); const vendorId=body.vendorId?Number(body.vendorId):null;
        const actorId=profile.id;
        if(!purpose||!expenseHead||!paymentMode||!Number.isInteger(amountPaise)||amountPaise<1||!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) return Response.json({error:"Complete all expense fields with a positive amount"},{status:400});
        const { expenseId }=await postAdminExpense({db,vendorId,purpose,expenseHead,amountPaise,expenseDate,paymentMode,referenceNumber:reference,actorProfileId:actorId,requestId:request.headers.get("cf-ray")??""});
        return Response.json({created:true,expenseId},{status:201});
      }
      if(action==="retention_policy"){
        const recordType=String(body.recordType??"").trim().slice(0,100), legalBasis=String(body.legalBasis??"").trim().slice(0,300), disposalMethod=String(body.disposalMethod??"").trim().slice(0,150), activeFrom=String(body.activeFrom??""); const months=Number(body.retentionMonths);
        if(!recordType||!legalBasis||!disposalMethod||!Number.isInteger(months)||months<1||months>240||!/^\d{4}-\d{2}-\d{2}$/.test(activeFrom)) return Response.json({error:"Retention policy details are invalid"},{status:400});
        await db.prepare(`INSERT INTO retention_policies (record_type,retention_months,legal_basis,disposal_method,active_from) VALUES (?,?,?,?,?)`).bind(recordType,months,legalBasis,disposalMethod,activeFrom).run();
        await appendAuditEvent({actorProfileId:profile.id,action:"retention_policy.created",entityType:"retention_policy",entityId:recordType,after:{months,legalBasis,disposalMethod,activeFrom},requestId:request.headers.get("cf-ray")??""});
        return Response.json({created:true},{status:201});
      }
      if(action==="assign_delivery"){
        const orderId=Number(body.orderId),agentId=Number(body.agentId);
        const actorId=profile.id;
        const moving=body.reassign===true;
        if(!Number.isInteger(orderId)||!Number.isInteger(agentId))return Response.json({error:"Order and delivery agent are required"},{status:400});
        const order=await db.prepare(`SELECT id,vendor_id AS vendorId,delivery_method AS deliveryMethod,delivery_status AS deliveryStatus,order_status AS orderStatus FROM orders WHERE id=?`).bind(orderId).first<{id:number;vendorId:number;deliveryMethod:string;deliveryStatus:string;orderStatus:string}>();
        const agent=await db.prepare(`SELECT da.id,da.availability_status AS availabilityStatus,profile.status FROM delivery_agents da JOIN account_profiles profile ON profile.id=da.profile_id WHERE da.id=?`).bind(agentId).first<{id:number;availabilityStatus:string;status:string}>();
        if(!order||order.deliveryMethod!=="urmed"||order.deliveryStatus!==(moving?"assigned":"ready_for_pickup")||["completed","cancelled"].includes(order.orderStatus))return Response.json({error:moving?NOT_MOVABLE:"Only ready-for-pickup Medby orders can be assigned"},{status:409});
        if(moving&&await db.prepare("SELECT id FROM delivery_assignments WHERE order_id=? AND agent_id=? AND status<>'cancelled'").bind(orderId,agentId).first())return Response.json({error:"This rider already has the delivery"},{status:409});
        if(!agent||agent.status!=="active"||!["available","online"].includes(agent.availabilityStatus))return Response.json({error:"Delivery agent is unavailable"},{status:409});
        try {
          const policy = await getCodCustodyPolicy(db, agentId);
          if (policy.autoBlockDispatch) {
            const overview = await getAdminCodCustodyOverview(db, { agentId });
            const metrics = overview.riders[0];
            if (metrics && (metrics.custodyLimitBreached || metrics.remittanceSlaBreached)) {
              return Response.json({ error: "Delivery agent has exceeded configured COD custody cap or remittance SLA and auto-block is enabled" }, { status: 409 });
            }
          }
        } catch (err) {
          if (!(err instanceof Error && /no such table/i.test(err.message))) throw err;
        }
        try {
          await db.batch([
            db.prepare(`UPDATE delivery_assignments SET status='cancelled' WHERE order_id=? AND status NOT IN ('delivered','cancelled')`).bind(orderId),
            // If the rider picked it up meanwhile, this changes nothing and the insert below is refused, undoing the whole batch.
            ...(moving?[db.prepare("UPDATE orders SET delivery_status='ready_for_pickup' WHERE id=? AND delivery_status='assigned'").bind(orderId)]:[]),
            db.prepare(`INSERT INTO delivery_assignments (order_id,agent_id,assigned_by_profile_id,status) VALUES (?,?,?,'assigned')`).bind(orderId,agentId,actorId),
            db.prepare(`UPDATE orders SET delivery_status='assigned',order_status='processing',updated_at=CURRENT_TIMESTAMP WHERE id=? AND delivery_method='urmed' AND delivery_status='ready_for_pickup' AND order_status NOT IN ('completed','cancelled')`).bind(orderId),
            db.prepare("INSERT INTO delivery_events (order_id,status,actor_profile_id,note) VALUES (?,'assigned',?,?)").bind(orderId,actorId,moving?"Delivery moved to another rider":"Medby delivery agent assigned"),
          ]);
        } catch (error) {
          if (/delivery_assignment_invalid/i.test(error instanceof Error ? error.message : "")) return Response.json({error:"Order or rider availability changed. Refresh dispatch and retry."},{status:409});
          throw error;
        }
        await appendAuditEvent({vendorId:order.vendorId,actorProfileId:actorId,action:moving?"delivery.reassigned":"delivery.assigned",entityType:"order",entityId:orderId,before:{deliveryStatus:order.deliveryStatus},after:{deliveryStatus:"assigned",agentId},requestId:request.headers.get("cf-ray")??""});
        return Response.json({assigned:true});
      }
      if(action==="unassign_delivery"){
        const orderId=Number(body.orderId);
        if(!Number.isInteger(orderId))return Response.json({error:"Order is required"},{status:400});
        const waiting="delivery_method='urmed' AND delivery_status='assigned' AND order_status NOT IN ('completed','cancelled')";
        const order=await db.prepare(`SELECT vendor_id AS vendorId FROM orders WHERE id=? AND ${waiting}`).bind(orderId).first<{vendorId:number}>();
        if(!order)return Response.json({error:NOT_MOVABLE},{status:409});
        const stillWaiting=`EXISTS (SELECT 1 FROM orders WHERE id=? AND ${waiting})`;
        await db.batch([
          db.prepare(`UPDATE delivery_assignments SET status='cancelled' WHERE order_id=? AND status NOT IN ('delivered','cancelled') AND ${stillWaiting}`).bind(orderId,orderId),
          db.prepare(`INSERT INTO delivery_events (order_id,status,actor_profile_id,note) SELECT ?,'ready_for_pickup',?,'Rider removed from this delivery' WHERE ${stillWaiting}`).bind(orderId,profile.id,orderId),
          db.prepare(`UPDATE orders SET delivery_status='ready_for_pickup',updated_at=CURRENT_TIMESTAMP WHERE id=? AND ${waiting}`).bind(orderId),
        ]);
        await appendAuditEvent({vendorId:order.vendorId,actorProfileId:profile.id,action:"delivery.unassigned",entityType:"order",entityId:orderId,requestId:request.headers.get("cf-ray")??""});
        return Response.json({unassigned:true});
      }
      return Response.json({error:"Admin operation is invalid"},{status:400});
    });
  }catch(error){if(error instanceof CategoryGovernanceError)return Response.json({error:error.message},{status:error.status});if(error instanceof GlDomainError)return Response.json({error:error.message,code:error.code},{status:error.status});return errorResponse(error);}
}
