# Bank verification

Existing review (`lib/bank-account-review.ts`), unchanged. Only bank name, last 4 digits and IFSC are returned. The full number and its encrypted form never leave the server (tested). No payment is triggered.

Bank details can be added before approval (owner decision). Only the owner of a submitted, not suspended registration with verified email and phone can do it; the account is saved as pending and grants no access. Drafts and suspended applicants are refused.
