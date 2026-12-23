# Strategy Review: MegaShop-B2B

**For:** CTO. **Date:** 2026-12-23. **Decision needed:** approve a conditional pilot.

## 1. Recommendation

**Go, with conditions.** Use agents to speed up delivery, keep engineers accountable for design and review, and start with a pilot. Do not launch the platform until the conditions in section 7 are met.

- **The business case is strong but narrow:** a 79.4% saving, calculated on three tasks from estimated hours.
- **The architecture answers every stated constraint on paper.** Its performance, running cost and legal fit are not yet proven.
- **One audit weakness must be fixed first:** a long outage could permanently lose cart history (section 5).

## 2. Return on investment

| | Classic | Agentic | Difference |
|---|---:|---:|---:|
| Cost of the three tasks | €4,800.00 | €989.50 | **€3,810.50 saved (79.4%)** |
| Human hours | 88 | 17 | **71 hours freed** |

**Main savings**

- **Largest amount:** legacy refactoring saves €1,775.00, but still needs the most human time (10 hours).
- **Best rate:** the authentication module saves 87.3% (€1,397.50).
- **Smallest amount:** the database migration script saves €638.00 (79.8%).

**What matters for the decision:** human time is 96% of the agentic cost, so review effort matters far more than token prices. If the 17 human hours doubled, the saving would still be about 60%. It would disappear only if they grew about fivefold.

**What the figure leaves out:** tool licences, training, later defects and cloud running costs. It is freed capacity, not cash, until the hours are reassigned. It should not be applied to the whole project without pilot data.

## 3. Proposed architecture

The design separates three jobs that would otherwise slow down or break each other.

| Business need | Design response | Result |
|---|---|---|
| Fast cart that survives a main database failure | Separate cart service and store | Buyers can still edit carts, but cannot check out until the database recovers |
| Bank that takes 4 seconds to answer | Payment handled in the background through a queue | Checkout never waits for the bank; the payment result arrives later |
| Unalterable legal history | Events copied to locked storage in a separate account | Administrators cannot change archived records during the retention period |

**Major technical choices**

- **DynamoDB for carts:** fast lookups, copies across zones, and no dependency on the main database.
- **PostgreSQL (RDS Multi-AZ) for orders and payments:** an order, its payment and its events are saved together or not at all.
- **S3 Object Lock for audit:** prevents changes instead of only detecting them.
- **SQS for payments, containers on Fargate for services:** managed options that avoid operating Kafka or Kubernetes without a clear need.

## 4. AI proposal I kept: DynamoDB instead of Redis for carts

Redis is the usual choice for a fast cart, and it is faster. I kept the AI's proposal because speed is not the only requirement. Redis copies data to its standby asynchronously, so a failover could lose cart changes already confirmed to the buyer, along with their audit events. DynamoDB gives up some speed for durability, and its estimated 20 ms share still fits the 50 ms budget.

**What would change my mind:** a load test showing that the cart store pushes response times above 50 ms.

## 5. AI proposal I questioned: a 24-hour limit on cart audit events

Cart events wait in a DynamoDB stream until they are archived, and that stream keeps them for only 24 hours. The AI identified this risk and proposed alerts. I do not consider that sufficient: the requirement is a **complete** history, and an alert does not recover lost events. A failure over a long weekend could leave a permanent legal gap.

**My correction:** send cart changes through Kinesis Data Streams, which can be configured to keep them for longer, up to 365 days. Seven days is a reasonable starting point. This adds cost and one more service, and may deliver events twice or out of order. The event IDs and sequence numbers already in the design can handle both.

**Status:** this correction is not yet in the architecture or ADR. Both should be updated before the ADR is accepted.

## 6. Main trade-offs

| Area | What we gain | What we accept |
|---|---|---|
| **Cost** | Managed services reduce operations work | Running cost is not yet estimated, and dependence on AWS increases |
| **Complexity** | Failures stay contained | Three data stores, plus background processes to monitor and reconcile |
| **Performance** | Short cart path; checkout does not wait for the bank | Cart prices may be briefly out of date, so checkout rechecks them |
| **Resilience** | Designed to survive the loss of one zone | A full region outage takes the platform down |
| **Security** | Archived history is protected even from administrators | Events are not locked until archived, and a wrong retention period cannot be shortened |

The most important trade-off is **more complexity in exchange for isolation**. It is justified here by the 50,000 concurrent users, the independent cart and the legal history. For a small shop without these constraints, I would recommend a single PostgreSQL database and a simple background job.

## 7. Conclusion: would I recommend this to a company?

**Yes, for a company with similar constraints, AWS skills and senior engineers available to review agent output.** I would not recommend it to a team that plans to remove human review or cannot operate a distributed system.

**Conditions for the pilot**

1. Track actual human hours, rework and defects against a classic baseline. Stop or rethink if the saving disappears.
2. Require human review of all agent output, with extra scrutiny for authentication, payments and data migration.
3. Decide in advance where the freed hours will go, such as security testing and architecture.

**Conditions for launch**

1. **Performance:** a load test at twice the estimated peak keeps 99% of cart requests under 50 ms, measured at the load balancer.
2. **Payments:** the bank confirms its limits and a way to prevent or detect duplicate payments.
3. **Legal:** the retention period and the handling of personal data are approved before records are locked.
4. **Audit:** the correction in section 5 is in place, and recovery from a long outage has been tested.
5. **Budget and risk:** the running cost is estimated, and the business accepts the risk of a region outage.

**Next step:** approve the pilot, and assign owners for the load test, the bank questions and the legal review.
