/** Update decisions may use a missing file as an answer. An unreadable file gives none. */
export function readIfPresent<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Node uses one code for all SQLite errors. The low byte identifies the cause. */
export function fileCode(error: unknown): string | undefined {
  const { code, errcode } = (error ?? {}) as { code?: string; errcode?: number };
  if (typeof errcode === "number") {
    switch (errcode & 255) {
      case 5:
      case 6:
        return "EBUSY";
      case 8:
        return "EROFS";
      case 10:
        return "EIO";
      case 13:
        return "ENOSPC";
      case 14:
        return "CANTOPEN";
    }
  }
  return code;
}

/** Wait at most two seconds for a short lock. Retry only the file operation, never a migration. */
export function retryFile<T>(operation: () => T): T {
  for (const delay of [40, 80, 160, 320, 640, 760]) {
    try {
      return operation();
    } catch (error) {
      if (!["EBUSY", "EPERM", "EACCES", "EIO", "CANTOPEN", "EROFS"].includes(fileCode(error) ?? ""))
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
    }
  }
  return operation();
}

export const readForStart = <T>(read: () => T): T | undefined =>
  readIfPresent(() => retryFile(read));
