import { sql, type RawBuilder } from 'kysely';

/**
The family's two shared rules for a person's picture, written once as SQL and used wherever a cover is chosen,
checked, cut, written or served.

Effective kind: a person is a pet when the family set `kind = 'pet'`, or, with no kind set, when every live face
found for them is a pet's (one stray pet box assigned to a person by hand doesn't turn them into a pet; a
soft-deleted face counts for nothing). `isPetKind` (family-relations) and the `hasPetFaces` the family list
reports are the same rule. `group` is a SQL reference to the person group id.
*/
export const isPetGroup = (group: RawBuilder<unknown>) =>
  sql<boolean>`exists (
    select 1 from "family_person" kp
    where kp."personGroupId" = ${group}
      and (kp."kind" = 'pet' or (kp."kind" is null
        and exists (select 1 from "asset_face" kf where kf."personGroupId" = kp."personGroupId"
          and kf."deletedAt" is null and kf."sourceType"::text = 'pet')
        and not exists (select 1 from "asset_face" kf where kf."personGroupId" = kp."personGroupId"
          and kf."deletedAt" is null and kf."sourceType"::text <> 'pet')))
  )`;

/**
A face the whole family may see as someone's picture: still there, visible, and theirs; on a live photo in the
timeline or archive of a family member (never Locked, Hidden or in the trash); and of the person's kind (a pet's
picture is a pet's face, a person's is a person's). `family` is the family id (a value or a SQL reference), `face`
and `group` are SQL references to the face id and the person group it must belong to.
*/
export const shareableFace = (
  family: string | RawBuilder<unknown>,
  face: RawBuilder<unknown>,
  group: RawBuilder<unknown>,
) =>
  sql<boolean>`exists (
    select 1 from "asset_face" sf
    join "asset" sa on sa."id" = sf."assetId"
    join "family_member" sm on sm."userId" = sa."ownerId" and sm."familyId" = ${family}
    where sf."id" = ${face} and sf."personGroupId" = ${group}
      and sf."deletedAt" is null and sf."isVisible" is true
      and sa."deletedAt" is null and sa."visibility" in ('timeline', 'archive')
      and (sf."sourceType"::text = 'pet') = ${isPetGroup(sql.ref('sf.personGroupId'))}
  )`;
