/** Copy and paste for menu buttons. The clipboard API is missing on plain-http pages (a LAN address). */

/** False if the player has to copy by hand (the text in `field` is selected for them; `show` puts it on the page if it isn't). */
export async function copyFrom(field: HTMLInputElement, show?: () => void): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(field.value);
    return true;
  } catch {
    show?.();
    field.focus();
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/** False if the browser won't let a page read the clipboard (`field` is focused for Ctrl+V). */
export async function pasteInto(field: HTMLInputElement): Promise<boolean> {
  try {
    field.value = (await navigator.clipboard.readText()).trim().slice(0, field.maxLength > 0 ? field.maxLength : undefined);
    return true;
  } catch {
    field.focus();
    field.select();
    return false;
  }
}
