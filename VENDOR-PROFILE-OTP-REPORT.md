# Phone OTP
The existing provider flow is reused: send OTP to the new number, confirm it, then save. The server saves a phone only when it matches the provider-verified number.
Tested: saving an unverified number is refused (screen and server).
Not tested: sending and confirming a real OTP, expiry and rate limits (these are the provider's; no live OTP was sent).
