import { CallHandler, ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Observable } from 'rxjs';
import { Observable as RxObservable } from 'rxjs';
import { withRequestContext } from '@tbpsr/observability';
import type { AuthenticatedRequest } from './contracts.js';

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    http.getResponse<FastifyReply>().header('X-Request-Id', request.id);
    const actor = (request as Partial<AuthenticatedRequest>).actor;
    return new RxObservable((subscriber) =>
      withRequestContext(
        {
          requestId: request.id,
          ...(actor
            ? { companyId: actor.companyId, userId: actor.userId, sessionId: actor.sessionId }
            : {}),
        },
        () => next.handle().subscribe(subscriber),
      ),
    );
  }
}
