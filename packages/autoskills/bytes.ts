/** Bound storage by payload size even if a stream yields many tiny fragments. */
export class BoundedBytes {
  private readonly limit: number;
  private storage = Buffer.alloc(0);
  private length = 0;

  constructor(limit: number) {
    this.limit = limit;
  }

  append(chunk: Uint8Array): boolean {
    const next = this.length + chunk.length;
    if (next > this.limit) return false;
    if (next > this.storage.length) {
      // Single-chunk messages use their exact size. Larger streams grow geometrically.
      const capacity = Math.min(this.limit, Math.max(next, this.storage.length * 2));
      const larger = Buffer.allocUnsafe(capacity);
      this.storage.copy(larger, 0, 0, this.length);
      this.storage = larger;
    }
    this.storage.set(chunk, this.length);
    this.length = next;
    return true;
  }

  bytes() {
    return this.storage.subarray(0, this.length);
  }
}
