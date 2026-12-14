import {
  emailDomain,
  isDisposableDomain,
  isFreeEmailDomain,
  isRoleAddress,
} from "@codelitdev/platform/email-domains";

/** Counts of free, role and disposable addresses, for import reviews. The
 * lists live in `@codelitdev/platform/email-domains`, shared by every product. */
export function classifyEmails(emails: string[]) {
  let free = 0;
  let role = 0;
  let disposable = 0;
  for (const email of emails) {
    const domain = emailDomain(email);
    if (isFreeEmailDomain(domain)) free++;
    if (isRoleAddress(email)) role++;
    if (isDisposableDomain(domain)) disposable++;
  }
  return { total: emails.length, free, role, disposable };
}
