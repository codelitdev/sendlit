"use client";

import type { TagSummary } from "@sendlit/api-contract";
import { useEffect, useState } from "react";
import { listTags } from "./api";
import { ApiError } from "./api-client";

/**
 * Loads the team's tags for `ContactFilterBuilder`'s `tagOptions`. Call
 * `reloadTags` after anything that can add a tag.
 */
export function useTags(onError: (message: string) => void) {
  /** Undefined when the first load failed: the filter then takes a typed tag. */
  const [tags, setTags] = useState<TagSummary[] | undefined>([]);

  async function reloadTags() {
    try {
      setTags(await listTags());
    } catch (err) {
      setTags((current) => (current?.length ? current : undefined));
      onError(err instanceof ApiError ? err.message : "Failed to load tags");
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadTags is recreated every render; load tags once on mount
  useEffect(() => {
    reloadTags();
  }, []);

  return { tags, reloadTags };
}
