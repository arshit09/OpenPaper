/** Thrown for user-facing validation failures (become MCP error results). */
export class OpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpError';
  }
}
