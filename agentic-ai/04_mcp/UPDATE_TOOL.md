# Customer Support Agent — Executing a Write Tool

## Prompt used

> Explicitly execute the MCP tool update_customer_status to set the customer dev@entreprise.com to the Inactive status

## Added MCP Tool

- **Server:** `crm-server`
- **Tool:** `update_customer_status`
- **Required arguments:** `email` (string), `new_status` (string)

## Parameters sent during the test

```json
{
  "email": "dev@entreprise.com",
  "new_status": "Inactive"
}
```

## Result returned by the Tool

```text
Success: Status for dev@entreprise.com updated from "active" to "Inactive".
```

A `get_customer_status` call right after the update confirmed the change:

```json
{
  "id": 101,
  "status": "Inactive",
  "order_status": "Delivered"
}
```

## Human-in-the-Loop verification before authorizing the call

These checks were done before the call was approved:

- **Tool name:** `update_customer_status` is the write tool that was requested. It is not a generic or destructive tool.
- **`email`:** `dev@entreprise.com` matches the customer in the request and exists in the CRM.
- **`new_status`:** `Inactive` is a normal status value. It contains no SQL, commands or injected instructions.
- **Scope:** the call changes only the `status` field of one customer. `id` and `order_status` stay the same.

All checks passed, so the call was authorized.
