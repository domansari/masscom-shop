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

Customer redirect is /api/payu-return; callbacks require valid reverse SHA-512 hash and independent verify_payment API result before a captured supported online payment (UPI, credit/debit card, net banking or wallet) can become a live receipt. Test mode never writes real payments, and test links use dummy payer details. Existing Cashfree rows remain untouched; new Cashfree admin creation is retired. Existing Cashfree sandbox callback remains for old sandbox data only.

Before enabling live: confirm account/bank onboarding, test credentials and webhook, run test checkout and verify success/failure, inspect receipt isolation, test duplicate callbacks, review any REVIEW records (paid but not safely allocated due to ledger conflict or non-UPI mode), then run one authorized controlled live payment. Existing Receipt screen provides PDF/WhatsApp send. For automatic sending after live captured UPI receipts, configure the additional production settings below.

Run tests using Node 24: node tests/payu-rent.mjs

## Automatic PDF WhatsApp receipts (production only)

- `PAYU_AUTO_RECEIPT_WHATSAPP` = `true` (text; default disabled).
- `PAYU_RECEIPT_BROWSER_ACCOUNT_ID` = the Cloudflare account ID (text; falls back to `CF_ACCOUNT_ID`).
- `PAYU_RECEIPT_BROWSER_TOKEN` = encrypted API token scoped to **Browser Run Write** for this account only. Do not reuse a broad deployment token.
- Existing `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and approved Hindi document template `rent_receipt_details_pdf_hi` (or `rent_receipt_pdf_hi`) are used. Existing Meta delivery webhook reports delivery, not merely API acceptance.

On live checkout the payer's supplied mobile and the tenant's registered mobile are saved to the order. The payer is informed of the intended receipt recipients. After independent PayU verification and successful insertion of the rent receipt, an idempotent outbox sends the server-rendered A5 PDF once to each distinct number. Test orders, REVIEW orders and legacy orders without saved checkout contact are never automatically sent. The original artwork is used where configured. PDF rendering uses Cloudflare Browser Run and is subject to the account's usage limits. Sending errors do not change payment status. A preparation failure can be retried by clicking Verify Status; ambiguous Meta submissions require manual review to avoid duplicate messages.

The customer return page shows a pending message rather than generic 502 when verification is temporarily unavailable. Webhooks still return a retryable error on verification failure. Use the online-payment report to inspect masked recipient status and manually recheck the payment/receipt. The PDF service check is an authenticated synthetic test and does not charge a payment or send WhatsApp messages.

## Rent arrears reminder with payment QR

The per-tenant **WhatsApp + भुगतान QR** button on the defaulters tab uses the selected as-of month. Only live PayU and the stored tenant/lease phone are eligible. A new server-side ledger snapshot is matched against the displayed amount and phone before sending. The payment link is valid for 7 days, and checkout checks the snapshot again. This is a QR for the hosted checkout link, not a direct UPI QR.

Create a Hindi **UTILITY** WhatsApp template on the Masscom WABA:
- Name: `rent_payment_qr_hi` (override with `PAYU_QR_REMINDER_TEMPLATE_NAME` if needed)
- Language: Hindi (`hi`); image header
- Body, positional parameters:

```
प्रिय {{1}}, आपके किराये का बकाया विवरण:
{{2}}
बकाया स्थिति माह: {{3}}
कुल बकाया: ₹{{4}}/-
QR स्कैन करें या नीचे दिए बटन से ऑनलाइन भुगतान करें।
भुगतान लिंक {{5}} तक मान्य है।
भुगतान की पुष्टि के बाद रसीद WhatsApp पर भेजी जाएगी।
मासकॉम इन्फोटेक सॉल्यूशंस
```

Parameters: tenant name, shop-wise rent dues summary, selected month, total amount, expiry time (IST). Use a synthetic image (not a real payment order) for review. URL button label: **ऑनलाइन भुगतान करें**, URL type dynamic, prefix `https://rent.masscom.co.in/api/payu-checkout?id=` followed by `{{1}}`; sample suffix `MR0000000000000000000000`.

After the template has been approved, set Production text variable `PAYU_QR_REMINDER_ENABLED=true` and deploy. Until then the button cannot send an unapproved reminder or create a payment link. Existing plain arrears reminders and bulk reminders are unchanged. The reminder delivery uses the current Meta webhook status report. A response timeout is considered uncertain and not automatically retried; check delivery before deliberately initiating another request. The QR contains only the checkout URL, generated as PNG without any outside QR service.

### Standard payment methods and checkout theme
Hosted Checkout requests the five standard payment categories (`upi|creditcard|debitcard|netbanking|cashcard`). PayU determines which are actually available on the merchant account/device. The app records the payment method only from verified provider information. An atomic, schema-checked D1 table upgrade expands the receipt-method constraint while preserving existing columns, rows and indexes; if the upgrade is unavailable, the existing UPI flow remains available and the admin payment notice reports the limitation. The QR reminder still links to Hosted Checkout; this is not a native DBQR.

The public checkout asks the payer only for name and mobile. The server fills PayU's required email with the merchant-owned billing contact (`PAYU_BILLING_EMAIL`, optional; defaults to `info@masscom.co.in`) and computes the hash using that same value. It does not collect or accept a payer-provided email. Confirm with PayU that a merchant billing contact is accepted for your checkout flow; payer receipts continue via WhatsApp.
