import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../fixtures/synthetic/audio/", import.meta.url));
mkdirSync(root, { recursive: true });
const rate = 8000;
for (let index = 1; index <= 30; index += 1) {
  const samples = rate / 4;
  const data = Buffer.alloc(samples);
  for (let i = 0; i < samples; i += 1) data[i] = 128 + Math.round(36 * Math.sin((2 * Math.PI * (220 + index * 3) * i) / rate));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate, 28); header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34);
  header.write("data", 36); header.writeUInt32LE(data.length, 40);
  writeFileSync(join(root, `case-${String(index).padStart(2, "0")}.wav`), Buffer.concat([header, data]));
}
console.log("wrote 30 deterministic synthetic WAV fixtures");
