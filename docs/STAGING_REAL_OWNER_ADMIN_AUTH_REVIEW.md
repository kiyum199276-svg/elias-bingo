# Staging access for real Owner-assigned Admin Game IDs

## Status

Review proposal only. This change is not deployed and does not modify production data.

## Finding

The staging Worker has its own `OWNER_REGISTRY` Durable Object. Player registration, resume, and login validate the room's Game ID against that local registry. Admin assignments created in production are therefore invisible to staging.

The current staging branch cannot safely solve this by changing only its local registry lookup: it has no trusted source from which to learn the production Owner's current assignments.

## Proposed design

Use a narrowly scoped, read-only authorization check against the production Owner Registry:

1. Production exposes a new read-only endpoint that accepts only an authenticated request from the staging Worker.
2. The endpoint looks up a Game ID in the production `OWNER_REGISTRY` and returns only the minimum authorization result: normalized Game ID, active/inactive state, and a version or timestamp. It must never return phone numbers, password hashes, salts, deposit accounts, or other Admin data.
3. Staging calls that endpoint only when its local registry does not contain the Game ID. A production lookup failure is fail-closed; staging must not accept the Game ID.
4. The request is authenticated with a dedicated high-entropy secret stored as a Worker secret in both environments. Compare credentials safely, rate-limit the endpoint, and do not log the secret.
5. Revocation/disablement in production must be reflected immediately (or within a deliberately short, documented cache TTL). Staging must not create, edit, enable, disable, or delete production Admin records.
6. Staging continues to use its own registry for staging-created test Admins. The production lookup is read-only and is used only for validating real Owner-assigned Game IDs.

## Deployment dependency

This requires a small production Worker code capability (the authenticated read-only endpoint) as well as staging Worker code/configuration. Production deployment is therefore a separate, explicit approval step and is not included in this staging-only review.

Until that production endpoint exists and its secret is configured, a staging-only code change cannot authenticate real production Admin assignments securely. Do not bypass the check, trust arbitrary Game IDs, copy password hashes, or bind staging directly to the production Durable Object.

## Acceptance tests

- Active Game ID assigned by the production Owner is accepted in staging.
- Disabled, removed, unknown, and mismatched Game IDs are rejected.
- Production endpoint rejects missing/invalid credentials and exposes no Admin secrets or personal/payment data.
- Staging cannot mutate production Admin records.
- Production gameplay, Owner login, Admin login, and registry data remain unchanged.
- If the production endpoint is unavailable, staging fails closed.
- Existing staging-created Admins continue to work through the staging registry.

## Scope

No production deployment, no data migration, no Admin account creation/deletion, no payment/gameplay changes, and no changes to the winner celebration feature.
