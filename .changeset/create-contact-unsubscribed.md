---
"sendlit": minor
---

`contacts.create` accepts `subscribed: false` to add someone who hasn't opted in to marketing email. The contact starts unsubscribed and gets no consent record until they opt in. Leaving it out keeps the old behaviour (subscribed).
