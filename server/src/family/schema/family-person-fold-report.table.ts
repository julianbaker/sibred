import {
  Column,
  CreateDateColumn,
  PrimaryGeneratedColumn,
  Table,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';

/**
What the upgrade that made `family_person` the only person record did with people who looked like duplicates: one row
per person folded into another (`folded`) and per person with the same name that was left alone for a human to look at
(`review`). Written once by the migration; `loggedAt` is set when the server wrote the row to its log.
*/
@Table('family_person_fold_report')
export class FamilyPersonFoldReportTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  /** `folded` or `review`. */
  @Column({ type: 'character varying' })
  action!: string;

  /** The person that was kept (for `review`, the one the other looks like). */
  @Column({ type: 'uuid' })
  keptPersonGroupId!: string;

  /** The person folded into it, or (for `review`) the one left alone. */
  @Column({ type: 'uuid' })
  otherPersonGroupId!: string;

  @Column({ type: 'character varying' })
  name!: string;

  @Column({ type: 'character varying', nullable: true })
  birthDate!: string | null;

  @Column({ type: 'integer', default: 0 })
  facesMoved!: Generated<number>;

  @Column({ type: 'text' })
  detail!: string;

  @Column({ type: 'timestamp with time zone', nullable: true })
  loggedAt!: Timestamp | null;
}
