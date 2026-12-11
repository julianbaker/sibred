import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { GenerateSql } from 'src/decorators.js';
import { DB } from 'src/schema/index.js';

/**
A server is one family, so face recognition has one scope for the whole server: one cluster group that every account
and every person group belongs to. The family's own group is the scope; before a family exists, the first account's.
*/
@Injectable()
export class ClusterGroupRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  /** The server's one recognition scope, created when there is none yet. */
  @GenerateSql()
  async getOrCreateScope(): Promise<string> {
    const existing = await this.db
      .selectFrom('cluster_group')
      .select('cluster_group.id')
      .where(({ eb, selectFrom }) =>
        eb(
          'cluster_group.id',
          '=',
          eb.fn.coalesce(
            selectFrom('family').select('family.clusterGroupId').orderBy('family.createdAt').limit(1),
            selectFrom('user').select('user.clusterGroupId').orderBy('user.createdAt').limit(1),
          ),
        ),
      )
      .executeTakeFirst();
    if (existing) {
      return existing.id;
    }

    const created = await this.db.insertInto('cluster_group').defaultValues().returning('id').executeTakeFirstOrThrow();
    return created.id;
  }
}
