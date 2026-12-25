// decodeURIComponent throws on a stray "%" ("100%-growth.md"), which people do
// type in links. Such text was never encoded, so use it as it is.
export function safeDecode(text: string): string {
  try { return decodeURIComponent(text); } catch { return text; }
}
