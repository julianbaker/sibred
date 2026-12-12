import {
  Column,
  CreateDateColumn,
  Index,
  PrimaryGeneratedColumn,
  Table,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';

/**
A file that must leave the disk because the photo it belonged to is gone. The path is written in the same
transaction that deletes the photo row, and removed only after the file is deleted (or found missing), so a
crash or a failed unlink leaves a record the nightly job retries instead of an orphaned file.
*/
@Table('family_pending_file_deletion')
@Index({ columns: ['lastAttemptAt'] })
export class FamilyPendingFileDeletionTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @Column({ type: 'text', unique: true })
  path!: string;

  /** The photo the file belonged to (gone by now, so no foreign key). */
  @Column({ type: 'uuid', nullable: true })
  assetId!: string | null;

  /** Failed delete attempts. After ten the file is no longer retried (the row stays, so an admin can see it). */
  @Column({ type: 'integer', default: 0 })
  attempts!: Generated<number>;

  @Column({ type: 'timestamp with time zone', nullable: true })
  lastAttemptAt!: Timestamp | null;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;
}
