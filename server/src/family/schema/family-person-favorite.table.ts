import { CreateDateColumn, ForeignKeyColumn, Table, type Generated, type Timestamp } from '@immich/sql-tools';
import { PersonGroupTable } from 'src/schema/tables/person-group.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

/**
A person one member starred. Starring is personal (owner 2026-12-11): each member has their own starred people,
like their bookmarks, and nobody else sees them. Hiding a person is the family's and lives on `family_person`.
*/
@Table('family_person_favorite')
export class FamilyPersonFavoriteTable {
  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  userId!: string;

  @ForeignKeyColumn(() => PersonGroupTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true, index: true })
  personGroupId!: string;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;
}
