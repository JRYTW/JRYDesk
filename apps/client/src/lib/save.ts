/** Hands a file to the user. Must run inside a user gesture; iOS only saves in direct response to a tap. */
export function saveBlob(blob: Blob, name: string): void {
  const file = new File([blob], name, { type: blob.type });
  // The share sheet can save to Photos, but it only exists on https. A PC with a mouse has a folder for downloads.
  if (matchMedia('(any-pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) void navigator.share({ files: [file] }).catch(() => {});
  else downloadBlob(blob, name);
}

export function downloadBlob(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  // Saving may still be reading it.
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** In a new tab, where the browser can print it. Only for types that safeMime() lets through. */
export function openBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  if (window.open(url, '_blank')) setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
  else {
    URL.revokeObjectURL(url);
    saveBlob(blob, name);
  }
}

/** Needs https and a user gesture. */
export async function copyImage(png: Blob): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return true;
  } catch {
    return false;
  }
}
export const canCopyImage = (): boolean => typeof ClipboardItem !== 'undefined' && !!navigator.clipboard?.write;

/** Several files arrive as one zip. */
export const savedName = (name: string, blob: Blob): string => (blob.type === 'application/zip' && !/\.zip$/i.test(name) ? `${name}.zip` : name);
