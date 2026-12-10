# Vendor password recovery

- Request: provider `resetPasswordForEmail`; same message for known and unknown emails; 60-second wait before sending again.
- Reset: requires a provider recovery link for an active vendor; the address is cleared before validation; 12-character complexity rule and confirmation; signs out after the change.
- Invalid or expired link: error with "Request a new link".
- **Not tested end to end with a real reset email.**
