// Flat ZIP with stored entries. Recompression cannot help JPEG and PNG.
export async function photoAlbum(files: { name: string; dataUrl: string }[]): Promise<string> {
  if (!Array.isArray(files) || files.length < 1 || files.length > 36) throw new Error("Choose 1–36 photos.");
  const crc = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let n = i;
    for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
    crc[i] = n;
  }
  const blocks: BlobPart[] = [],
    index: BlobPart[] = [],
    seen = new Set<string>();
  let size = 0,
    offset = 0,
    indexBytes = 0;
  for (const { name, dataUrl } of files) {
    const normalized = typeof name === "string" && name.normalize("NFKC").toLowerCase();
    if (
      !normalized ||
      /^[. ]|[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(normalized) ||
      !/\.(jpe?g|png)$/.test(normalized) ||
      seen.has(normalized)
    )
      throw new Error("Choose distinct plain photo filenames.");
    seen.add(normalized);
    const filename = new TextEncoder().encode(name);
    const prefix = "data:image/" + (normalized.endsWith(".png") ? "png" : "jpeg") + ";base64,";
    if (
      filename.length > 180 ||
      typeof dataUrl !== "string" ||
      !dataUrl.startsWith(prefix) ||
      dataUrl.length - prefix.length > 44739244
    )
      throw new Error("Use PNG or JPEG files up to 32 MiB.");
    const binary = atob(dataUrl.slice(prefix.length));
    size += binary.length;
    if (binary.length > 32 * 1048576 || size > 96 * 1048576) throw new Error("Export a smaller album.");
    let sum = 0xffffffff;
    const bytes = new Uint8Array(binary.length);
    for (let j = 0; j < binary.length; j++) {
      const byte = binary.charCodeAt(j);
      bytes[j] = byte;
      sum = (sum >>> 8) ^ crc[(sum ^ byte) & 255]!;
    }
    const entry = new Uint8Array(30 + filename.length),
      v = new DataView(entry.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(4, 20, true);
    v.setUint16(6, 2048, true);
    v.setUint16(12, 33, true);
    v.setUint32(14, ~sum, true);
    v.setUint32(18, bytes.length, true);
    v.setUint32(22, bytes.length, true);
    v.setUint16(26, filename.length, true);
    entry.set(filename, 30);
    const record = new Uint8Array(46 + filename.length),
      r = new DataView(record.buffer);
    r.setUint32(0, 0x02014b50, true);
    r.setUint16(4, 20, true);
    record.set(entry.subarray(4, 30), 6);
    r.setUint32(42, offset, true);
    record.set(filename, 46);
    blocks.push(entry, bytes);
    index.push(record);
    offset += entry.length + bytes.length;
    indexBytes += record.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, index.length, true);
  end.setUint16(10, index.length, true);
  end.setUint32(12, indexBytes, true);
  end.setUint32(16, offset, true);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not prepare the album."));
    };
    reader.onerror = () => reject(new Error("Could not prepare the album."));
    reader.readAsDataURL(new Blob([...blocks, ...index, end], { type: "application/zip" }));
  });
}
