import { and, eq } from "drizzle-orm";
import { db } from "../db/client";
import { segments } from "../db/schema";
import type { ContactFilterWithAggregator } from "./segment";

export type Segment = typeof segments.$inferSelect;

/** Reports a taken segment name as `duplicate_name`. */
function rethrowNameClash(error: any): never {
  const cause = error?.code === "23505" ? error : error?.cause;
  if (
    cause?.code === "23505" &&
    (cause.constraint ?? cause.constraint_name) === "segments_team_id_name_idx"
  ) {
    throw new Error("duplicate_name");
  }
  throw error;
}

export async function createSegment({
  teamId,
  name,
  filter,
}: {
  teamId: string;
  name: string;
  filter: ContactFilterWithAggregator;
}): Promise<Segment> {
  const [segment] = await db
    .insert(segments)
    .values({
      teamId,
      name,
      filter,
    })
    .returning()
    .catch(rethrowNameClash);
  return segment;
}

export async function listSegments(teamId: string): Promise<Segment[]> {
  return db.select().from(segments).where(eq(segments.teamId, teamId));
}

export async function getSegment(segmentId: string): Promise<Segment | null> {
  const [row] = await db
    .select()
    .from(segments)
    .where(eq(segments.segmentId, segmentId))
    .limit(1);
  return row ?? null;
}

export async function updateSegment({
  teamId,
  segmentId,
  name,
  filter,
}: {
  teamId: string;
  segmentId: string;
  name?: string;
  filter?: ContactFilterWithAggregator;
}): Promise<Segment | null> {
  const patch: Partial<Segment> = { updatedAt: new Date() };
  if (name) patch.name = name;
  if (filter) patch.filter = filter;

  const [row] = await db
    .update(segments)
    .set(patch)
    .where(and(eq(segments.teamId, teamId), eq(segments.segmentId, segmentId)))
    .returning()
    .catch(rethrowNameClash);
  return row ?? null;
}

export async function deleteSegment(teamId: string, segmentId: string): Promise<void> {
  await db
    .delete(segments)
    .where(and(eq(segments.teamId, teamId), eq(segments.segmentId, segmentId)));
}
