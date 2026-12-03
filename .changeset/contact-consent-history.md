---
"sendlit": minor
---

Record how and when each contact consented. Pass `consent` (source, wording, actor, time, IP address, user agent) to `contacts.create`, `contacts.update` and `forms.submit`, read a contact's history with `contacts.consent(contactId)`, and import contacts with `contacts.import`, which needs `consentConfirmed: true` to import anyone as subscribed.
