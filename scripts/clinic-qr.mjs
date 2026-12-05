import qrcode from "./vendor/qrcode-generator-1.4.4.js";

const url = process.argv[2];
if (url === undefined || url.trim().length === 0) {
  console.error("usage: clinic-qr.mjs <url>");
  process.exit(2);
}

const qr = qrcode(0, "M");
qr.addData(url, "Byte");
qr.make();
process.stdout.write(`${qr.createASCII(2, 2)}\n`);
