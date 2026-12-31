/** Formatting of a computer id while it is being typed: 123 456 789. */
export function formatPartialId(input: string): string {
  return input.replace(/\D/g, '').slice(0, 9).replace(/(\d{3})(?=\d)/g, '$1 ');
}

/** Caret position in a formatted id that follows the given number of digits. */
export function digitCaret(formatted: string, digits: number): number {
  let i = 0;
  while (digits > 0 && i < formatted.length) if (/\d/.test(formatted[i++]!)) digits--;
  return i;
}
