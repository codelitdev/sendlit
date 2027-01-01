/** The domain of a From address as the API uses it. Lowercase matters: IAM
 * policies are case-sensitive, and SendLit asks AWS for the lowercase name. */
export function sendingDomainOf(email: string | null | undefined): string | null {
  return email?.trim().split("@")[1]?.toLowerCase().replace(/\.$/, "") || null;
}
