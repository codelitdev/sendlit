---
"sendlit": minor
---

SDK: new `forms` resource for signup forms (`list`, `get`, `create`, `update`, `remove`) and `forms.submit(formId, { email, name?, clientIp? })`, which signs someone up through a form from your server, as the public form does: a double opt-in form emails a confirmation link and subscribes them once it's clicked. New types `SignupForm`, `CreateSignupFormInput`, `UpdateSignupFormInput`, `SubmitSignupFormInput` and `SignupFormSubmission`.
