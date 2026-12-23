# ADR-001: Separate stores for carts, orders and audit history

- **Status:** Proposed
- **Date:** 2026-12-23
- **Related:** [architecture.md](architecture.md), which defines the constraint (C) and assumption (A) IDs used here

## Context

| ID | Constraint | What it means for storage |
|---|---|---|
| C-1 | 50,000 concurrent users | The cart store must handle an estimated 2,000 requests/s at peak, and 4,000/s with margin (A-003) |
| C-2 | Cart latency < 50 ms | Cart data needs fast lookups by key, not complex queries |
| C-3 | Cart available when the main database is down | Carts and the prices they show cannot depend on the Main Database |
| C-4 | Complete, immutable history | Audit data must resist alteration by administrators, and no event may be lost between a change and its record |
| C-5 | Banking API averages 4 seconds | Payment state must survive crashes, retries and unknown outcomes |

These needs conflict. Carts need speed and independence, payments need transactions, and audit history needs write-once storage. No single store considered here meets all three well.

## Decision

Use three stores, each the system of record for its own data.

| Store | Technology | Data | Why |
|---|---|---|---|
| **Cart Store** | Amazon DynamoDB | Carts; Price Snapshot (a copy, not the system of record) | Fast key lookups, durable across zones, no dependency on the Main Database, built-in change stream for auditing |
| **Main Database** | Amazon RDS for PostgreSQL, Multi-AZ | Orders, payments, master prices, outbox | One transaction can save an order, its payment and its events together |
| **Audit Archive** | Amazon S3 with Object Lock in compliance mode, in a separate account | All audit events | Locked objects cannot be changed or deleted by any user during retention |

| Store | Consistency | Durability | Acceptable data loss |
|---|---|---|---|
| Cart Store | Strong for cart reads; eventual for the Price Snapshot | Writes replicated across zones; point-in-time recovery | None for confirmed writes if one zone fails; about 5 minutes if restoring from backup |
| Main Database | Strong, using transactions on the primary | Synchronous standby in another zone; point-in-time recovery | None for confirmed writes on failover; about 5 minutes if restoring from backup |
| Audit Archive | Strong once written; seconds behind the source | Stored across multiple zones | None once archived; before that, events depend on the source store |

The 5-minute figures are estimates of how recent a restore point usually is, and must be confirmed in a restore test.

The Payment Queue (Amazon SQS) only transports jobs. If it lost a job, the pending payment would still be in the Main Database, where reconciliation would find it.

## Alternatives considered

### Cart Store

| Alternative | Why rejected |
|---|---|
| Redis (ElastiCache) | Faster, but replication is asynchronous, so failover can lose confirmed cart changes and their audit events. The extra speed is not needed to reach 50 ms |
| Amazon MemoryDB | Durable and fast, and the closest alternative. It keeps all data in memory and has no equivalent managed change stream, so audit capture would need more custom work |
| PostgreSQL with a Redis cache | Cart writes would still need the Main Database, which breaks C-3 |

### Main Database

| Alternative | Why rejected |
|---|---|
| Amazon Aurora PostgreSQL | Faster failover and better read scaling, but about 28 checkouts/s does not need it. It is the natural upgrade path |
| DynamoDB for everything | Fewer technologies, but reconciliation and reporting queries across orders and payments are harder. Carts and orders would also share more failure causes |
| MySQL | Would also work. PostgreSQL is a preference, not a requirement; team experience could reverse this choice |

### Audit Archive

| Alternative | Why rejected |
|---|---|
| Append-only table in PostgreSQL | An administrator can change permissions and alter history. It would also grow by an estimated 32 GB per peak day |
| S3 Object Lock in governance mode | Users with special permission can bypass the lock |
| Kafka with long retention | Administrators can delete topics or change retention, and it adds a cluster to operate |
| Azure SQL Database ledger tables | Makes tampering detectable instead of preventing it, and adds a second cloud |

## Suitability for the project constraints

| ID | How the decision meets it | Limit |
|---|---|---|
| C-1 | DynamoDB spreads carts across partitions; the Main Database handles only checkout and payment traffic | A sudden spike can be throttled, so capacity must be raised before known peaks |
| C-2 | At most two key-based calls fit the 20 ms storage budget | Typical latency is not a p99 guarantee; a load test is required |
| C-3 | The Cart Service never calls the Main Database | Checkout still needs it, and prices may be stale during an outage |
| C-4 | The change stream and outbox capture events with each change; Object Lock then protects them | Events are not locked until archived, and the cart stream keeps them for only 24 hours |
| C-5 | Payment state is saved before and after each bank call, so unfinished work can be found | Avoiding double charges also depends on the bank (A-004) |

## Consequences

**Positive**

- A Main Database failure stops checkout but not the cart.
- Each store can be scaled, secured and restored separately.
- Audit history is protected from the people who run the platform.

**Negative**

- The team must operate and understand three storage models.
- No transaction spans the stores, so relays, duplicate handling and gap checks are required.
- DynamoDB suits known lookups, not ad hoc queries.
- Audit files are not directly searchable. Legal searches will need a query tool, which is not included because no search requirement is stated.
- DynamoDB and the archive design increase dependence on AWS.

**Risks and mitigations**

| Risk | Mitigation |
|---|---|
| Audit Relay is down for over 24 hours and cart events are lost | Alert on delay within minutes; treat it as a high-priority incident; check for sequence gaps |
| Retention is set too long and cannot be shortened | Get Legal's approval first; test with short retention in a non-production account |
| Locked records contain personal data that must be erased | Store internal IDs instead of personal details; get legal advice |
| Outbox grows while a relay is down | Alert on event age and storage; remove events only after confirmed delivery |
| Buyer sees an old price | Recheck at checkout and ask the buyer to confirm changes |

## Conditions for revisiting the decision

- Load tests show cart p99 above 50 ms at the Load Balancer because of the Cart Store. Reconsider MemoryDB.
- Main Database load or failover time becomes unacceptable. Reconsider Aurora PostgreSQL.
- The business must survive the loss of a whole region.
- Legal requires audited reads, searchable history or a different form of immutability.
- AWS is not an approved provider (A-001).
