window.PhotoZip = (() => {
  'use strict';
  const table = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });
  const pause = () => new Promise(resolve => setTimeout(resolve, 0));
  async function checksum(bytes, cancelled) {
    let crc = 0xffffffff;
    for (let start = 0; start < bytes.length; start += 1048576) {
      if (cancelled()) throw new Error('已取消打包。');
      const end = Math.min(start + 1048576, bytes.length);
      for (let i = start; i < end; i++) crc = table[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
      await pause();
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  // Store images without recompression; UTF-8 names and CRC32 work with macOS Archive Utility.
  async function create(entries, progress, cancelled) {
    const parts = [], directory = [], encoder = new TextEncoder(), now = new Date();
    const date = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    let offset = 0, directorySize = 0;
    for (const [index, entry] of entries.entries()) {
      progress(index + 1, entries.length);
      const name = encoder.encode(entry.filename), size = entry.blob.size;
      const crc = await checksum(new Uint8Array(await entry.blob.arrayBuffer()), cancelled);
      const local = new Uint8Array(30 + name.length), l = new DataView(local.buffer);
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(6, 0x800, true);
      l.setUint16(10, time, true); l.setUint16(12, date, true); l.setUint32(14, crc, true);
      l.setUint32(18, size, true); l.setUint32(22, size, true); l.setUint16(26, name.length, true); local.set(name, 30);
      const central = new Uint8Array(46 + name.length), c = new DataView(central.buffer);
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x800, true);
      c.setUint16(12, time, true); c.setUint16(14, date, true); c.setUint32(16, crc, true);
      c.setUint32(20, size, true); c.setUint32(24, size, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true); central.set(name, 46);
      parts.push(local, entry.blob); directory.push(central); directorySize += central.length; offset += local.length + size;
    }
    if (cancelled()) throw new Error('已取消打包。');
    const end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
    e.setUint32(12, directorySize, true); e.setUint32(16, offset, true);
    return new Blob([...parts, ...directory, end], { type: 'application/zip' });
  }
  return { create };
})();
