import { ArgumentsHost, Catch, HttpException, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { logger } from '@tbpsr/observability';
import { ZodError } from 'zod';
import { AppError } from './contracts.js';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<FastifyRequest>();
    const reply = context.getResponse<FastifyReply>();
    const rawDatabaseCode =
      typeof exception === 'object' && exception !== null && 'code' in exception
        ? (exception as { code?: unknown }).code
        : undefined;
    const databaseCode =
      typeof rawDatabaseCode === 'string' || typeof rawDatabaseCode === 'number'
        ? String(rawDatabaseCode)
        : '';
    const databaseError =
      databaseCode === '23505'
        ? new AppError(409, 'DUPLICATE_BUSINESS_KEY', 'A unique business value already exists')
        : databaseCode === '23P01'
          ? new AppError(409, 'STATE_CONFLICT', 'An effective range overlaps an existing record')
          : databaseCode === '23503'
            ? new AppError(409, 'STATE_CONFLICT', 'The resource is still referenced')
            : databaseCode === '23514'
              ? new AppError(422, 'BUSINESS_RULE_VIOLATION', 'A locked data rule was violated')
              : databaseCode === '22P02'
                ? AppError.validation('request', 'INVALID_VALUE', 'A supplied value is invalid')
                : databaseCode === '40001' || databaseCode === '40P01'
                  ? new AppError(
                      409,
                      'CONCURRENCY_CONFLICT',
                      'Concurrent change detected; retry safely',
                      true,
                    )
                  : null;
    const frameworkError =
      exception instanceof HttpException
        ? new AppError(
            exception.getStatus(),
            exception.getStatus() === 404 ? 'RESOURCE_NOT_FOUND' : 'HTTP_REQUEST_REJECTED',
            exception.getStatus() === 404 ? 'Resource not found' : 'Request rejected',
          )
        : null;
    const error =
      exception instanceof AppError
        ? exception
        : exception instanceof ZodError
          ? new AppError(
              422,
              'VALIDATION_FAILED',
              'One or more fields are invalid',
              false,
              exception.issues.map((issue) => ({
                field: issue.path.join('.') || 'body',
                code: issue.code.toUpperCase(),
                message: issue.message,
              })),
            )
          : (databaseError ??
            frameworkError ??
            new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred', false));
    if (
      !(exception instanceof AppError) &&
      !(exception instanceof ZodError) &&
      !databaseError &&
      !frameworkError
    ) {
      logger.error({ err: exception, request_id: request.id }, 'unhandled request error');
    }
    reply.header('X-Request-ID', request.id);
    if (error.code === 'AUTH_RATE_LIMITED' && error.retryAfterSeconds !== undefined) {
      reply.header('Retry-After', String(error.retryAfterSeconds));
    }
    void reply.status(error.status).send({
      error: {
        code: error.code,
        message: error.message,
        field_errors: error.fieldErrors,
        ...(error.ruleCode ? { rule_code: error.ruleCode } : {}),
        retryable: error.retryable,
      },
      meta: { request_id: request.id, server_time: new Date().toISOString() },
    });
  }
}
