import { toast } from "sonner";

// Runs an action with its busy flag set, showing a failure as a toast
// (`fallback` when what was thrown isn't an Error).
export async function runWithToast(
  setBusy: (busy: boolean) => void,
  fallback: string,
  action: () => Promise<void>,
): Promise<void> {
  setBusy(true);
  try {
    await action();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : fallback);
  } finally {
    setBusy(false);
  }
}
