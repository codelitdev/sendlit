async function getMediaLitClient() {
  const { MediaLit } = await import("medialit");

  return new MediaLit({
    apiKey: process.env.MEDIALIT_APIKEY,
    endpoint: process.env.MEDIALIT_SERVER,
  });
}

export async function getMediaUploadSignature(group: string): Promise<{
  signature: string;
  endpoint: string;
}> {
  const medialit = await getMediaLitClient();
  const signature = await medialit.getSignature({ group });

  return {
    signature,
    endpoint: medialit.endpoint,
  };
}

/** The group a file was uploaded under (the team's id, see
 * `getMediaUploadSignature`), or null when MediaLit has no such file. Without a
 * MediaLit key this install takes no uploads, so every file is someone else's,
 * for example an image an app that sends through SendLit hosts itself. */
export async function getMediaGroup(mediaId: string): Promise<string | null> {
  if (!process.env.MEDIALIT_APIKEY) return null;
  const medialit = await getMediaLitClient();
  try {
    return (await medialit.get(mediaId)).group ?? null;
  } catch (error) {
    if (/not found/i.test((error as Error).message)) return null;
    throw error;
  }
}

export async function sealMedia(mediaId: string): Promise<Record<string, string>> {
  const medialit = await getMediaLitClient();
  return (await medialit.seal(mediaId)) as unknown as Record<string, string>;
}

export async function deleteMedia(mediaId: string) {
  const medialit = await getMediaLitClient();
  await medialit.delete(mediaId);
}
