# Vendor login

- Provider password check only; one generic failure message.
- Unverified email: new link sent, no session, redirect to the pending screen (checked in the browser with a simulated provider).
- Role and status are checked server-side; a non-vendor session is signed out.
- Verified but unapproved vendors go to registration status; operational vendors go to the portal.
- Login rate limiting is the provider's.
