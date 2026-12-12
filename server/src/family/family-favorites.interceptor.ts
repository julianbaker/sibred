import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, mergeMap } from 'rxjs';
import { familyApplyFavorites, familyMaskMotionIds, familyMaskStackSummaries } from 'src/family/family-favorites.js';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { FamilyRepository } from 'src/family/family.repository.js';
import { AuthenticatedRequest } from 'src/middleware/auth.guard.js';

/** family fork: every photo in a response carries the signed-in family member's own favorite. */
@Injectable()
export class FamilyFavoritesInterceptor implements NestInterceptor {
  constructor(private family: FamilyRepository) {}

  intercept(context: ExecutionContext, next: CallHandler<unknown>): Observable<unknown> {
    if (!isFamilyEnabled() || context.getType() !== 'http') {
      return next.handle();
    }

    const { user: auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return next.handle().pipe(
      mergeMap(async (body) => {
        await familyApplyFavorites({ family: this.family }, auth, body);
        await familyMaskMotionIds({ family: this.family }, auth, body);
        await familyMaskStackSummaries({ family: this.family }, auth, body);
        return body;
      }),
    );
  }
}
