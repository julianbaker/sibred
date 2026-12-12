import {
  Column,
  CreateDateColumn,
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
export class FamilyPendingFileDeletionTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @Column({ type: 'text', unique: true })
  path!: string;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;
}
