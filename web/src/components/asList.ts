/** A report field that should be a list, as one: a report saved before the check may hold a single text instead. */
export const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : typeof v === "string" && v.trim() ? [v] : []);
