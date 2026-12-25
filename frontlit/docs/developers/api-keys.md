---
title: API keys
description: Authenticate team-scoped server-to-server integrations.
nav_order: 30
---

This page covers team API keys. Create and revoke them from the dashboard’s
Teams page or the Teams API. Send one with the `x-sendlit-apikey` header:

```bash
curl https://api.sendlit.app/contacts \
  -H 'x-sendlit-apikey: sl_live_…'
```

Keys are hashed at rest and the complete secret is returned only by the create operation. Store it in a secret manager, never commit it, and rotate it after suspected exposure. A key resolves exactly one team; pass `X-Sendlit-Team-Id` only when the authenticated identity can access multiple teams and the endpoint supports explicit team selection.

A key stops working when the person who created it loses that access: see
[Organization membership and team access](/docs/workspace/organizations#organization-membership-and-team-access).

Organization API keys use the `sl_org_live_...` prefix and the Bearer
authorization header. They are independently scoped and are not accepted by
MCP. See [Headless organization setup](/docs/developers/headless-provisioning) for
the self-host secret-file handoff and
[Provisioning teams](/docs/developers/provisioning) for runtime team provisioning.
