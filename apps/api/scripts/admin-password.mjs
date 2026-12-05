import { Buffer } from "node:buffer";
import { randomBytes, scryptSync } from "node:crypto";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const password = Buffer.concat(chunks)
  .toString("utf8")
  .replace(/\r?\n$/, "");
if (password.length < 6 || password.length > 256)
  throw new Error("Supply a password of 6 to 256 characters via stdin.");
const salt = randomBytes(32);
process.stdout.write(
  "scrypt:" +
    salt.toString("hex") +
    ":" +
    scryptSync(password, salt, 64).toString("hex") +
    "\n",
);
