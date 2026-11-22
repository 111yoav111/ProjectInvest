// The contact the SEC asks automated tools to name in every request (https://www.sec.gov/os/accessing-edgar-data).
// The user's own (Settings > Data sources) comes first. Otherwise the project's own contact in secContact.json is used,
// once the project has a mailbox of its own there: it must be a real mailbox the project owns, never a made-up address
// and never a personal one. While its email is empty, the SEC sources wait for the user's contact.
// The PC server reads the same file (backend/invest/disclosures/sec.py).
import project from "./secContact.json";

export const PROJECT_CONTACT: { name: string; email: string } = project;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const hasProjectContact = () => !!PROJECT_CONTACT.name.trim() && EMAIL.test(PROJECT_CONTACT.email.trim());
/** "Name email" for the User-Agent, or "" when there is no usable contact. */
export function contactOf(src?: { sec_contact_name?: string; sec_contact_email?: string } | null): string {
  const name = src?.sec_contact_name?.trim() ?? "", mail = src?.sec_contact_email?.trim() ?? "";
  if (name && EMAIL.test(mail)) return `${name} ${mail}`;
  return hasProjectContact() ? `${PROJECT_CONTACT.name.trim()} ${PROJECT_CONTACT.email.trim()}` : "";
}
