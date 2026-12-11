import { ExpressionBuilder, sql } from 'kysely';
import { DB } from 'src/schema/index.js';

/**
A `where` for a query on `user`: true unless a family admin removed this user. Removing a family member locks
their sign-in, so token lookups (sessions, API keys) fold this in and find no user, with the error an unknown
token gets. Passwords, OAuth and passkeys ask `isSignInLocked` instead.
*/
export const notRemovedFamilyMember = (eb: ExpressionBuilder<DB, 'user'>) =>
  eb.not(
    eb.exists(
      eb
        .selectFrom('family_member')
        .select(sql.lit(1).as('one'))
        .whereRef('family_member.userId', '=', 'user.id')
        .where('family_member.removedAt', 'is not', null),
    ),
  );
