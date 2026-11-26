import "server-only";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";

/** Lectura local acotada desde descriptor; jamás escribe ni registra el contenido. */
export async function readDevelopmentFile(
  root: string,
  relative: string,
  maximum: number,
): Promise<string> {
  const directory = await realpath(root);
  const file = path.resolve(directory, relative);
  if (
    !file.startsWith(directory + path.sep) ||
    !Number.isInteger(maximum) ||
    maximum < 1 ||
    maximum > 65536
  ) {
    throw new Error("private_file_invalid");
  }
  let current = directory;
  for (const component of path.relative(directory, file).split(path.sep)) {
    current = path.join(current, component);
    if ((await lstat(current)).isSymbolicLink()) {
      throw new Error("private_file_link");
    }
  }
  const initial = await lstat(file, { bigint: true });
  if (!initial.isFile() || initial.size > BigInt(maximum) || (await realpath(file)) !== file) {
    throw new Error("private_file_invalid");
  }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat({ bigint: true });
    if (
      !before.isFile() ||
      before.dev !== initial.dev ||
      before.ino !== initial.ino ||
      before.size !== initial.size ||
      before.mtimeNs !== initial.mtimeNs ||
      before.ctimeNs !== initial.ctimeNs
    ) {
      throw new Error("private_file_changed");
    }
    const buffer = Buffer.alloc(maximum + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, null);
      if (!result.bytesRead) {
        break;
      }
      length += result.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const atPath = await lstat(file, { bigint: true });
    if (
      length > maximum ||
      BigInt(length) !== before.size ||
      [after, atPath].some(
        (value) =>
          !value.isFile() ||
          value.isSymbolicLink() ||
          value.dev !== before.dev ||
          value.ino !== before.ino ||
          value.size !== before.size ||
          value.mtimeNs !== before.mtimeNs ||
          value.ctimeNs !== before.ctimeNs,
      ) ||
      (await realpath(file)) !== file
    ) {
      throw new Error("private_file_changed");
    }
    return buffer.subarray(0, length).toString("utf8");
  } finally {
    await handle.close();
  }
}
