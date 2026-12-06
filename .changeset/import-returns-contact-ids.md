---
"sendlit": minor
---

`contacts.import` returns `contacts: [{ row, email, contactId }]` for every row that wasn't skipped, so callers can link imported rows to their SendLit contacts without looking each one up.
