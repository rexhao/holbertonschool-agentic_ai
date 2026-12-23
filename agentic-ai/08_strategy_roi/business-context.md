# Project Context: "MegaShop-B2B"

We need to build a new wholesale purchasing platform for professionals.
Expected traffic is 50,000 concurrent users during peak hours.

Technical constraints:

1. The shopping cart must be extremely fast (latency < 50ms) and remain available if the main database is temporarily unavailable.
2. We must store the complete history of all actions (immutable audit logs) for legal purposes.
3. The payment system must interact with a very slow external banking API (average response time of 4 seconds).

Use AI to propose a well-argued technical architecture that meets these constraints.
