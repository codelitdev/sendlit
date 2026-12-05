---
"sendlit": minor
---

`forms.confirm` takes optional `{ clientIp, userAgent }` for the person who pressed the confirm button, and records them in the contact's consent history. Leaving them out keeps the old behaviour: the record shows the details from the signup.
