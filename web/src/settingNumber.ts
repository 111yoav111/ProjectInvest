/** A number typed into Settings, read when it is saved: "2.5" and "2,5" both work. Empty is null when the field may be
 *  empty; anything else that is not a number above 0 is an error that names the field, never a wrong value. */
export function settingNumber(text: string, label: string, optional = false): number | null {
  if (!text.trim() && optional) return null;
  const v = /^\d+([.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace(",", ".")) : NaN;
  if (!(v > 0)) throw new Error(`${label}: ${text.trim() ? `"${text.trim()}" is not a number above 0.` : "enter a number."}`);
  return v;
}
