import { mock } from "bun:test";

/** Read on every request, so a test can change its state object between calls. */
type RequestFields = () => Record<string, unknown>;

const setFields =
  (fields: RequestFields) => (req: object, _res: unknown, next: () => void) => {
    Object.assign(req, fields());
    next();
  };

// This file must import nothing that loads `db/client`: tests call these
// before they mock it.

/** Lets every request through `requireAuth` as the given caller. */
export function mockRequireAuth(fields: RequestFields = () => ({})) {
  mock.module("../auth/middleware", () => ({ requireAuth: setFields(fields) }));
}

/** Lets every request through `requireTeam` as the given team. */
export function mockRequireTeam(fields: RequestFields) {
  mock.module("../auth/require-team", () => ({ requireTeam: setFields(fields) }));
}
