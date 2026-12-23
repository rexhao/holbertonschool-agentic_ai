# MegaShop-B2B: Technical Architecture

Date: 2026-12-23. Status: Proposed. Storage choices are justified in [ADR-001-databases.md](ADR-001-databases.md).

## 1. Summary

The cart has its own service and its own store, so it keeps working when the Main Database is down. Checkout saves the order and returns at once; a background worker then calls the slow bank. Every business change and its audit event are saved together, then copied to write-once storage that administrators cannot alter during the retention period.

The main cost is eventual consistency: cart prices can be briefly stale, payment results arrive after checkout, and audit events reach the archive seconds after the action.

The design uses one AWS region across three availability zones (A-001). Non-storage choices are below.

| Component | Choice | Alternative rejected, and why |
|---|---|---|
| Load Balancer | Application Load Balancer | API Gateway: its extra per-request features are not needed here |
| Services and workers | Containers on ECS Fargate | Lambda: cold starts put the 50 ms target at risk. Kubernetes: more to operate, with no constraint that needs it |
| Payment Queue | Amazon SQS with a dead-letter queue | Kafka: replay and ordering are not needed. Main Database as queue: a growing bank backlog would compete with checkout |

## 2. Constraint traceability

| ID | Constraint | Design response | Mechanism |
|---|---|---|---|
| C-1 | 50,000 concurrent users at peak | Scale each service separately | Stateless containers behind the Load Balancer; partitioned Cart Store; capacity raised before known peaks |
| C-2 | Cart latency < 50 ms | Short path with one storage dependency | Cart Service calls only the Cart Store; tokens are checked locally; no call to the bank, archive or Main Database |
| C-3 | Cart available when the main database is down | Separate system of record for carts | Cart Store holds carts and a Price Snapshot, refreshed asynchronously |
| C-4 | Complete, immutable history of all actions | Capture each event with its change, then lock it | Cart Store change stream and Main Database outbox feed the Audit Archive (S3 Object Lock, compliance mode) |
| C-5 | Banking API averages 4 seconds | No user request waits for the bank | Payment Queue, Payment Worker, idempotency keys and reconciliation |

## 3. Infrastructure diagram

Solid arrows are synchronous. Dotted arrows are asynchronous.

```mermaid
flowchart TB
    buyer["Professional buyers<br/>C-1: 50,000 concurrent"]
    bank["Banking API (external)<br/>about 4 s average"]

    subgraph platform["Platform account: one region, three zones"]
        lb["Load Balancer"]

        subgraph cartpath["Cart path (C-2: under 50 ms, C-3: independent)"]
            cartsvc["Cart Service"]
            cartdb[("Cart Store<br/>DynamoDB<br/>carts + Price Snapshot")]
        end

        subgraph orderpath["Order path"]
            ordersvc["Order Service"]
            maindb[("Main Database<br/>RDS for PostgreSQL Multi-AZ<br/>orders, payments, prices, outbox")]
        end

        subgraph paypath["Payment path (C-5: bank isolated)"]
            outrelay["Outbox Relay"]
            payq["Payment Queue<br/>SQS + dead-letter queue"]
            payworker["Payment Worker<br/>includes reconciliation"]
        end

        auditrelay["Audit Relay"]
    end

    subgraph auditacct["Separate audit account (C-4: immutable history)"]
        archive[("Audit Archive<br/>S3 Object Lock, compliance mode")]
    end

    buyer -->|"sync: HTTPS"| lb
    lb -->|"sync: cart requests"| cartsvc
    lb -->|"sync: checkout, order status"| ordersvc
    cartsvc -->|"sync: read and write"| cartdb
    ordersvc -->|"sync: read cart at checkout"| cartsvc
    ordersvc -->|"sync: order + outbox, one transaction"| maindb

    maindb -.->|"async: outbox events"| outrelay
    outrelay -.->|"async: payment jobs"| payq
    outrelay -.->|"async: price updates"| cartdb
    payq -.->|"async: job delivery"| payworker
    payworker -->|"sync, background only: pay, check status"| bank
    payworker -->|"sync: payment state + outbox"| maindb

    cartdb -.->|"async: change stream"| auditrelay
    maindb -.->|"async: outbox events"| auditrelay
    auditrelay -.->|"async: locked batches"| archive
```

## 4. Critical flows

### Cart (C-2, C-3)

1. The Cart Service checks the user's token locally with cached public keys.
2. It reads the cart or price from the Cart Store, then saves any change with a version check so that concurrent edits are not silently lost.
3. It replies once the Cart Store confirms the write. Auditing happens afterwards, from the change stream.

Checkout always rechecks prices against the Main Database. If a price has changed, the buyer must confirm it.

The latency budget below is an estimated design target at p99, measured at the Load Balancer from request received to response sent. Internet travel time is excluded (A-002).

| Step | Budget |
|---|---|
| Load Balancer and internal network | 7 ms |
| Token check and cart logic | 8 ms |
| Cart Store, up to two calls at 10 ms | 20 ms |
| Headroom | 15 ms |
| **Total** | **50 ms** |

**Limit:** DynamoDB is designed for single-digit-millisecond responses, but that is not a p99 guarantee. A retried call can exceed 50 ms. A load test at peak must confirm the target.

### Payment (C-5)

1. The Order Service reads the cart, checks prices, and saves the order, pending payment and outbox events in one transaction. The cart version acts as an idempotency key, so a double click creates one order.
2. The buyer immediately sees "payment processing". The page polls the Order Service for the result.
3. The Outbox Relay puts a job on the Payment Queue. Delivery is at least once, so duplicates are expected.
4. The Payment Worker records the payment as "submitted" with a stable idempotency key, closes the transaction, then calls the bank. No database transaction stays open during the call.
5. It records "paid" or "declined" with an audit event in one transaction.

| Bank response | Action |
|---|---|
| Clear refusal | Mark declined and let the buyer try again. No automatic retry |
| Error proving the payment was not accepted | Retry with increasing, randomised delays; after the retry limit, move to the dead-letter queue and alert |
| Timeout (initially 30 s, A-005) or lost connection | Mark "unknown". Never treat as failed or blindly resubmit; check status with the bank |
| Still unknown after status checks | Reconciliation compares with bank records, then escalates to a person |

If a job is redelivered for a payment already marked "submitted", the worker checks its status before doing anything else. This prevents double charging only if the bank supports idempotency keys or status lookup (A-004).

### Audit (C-4)

1. **Capture:** a cart change and its stream record are produced by the same write. An order or payment change and its outbox event share one transaction. Neither can be saved without its event.
2. **Content:** each event has a unique ID, actor, action, time and per-cart or per-order sequence number. Emptying a cart is recorded as an update, so the actor is kept.
3. **Delivery:** the Audit Relay writes batches to the Audit Archive and moves its checkpoint only after S3 confirms. A crash can create duplicates, which are identified by event ID, but does not skip events.
4. **Protection:** compliance mode prevents any user, including the account root user, from deleting or overwriting a locked object version or shortening its retention. The Audit Relay can add objects but not delete them.
5. **Checking:** a scheduled Audit Relay check looks for sequence gaps and alerts.

**Limits:**

- Protection starts when the event reaches the archive and ends when retention expires.
- Closing the audit account could eventually destroy its data, so closure rights must be tightly restricted.
- A database administrator could change Main Database rows directly, or an outbox event before it is archived. Restricted, logged emergency access and gap checks reduce this risk but do not remove it.
- The mechanism supports legal needs. It does not prove legal compliance, which needs legal review.

## 5. Failure modes

| Failure | User experience | What still works | Recovery |
|---|---|---|---|
| Main Database down | Checkout and order status show "temporarily unavailable" | Cart, using the last Price Snapshot | Automatic failover to the standby, typically one to two minutes; relays resume from their checkpoints |
| Cart Store down | Cart and new checkouts unavailable | Existing order status and payments | Fail fast and retry; no fallback store, to avoid conflicting carts |
| Banking API slow or down | Order accepted, payment stays "processing" | Cart, checkout, order status | Worker limits concurrent calls and pauses when errors rise; queue drains later |
| Payment Queue down | Payment stays "processing" | Cart, checkout, order status | Jobs remain in the outbox until the queue returns |
| Payment Worker crash | Payment result delayed | Everything else | Job reappears; status is checked before any resubmission |
| Outbox Relay down | Payments delayed, cart prices become stale | Cart, checkout | Restart from checkpoint; alert on outbox age |
| Audit Relay or Audit Archive down | None | Everything | Events wait at source. **The cart stream keeps only 24 hours**, so alert within minutes; a longer outage loses cart events |
| One zone down | Brief errors | All functions on remaining zones | Load Balancer removes failed containers; database fails over if affected |
| Whole region down | Platform unavailable | Nothing | Not covered by this design (A-001) |

## 6. Capacity and security

### Capacity

These are estimates from A-003, not measurements. Provision for twice the estimated peak, then load test.

| Item | Calculation | Peak | Provision for (2x) |
|---|---|---|---|
| All requests | 50,000 users / 10 s between requests | 5,000/s | 10,000/s |
| Cart requests | 40% of 5,000 | 2,000/s | 4,000/s |
| Cart writes | 50% of 2,000 | 1,000/s | 2,000/s |
| Checkouts | 50,000 users / 1,800 s | about 28/s | 56/s |
| Bank calls in progress | 28/s x 4 s | about 112 | 224 |
| Audit events | 1,000 cart + 28 x 4 order and payment | about 1,100/s | 2,200/s |
| Audit volume | 1,100/s x 1 KB x 8 peak hours | about 32 GB/day | 64 GB/day |

- **Bank limit:** if the bank allows fewer than about 112 concurrent calls, the queue grows during the peak and results take longer. Checkout still works.
- **Scaling signals:** services scale on request load, and the Payment Worker on queue age up to the bank's limit.
- **Zone loss:** the 2x margin leaves about 1.3x peak capacity when one of three zones is lost.

### Security

- **Network isolation:** only the Load Balancer is public. Services and the Main Database are in private subnets. DynamoDB, SQS and S3 are reached through private endpoints. Only the Payment Worker can reach the bank.
- **Encryption:** TLS in transit and managed keys at rest. Archive keys belong to the audit account, and their deletion is restricted because losing a key makes the history unreadable.
- **Least privilege:** each component has its own role. The Cart Service has no access to the Main Database.
- **Secrets:** bank and database credentials are kept in a managed secrets store, rotated, and never logged.
- **Sensitive data:** raw payment credentials are never stored, queued or audited. Audit events use internal IDs instead of personal details where possible.

## 7. Assumptions and open questions

| ID | Assumption | Impact if wrong |
|---|---|---|
| A-001 | AWS is acceptable, and one region across three zones is enough | Another cloud needs equivalent services; surviving a region loss needs a second region and a new consistency decision |
| A-002 | "< 50 ms" means p99 at the Load Balancer, excluding internet travel | Measuring at the user's device may need several regions |
| A-003 | One request every 10 s per user, 40% cart traffic, half of it writes; one checkout per user every 30 min; four events per checkout; 1 KB per event; 8 peak hours a day | Capacity and cost change in proportion |
| A-004 | The bank supports idempotency keys or status lookup, and provides records for reconciliation | Unknown payments need manual checking before any retry |
| A-005 | A 30 s timeout covers most slow bank responses; only the 4 s average is known | Too short creates more unknown outcomes; too long ties up workers |
| A-006 | Buyers accept a payment result after checkout | The checkout experience needs redesign; the bank still cannot be made faster |
| A-007 | "All actions" means business changes to carts, prices, orders and payments, not page views | Auditing reads would greatly increase volume and need another capture method |
| A-008 | An identity provider already exists and issues signed tokens | One must be added, and sign-in events need a route to the Audit Archive |
| A-009 | Catalogue browsing and search are outside this design | They need their own capacity design, and must not overload the Main Database |

**Open questions**

1. What retention period does Legal require? It must be settled before go-live, because compliance-mode retention can be extended but not shortened.
2. How should personal data erasure requests apply to locked audit records?
3. Must sign-ins, refused actions and administrator actions be audited?
4. What are the bank's concurrency limit, slowest response times and duplicate-payment rules?
5. How stale may a cart price be before the buyer is warned?
