---
"sendlit": minor
---

`provisioning.purgeTeam(teamId, { externalId })` permanently deletes a provisioned team and its data in the background, and `provisioning.getTeamPurge(teamId)` says when it is done. Needs an organization key with the new `teams:purge` scope.
