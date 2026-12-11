# Delivery Agent API and database wiring

## APIs used by the rider

| Endpoint | File | Service | Reads / writes | Access rule |
|---|---|---|---|---|
| `GET /api/delivery` | `app/api/delivery/route.ts` | inline | `delivery_agents`, `delivery_assignments`, `orders`, `vendors`, `vendor_public_locations` | role delivery; own assignments only |
| `POST /api/delivery` | same | `lib/delivery-location.ts` | `delivery_agents`, `audit_events` | GPS proof: fresh, accurate, not reused, 1 per 15 s |
| `GET /api/orders/[id]/tracking` | `app/api/orders/[id]/tracking/route.ts` | inline | `delivery_events` | assigned rider, owner customer, owner pharmacy, admin |
| `POST /api/orders/[id]/tracking` | same | `lib/order-workflow.ts` | `orders`, `delivery_assignments`, `delivery_events`, `cod_collections`, `tax_invoices`, `ledger_entries`, `audit_events`, `transactional_email_outbox` | assigned rider; next allowed step only |
| `POST /api/documents` (`delivery_proof`) | `app/api/documents/route.ts` | storage | `stored_documents`, `delivery_assignments.proof_document_id` | rider with that active job; one proof |
| `POST /api/documents` (`cod_deposit_proof`) | same | storage | `stored_documents` | rider |
| `GET /api/documents/[id]` | `app/api/documents/[id]/route.ts` | `lib/document-access.ts` | `stored_documents` | owner or allowed party |
| `GET /api/delivery/cod-custody` | `app/api/delivery/cod-custody/route.ts` | `lib/cod-custody.ts` `getDeliveryAgentCodCustodySummary` | `cod_collections`, `cod_remittances`, `cod_discrepancies`, `cod_custody_policies` | own records |
| `POST /api/delivery/cod-remittances` | `app/api/delivery/cod-remittances/route.ts` | `submitCodRemittanceBatch` | `cod_remittances`, `cod_remittance_allocations`, `cod_collections` | own collections; idempotency key |

## APIs in other modules

| Endpoint | Purpose |
|---|---|
| `POST /api/admin/operations` `action: "assign_delivery"` | assign a ready Medby order to an available rider (the only way to assign) |
| `GET /api/admin/operations` | lists orders and riders for the assignment screen |
| `GET /api/admin/cod-custody`, `POST /api/admin/cod-custody` | rider cash overview and limits |
| `GET /api/admin/cod-remittances/[id]`, `POST …/verify`, `…/reject` | check a hand-in |
| `POST /api/admin/cod-discrepancies/[id]/resolve` | settle a shortage |
| `GET /api/admin/reports/home-delivery` | admin report |

## Database relationships

```
account_profiles (role = 'delivery')
  └─1:1 delivery_agents (profile_id unique; availability, last position)
            └─1:n delivery_assignments (order_id → orders, assigned_by, proof_document_id → stored_documents)
orders ─1:n delivery_events (status, actor_profile_id, note, latitude, longitude)
orders ─1:0..1 cod_collections (assignment_id, agent_id, expected, collected, status)
delivery_agents ─1:n cod_remittances ─1:n cod_remittance_allocations → cod_collections
cod_remittances ─ cod_deposit_verifications, cod_discrepancies ─ cod_discrepancy_resolutions
cod_custody_policies (per rider or default)
```

Database rule `delivery_assignment_guard` (`db/pg/0002_triggers.sql`) allows an assignment only when the order is a Medby delivery at `ready_for_pickup`, the rider is active and available or online, and no other open assignment exists. D1 enforces the same in its migrations.

## Status transitions (Medby delivery)

| From | To | Who | Needs |
|---|---|---|---|
| received → accepted → packed → ready for pickup | | pharmacy | prescription approved; online orders paid |
| ready for pickup | assigned | administrator | rider available |
| assigned | picked up | rider | fresh GPS |
| picked up | out for delivery | rider | fresh GPS |
| out for delivery | delivered | rider | fresh GPS; cash confirmation for COD |
| any step before pickup | cancelled | pharmacy or administrator | reason |
| **picked up or out for delivery** | **nothing but delivered** | | no cancel, no failure |

## Wiring problems

| Layer | Problem | Defect |
|---|---|---|
| Service | cancellation does not close the assignment (`tracking/route.ts` updates `delivery_assignments` only for rider actions or an admin "delivered": PostgreSQL line 528, D1 line 1377) | DA-01 |
| API | `GET /api/delivery` hides customer details only when delivered, not when cancelled | DA-01 |
| UI | API fields for phone and location are not shown | DA-07, DA-08 |
| UI | cash panel renders nothing if its API fails (`if (!data) return null`) | DA-13 |
| Service | verification of hand-ins requires the ledger to be on (`assertPlatformGlActive`) | DA-04 |
| Missing | no endpoint creates a rider, reassigns a job or records a failure | DA-03, DA-05, DA-06 |
