# BE-FREE-CONTRACT-001 Repair Report

## Overview
The Backend Core Free-plan fallback behavior has been successfully repaired to avoid diverging from the canonical `subscription_plans` database policy. 

## Changes Made
1. **Removed Hardcoded Fallback**: The `getFreeTierSubscription` logic in `subscriptions.service.ts` was replaced with a dynamic fetch to the `subscription_plans` table using the `maybeSingle()` query to match the `free` tier.
2. **Quota Precision**: Updated `getDailyStoryCount` and `getMonthlyUsage` in `subscriptions.service.ts` to use `Date.UTC` for strictly enforcing UTC-based truncations, maintaining exact parity with the `check_story_quota` RPC logic.
3. **Fail-Safe Behavior**: In the event that the `subscription_plans` table is unreachable or the `free` tier row goes missing, the system will now gracefully fallback to a fail-safe mode, returning zeros for limits and preventing unconstrained usage.
4. **Mock Alignments**: Updated `subscriptions.service.spec.ts` and `staging-plans-integration.spec.ts` with correct `maybeSingle` mocked responses to prevent `TypeError: Cannot destructure property 'data' of '(intermediate value)' as it is undefined` failures across all affected unit tests.

## Verification
- Executed `subscriptions.service.spec.ts` (12/12 passing).
- Executed `staging-plans-integration.spec.ts` and `story-quota.spec.ts` (10/10 passing).
- Verified `npx tsc --noEmit` exits cleanly (exit code 0).
- Verified `npm run build` succeeds correctly (exit code 0).

The system now enforces a canonical DB-driven fallback policy without making external provider calls, meeting all user requirements.
