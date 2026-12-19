import type { ConflictPayload } from '@blanket-run/shared';

export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public payload?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class ConflictError extends AppError {
  constructor(conflictPayload: ConflictPayload) {
    super(409, conflictPayload.message, conflictPayload as unknown as Record<string, unknown>);
    this.name = 'ConflictError';
  }
}
