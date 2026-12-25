/** Null for a file or folder that is not there, or that another process takes at this moment. */
export const ifPresent = <T>(read: Promise<T>): Promise<T | null> =>
  read.catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
