export * as ComputerPng from "./png.js"

import { crc32, deflateSync } from "node:zlib"

/** Encodes 32-bit BGRX pixels, as Windows bitmaps store them, as an opaque PNG. */
export function encode(pixels: Uint8Array, width: number, height: number) {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  let target = 0
  for (let y = 0; y < height; y++) {
    target++
    for (let source = y * width * 4; source < (y + 1) * width * 4; source += 4) {
      rows[target++] = pixels[source + 2]
      rows[target++] = pixels[source + 1]
      rows[target++] = pixels[source]
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ])
}

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data])
  const result = Buffer.alloc(body.length + 8)
  result.writeUInt32BE(data.length, 0)
  result.set(body, 4)
  result.writeUInt32BE(crc32(body), body.length + 4)
  return result
}
