import { apiFetchJson } from "@/lib/apiFetch";

export type LogoVariant = "square" | "wide";

/** Error text for a picked logo file, or null when it is fine. Mirrors the
 *  server's allow-list. */
export function validateLogoFile(file: File): string | null {
  const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  if (!allowed.includes(file.type)) return "Invalid file type. Allowed: JPEG, PNG, WebP, GIF.";
  if (file.size > 2 * 1024 * 1024) return "File too large. Maximum size is 2MB.";
  return null;
}

/** Upload one branding variant; `data` is the updated project row. */
export function uploadSiteLogo<T>(projectId: string, variant: LogoVariant, file: Blob, filename: string) {
  const form = new FormData();
  form.append("file", file, filename);
  return apiFetchJson<T>(`/api/projects/${projectId}/logo/${variant}`, { method: "POST", body: form });
}
