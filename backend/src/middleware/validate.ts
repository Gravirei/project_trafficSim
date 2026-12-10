import { Request, Response, NextFunction } from 'express';
import { ZodTypeAny, ZodError } from 'zod';

type Schemas = {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
};

/**
 * Express middleware that validates `body`, `query`, and `params` against
 * provided zod schemas. On success, the parsed (and transformed) value
 * replaces the original. On failure, responds 400 with structured details.
 */
export function validate(schemas: Schemas) {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      if (schemas.query) {
        // Express 5 defines `query` as a getter on the prototype, and reading it
        // hands back a fresh object each time — so assigning onto what it
        // returns is thrown away. Shadow it with an own property instead, which
        // is what makes the defaults and coercions in the schema take effect.
        const parsed = schemas.query.parse(req.query);
        Object.defineProperty(req, 'query', {
          value: parsed,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
      if (schemas.params) {
        // params is always defined for matched routes, but typing requires a cast
        const parsed = schemas.params.parse(req.params) as Record<string, string>;
        Object.assign(req.params, parsed);
      }
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        res.status(400).json({
          error: 'Validation failed',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
        return;
      }
      next(err);
    }
  };
}
