# sibred

**sibred** is a family photo library: one shared library for a whole family, with a family tree,
people with bios and relations, comments on photos, and invite links. It is a fork of
[Immich](https://github.com/immich-app/immich) and is **built on Immich**: almost everything here is
Immich's work, used under the GNU AGPL v3. The family features live in `server/src/family`,
`web/src/routes/(user)/family` and `web/src/lib/family`; `family/upstream-touches.md` lists every
Immich file the fork changes.

<p align="center">
  <a href="https://opensource.org/license/agpl-v3"><img src="https://img.shields.io/badge/License-AGPL_v3-blue.svg?color=3F51B5&style=for-the-badge&label=License&logoColor=000000&labelColor=ececec" alt="License: AGPLv3"></a>
</p>

> [!WARNING]
> Always follow a [3-2-1](https://www.backblaze.com/blog/the-3-2-1-backup-strategy/) backup plan for your precious photos and videos!

## What sibred adds

- One shared library: every member sees the same photos, people and albums.
- A family tree built on face-recognition people, with bios, birth dates and relations.
- Comments and likes on photos, and a family activity feed.
- Invite links, so relatives can join without an administrator creating each account.
- Recognition of family pets alongside people.
- Roles (administrator, member, viewer) that decide who can change what.

Everything else (uploading, search, maps, albums, face recognition, the admin tools) is Immich's.

## Running sibred

sibred runs from the images in this repository, on the same services Immich uses (PostgreSQL, Redis and
the stock machine-learning container).

- `docker/` has the compose files and `example.env`.
- `family/cutover.md` moves an existing Immich server to sibred, with a rehearsal and a rollback.
- `family/upgrade.md` brings in a new Immich release.

For anything that sibred has not changed, Immich's own documentation applies:
[docs.immich.app](https://docs.immich.app/), for example the
[environment variables](https://docs.immich.app/install/environment-variables) and
[hardware acceleration](https://docs.immich.app/features/ml-hardware-acceleration).

## Repository layout

| Folder                   | Contents                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `server/`                | The API and background jobs (NestJS). Family code is in `server/src/family`.                          |
| `web/`                   | The web app (SvelteKit). Family pages are in `web/src/routes/(user)/family` and `web/src/lib/family`. |
| `machine-learning/`      | Immich's machine-learning service, unchanged.                                                         |
| `open-api/`, `packages/` | The generated API specification and SDK.                                                              |
| `docker/`                | Compose files and example environment.                                                                |
| `family/`                | Notes for running and upgrading sibred.                                                               |
| `i18n/`                  | Translations.                                                                                         |

## Built on Immich

sibred would not exist without [Immich](https://immich.app) and its
[contributors](https://github.com/immich-app/immich/graphs/contributors). Immich is released under the
GNU AGPL v3, and so is sibred. Questions about the parts that come from Immich are best checked against
Immich's documentation first.

## License

[GNU AGPL v3](LICENSE).
