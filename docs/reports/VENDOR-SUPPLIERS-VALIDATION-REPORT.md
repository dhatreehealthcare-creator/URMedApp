# Validation
Required: business name, name, 10-digit phone (+91 and leading 0 accepted and removed). Email optional, format checked. Address optional, 500 characters. The server repeats these checks.
Duplicates: the existing database rule refuses a second supplier with the same business name for the same vendor (409, shown to the user). Phone duplicates are not checked by the existing rules; not changed. Double submit is blocked in the form.
GSTIN and drug licence are not on this form; the stored values are sent back on edit so they are not cleared.
