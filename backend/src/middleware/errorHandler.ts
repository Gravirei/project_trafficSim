import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../lib/errors';
import { logger } from '../config/logger';

export function errorHandler(err: Error, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.requestId;

  if (err instanceof AppError) {
    logger.warn({ err, requestId, statusCode: err.statusCode }, err.message);
    res.status(err.statusCode).json({ error: err.message, code: err.code, requestId });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      requestId,
    });
    return;
  }

  // Body parser rejections carry a status; surface the real one instead of 500.
  const status =
    (err as { status?: number; statusCode?: number }).status ??
    (err as { statusCode?: number }).statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: 'Request rejected', requestId });
    return;
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    res.status(401).json({ error: 'Invalid or expired token', requestId });
    return;
  }

  // Full details stay in server logs. Never return err.message/stack to the
  // client — even in development — because DB/JWT internals can leak there.
  logger.error({ err, requestId, stack: err.stack }, 'Unhandled error');
  res.status(500).json({ error: 'Internal server error', requestId });
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: 'Route not found' });
}
