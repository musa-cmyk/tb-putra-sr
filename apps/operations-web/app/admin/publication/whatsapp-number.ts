/** "0812-3456-7890" or "+62 812 …" becomes 62812…, the form the server accepts. */
export function whatsappNumber(value: string | null | undefined): string | null {
  const plain = (value ?? '').replace(/[\s().-]/gu, '').replace(/^\+/u, '');
  return plain.replace(/^0/u, '62') || null;
}
