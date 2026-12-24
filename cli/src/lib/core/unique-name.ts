/** A name that no other call gives, in this process or another one, on this machine or another
 *  one. It is no secret. `node:crypto` takes longer to load than all the work of a hook. */
export function uniqueName(): string {
  const random = Math.random().toString(36).slice(2);
  return `${process.pid}-${process.hrtime.bigint().toString(36)}-${random}`;
}
