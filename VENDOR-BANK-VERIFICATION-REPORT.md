# Bank verification

Existing review (`lib/bank-account-review.ts`), unchanged. Only bank name, last 4 digits and IFSC are returned. The full number and its encrypted form never leave the server (tested). No payment is triggered.

Open point: a pharmacy cannot add bank details until it is approved, so this step stays unfinished during onboarding. Allowing it earlier is a business decision.
