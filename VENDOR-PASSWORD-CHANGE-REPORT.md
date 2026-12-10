# Change password
Order: the sign-in provider checks the current password, then updates it with the security code it sent. Existing policy (12+ characters, upper, lower, number, symbol). Nothing is stored or logged by Medby; the user stays signed in.
Not tested: a real password change (it would change the test account's password and needs its owner to type it).
No server audit event: the change happens at the provider.
