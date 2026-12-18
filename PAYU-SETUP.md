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

Before enabling live: confirm account/bank onboarding, test credentials and webhook, run test checkout and verify success/failure, inspect receipt isolation, test duplicate callbacks, review any REVIEW records (paid but not safely allocated due to ledger conflict or non-UPI mode), then run one authorized controlled live payment. Existing Receipt screen provides PDF/WhatsApp send. For automatic sending after live captured UPI receipts, configure the additional production settings below.

Run tests using Node 24: node tests/payu-rent.mjs

## Automatic PDF WhatsApp receipts (production only)

- `PAYU_AUTO_RECEIPT_WHATSAPP` = `true` (text; default disabled).
- `PAYU_RECEIPT_BROWSER_ACCOUNT_ID` = the Cloudflare account ID (text; falls back to `CF_ACCOUNT_ID`).
- `PAYU_RECEIPT_BROWSER_TOKEN` = encrypted API token scoped to **Browser Run Write** for this account only. Do not reuse a broad deployment token.
- Existing `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and approved Hindi document template `rent_receipt_details_pdf_hi` (or `rent_receipt_pdf_hi`) are used. Existing Meta delivery webhook reports delivery, not merely API acceptance.

On live checkout the payer's supplied mobile and the tenant's registered mobile are saved to the order. The payer is informed of the intended receipt recipients. After independent PayU verification and successful insertion of the rent receipt, an idempotent outbox sends the server-rendered A5 PDF once to each distinct number. Test orders, REVIEW orders and legacy orders without saved checkout contact are never automatically sent. The original artwork is used where configured. PDF rendering uses Cloudflare Browser Run and is subject to the account's usage limits. Sending errors do not change payment status. A preparation failure can be retried by clicking Verify Status; ambiguous Meta submissions require manual review to avoid duplicate messages.

The customer return page shows a pending message rather than generic 502 when verification is temporarily unavailable. Webhooks still return a retryable error on verification failure. Use the online-payment report to inspect masked recipient status and manually recheck the payment/receipt. The PDF service check is an authenticated synthetic test and does not charge a payment or send WhatsApp messages.
