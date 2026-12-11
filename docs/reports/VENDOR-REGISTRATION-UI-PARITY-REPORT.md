# Screen 13 layout check

Checked in the browser with simulated provider responses. No horizontal overflow at 360, 375, 430, 768, 1024, 1280 and 1440 px (registration page).

Matches the mockup: standalone layout with the Medby logo, registration panel with pharmacy illustration, two-column form (one column on mobile), submitted, pending, login and forgot-password cards.

Differences:
- Phone OTP, licence and address follow email verification (see the implementation report); the first form lists them instead.
- Illustrations are simpler drawings than the mockup's.
- The post-verification steps use the existing four-step wizard with light styling changes.
- The submitted screen masks the email.
