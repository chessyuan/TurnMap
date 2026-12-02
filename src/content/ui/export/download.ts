export function downloadBlob(doc: Document, blob: Blob, filename: string) {
  const address = URL.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = address;
  link.download = filename;
  doc.body.append(link);
  try { link.click(); } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(address), 1_000);
  }
}
