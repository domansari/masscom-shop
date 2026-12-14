# PayU rent gateway rollout

This integration uses PayU Hosted Checkout with an amount-locked rent snapshot. QR codes encode the same checkout URL (camera/browser scan), not a native UPI intent. Native DBQR requires separate PayU enablement and is not part of this implementation.

## Cloudflare Pages secrets
Use encrypted secrets, never source code or chat:
- PAYU_TEST_KEY
- PAYU_TEST_SALT
- PAYU_LIVE_KEY (only once merchant live onboarding is complete)
- PAYU_LIVE_SALT
- PAYU_MODE = test (default) / live
- PAYU_LIVE_ENABLED = false (default); set true only after test reconciliation and merchant verification.

Register payment successful and failed webhooks in the PayU dashboard:
- production endpoint: https://rent.masscom.co.in/api/payu-webhook
- use the deployed staging hostname for a preview/test webhook.

Customer redirect is /api/payu-return; callbacks require valid reverse SHA-512 hash and independent verify_payment API result before a captured UPI payment can become a live receipt. Test mode never writes real payments, and test links use dummy payer details. Existing Cashfree rows remain untouched; new Cashfree admin creation is retired. Existing Cashfree sandbox callback remains for old sandbox data only.

Before enabling live: confirm account/bank onboarding, test credentials and webhook, run test checkout and verify success/failure, inspect receipt isolation, test duplicate callbacks, review any REVIEW records (paid but not safely allocated due to ledger conflict or non-UPI mode), then run one authorized controlled live payment. Existing Receipt screen provides PDF/WhatsApp send; automatic outbound WhatsApp is not enabled by this patch.

Run tests using Node 24: node tests/payu-rent.mjs
