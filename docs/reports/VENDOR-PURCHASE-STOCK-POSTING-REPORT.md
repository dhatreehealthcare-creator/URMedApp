# Stock Posting
All posting stays in the existing services: drafts never change stock; receiving writes inventory and ledger in one transaction; an idempotency key prevents double receipt; a repeated supplier invoice is refused. Existing purchase tests (22/22) pass. No live receipt was performed in this pass.
