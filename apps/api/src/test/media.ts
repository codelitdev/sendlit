import { mock, vi } from "bun:test";

// This file must import nothing that loads `db/client`: tests call this
// before they mock it.

/** Replaces MediaLit: every file belongs to the first team, sealing returns a
 * public URL and deleting does nothing. */
export function mockMediaService() {
  mock.module("../media/service", () => ({
    getMediaGroup: vi.fn(async () => {
      const { db } = await import("../db/client");
      const { firstTeamId } = await import("./db");
      return firstTeamId(db as never);
    }),
    sealMedia: vi.fn((mediaId: string) =>
      Promise.resolve({ mediaId, file: `https://cdn.test/p/${mediaId}/main.webp` }),
    ),
    deleteMedia: vi.fn(),
  }));
  mock.module("../media/deletion-queue", () => ({ queueMediaLitDeletion: vi.fn() }));
}
