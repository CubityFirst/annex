import { useEffect, useState } from "react";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

interface UrlDialogProps {
  open: boolean;
  title: string;
  textLabel: string;
  textPlaceholder: string;
  urlPlaceholder: string;
  /** Completes the "contains spaces" hint: "it may not work as …". */
  usedAs: string;
  /** Text pre-filled from the editor selection when the dialog opened. */
  initialText: string;
  /** Focus the text field instead of the URL when the dialog opens. */
  focusText?: boolean;
  onClose: () => void;
  onSubmit: (value: { text: string; url: string }) => void;
}

/**
 * Dialog behind "Create link" and "Insert image". The URL input is deliberately `type="text"` (U2):
 * an internal docs tool wants relative links (`/docId`), same-page anchors
 * (`#heading`) and sibling paths (`./page`), all of which `type="url" required`
 * browser validation rejects. Validation is soft - a hint, never a block.
 */
export function UrlDialog({
  open,
  title,
  textLabel,
  textPlaceholder,
  urlPlaceholder,
  usedAs,
  initialText,
  focusText = false,
  onClose,
  onSubmit,
}: UrlDialogProps) {
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");

  useEffect(() => {
    if (open) {
      setText(initialText);
      setUrl("");
    }
  }, [open, initialText]);

  const trimmedUrl = url.trim();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedUrl) return;
    onSubmit({ text: text.trim(), url: trimmedUrl });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <DialogBody>
          <div className="flex flex-col gap-2">
            <Label htmlFor="url-dialog-text">{textLabel}</Label>
            <Input
              id="url-dialog-text"
              placeholder={textPlaceholder}
              value={text}
              onChange={(e) => setText(e.target.value)}
              autoFocus={focusText}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="url-dialog-url">URL</Label>
            <Input
              id="url-dialog-url"
              type="text"
              placeholder={urlPlaceholder}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              autoFocus={!focusText}
            />
            {trimmedUrl && /\s/.test(trimmedUrl) && (
              <p className="text-xs text-amber-600 dark:text-amber-500">
                This URL contains spaces - it may not work as {usedAs}.
              </p>
            )}
          </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!trimmedUrl}>Insert</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
