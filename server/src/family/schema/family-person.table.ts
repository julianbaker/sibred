import {
  Check,
  Column,
  Index,
  CreateDateColumn,
  ForeignKeyColumn,
  Table,
  UpdateDateColumn,
  type Generated,
  type Timestamp,
} from '@immich/sql-tools';
import { UpdateIdColumn, UpdatedAtTrigger } from 'src/decorators.js';
import { FamilyTable } from 'src/family/schema/family.table.js';
import { AssetFaceTable } from 'src/schema/tables/asset-face.table.js';
import { PersonGroupTable } from 'src/schema/tables/person-group.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

/**
The family's one record of a person (a face-recognition person group): name, dates, hidden, cover face and its one
picture. There are no per-member copies. People without photos (ancestors) are person groups with no faces.
*/
@Table('family_person')
@Index({
  name: 'idx_family_person_name_trigram',
  using: 'gin',
  expression: 'f_unaccent("name") gin_trgm_ops',
})
@UpdatedAtTrigger('family_person_updatedAt')
@Check({ name: 'family_person_gender_chk', expression: `"gender" IS NULL OR "gender" IN ('female', 'male')` })
@Check({ name: 'family_person_kind_chk', expression: `"kind" IS NULL OR "kind" IN ('person', 'pet')` })
@Check({
  name: 'family_person_birth_format_chk',
  expression: String.raw`"birthDate" IS NULL OR "birthDate" ~ '^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$'`,
})
@Check({
  name: 'family_person_death_format_chk',
  expression: String.raw`"deathDate" IS NULL OR "deathDate" ~ '^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$'`,
})
// dates hold what's known ('1951', '1951-03', '1951-03-14'): a death counts from the last day it could
// have been, so "died March 1951" isn't before "born 14 March 1951"
@Check({
  name: 'family_person_dates_chk',
  expression: `"deathDate" IS NULL OR "birthDate" IS NULL OR (CASE length("deathDate") WHEN 4 THEN "deathDate" || '-12-31' WHEN 7 THEN "deathDate" || '-31' ELSE "deathDate" END) >= "birthDate"`,
})
export class FamilyPersonTable {
  @ForeignKeyColumn(() => PersonGroupTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  personGroupId!: string;

  @ForeignKeyColumn(() => FamilyTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', nullable: false })
  familyId!: string;

  @Column({ type: 'character varying', default: '' })
  name!: Generated<string>;

  /** As much as is known: 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD' (never padded to a made-up day). */
  @Column({ type: 'character varying', nullable: true })
  birthDate!: string | null;

  /** As much as is known: 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD'. */
  @Column({ type: 'character varying', nullable: true })
  deathDate!: string | null;

  /** Optional; only used for relation words like "grandmother" instead of "grandparent". */
  @Column({ type: 'character varying', nullable: true })
  gender!: string | null;

  /**
  "person" or "pet", when set by hand (a pet with no photos); null means worked out from the faces: a
  group whose faces were found by pet recognition is a pet.
  */
  @Column({ type: 'character varying', nullable: true })
  kind!: string | null;

  /** Hidden from the family's People lists (a stranger, say), for every member. Their name still shows on photos. */
  @Column({ type: 'boolean', default: false })
  isHidden!: Generated<boolean>;

  /** The face the person's one picture is cut from (their cover); null until they have a shareable face. */
  @ForeignKeyColumn(() => AssetFaceTable, { onDelete: 'SET NULL', nullable: true })
  faceAssetId!: string | null;

  /** The cropped picture file of the cover face; empty until the thumbnail job has written it. */
  @Column({ type: 'character varying', default: '' })
  thumbnailPath!: Generated<string>;

  @Column({ type: 'character varying', nullable: true })
  color!: string | null;

  /** Simple formatting: paragraphs, **bold**, *italic* and [links](https://...). */
  @Column({ type: 'text', nullable: true })
  bio!: string | null;

  /** The member account this person is ("this is me"). */
  @ForeignKeyColumn(() => UserTable, { onDelete: 'SET NULL', onUpdate: 'CASCADE', nullable: true, unique: true })
  linkedUserId!: string | null;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'SET NULL', onUpdate: 'CASCADE', nullable: true })
  updatedById!: string | null;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;

  @UpdateDateColumn()
  updatedAt!: Generated<Timestamp>;

  @UpdateIdColumn({ index: true })
  updateId!: Generated<string>;
}
