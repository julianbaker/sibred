import { Reflector } from '@nestjs/core';
import { IntegrityAdminController } from 'src/controllers/integrity-admin.controller.js';
import { JobController } from 'src/controllers/job.controller.js';
import { QueueController } from 'src/controllers/queue.controller.js';
import { MetadataKey } from 'src/enum.js';

// family fork: integrity reports and downloads and job queue inspection are the server admin's tools (an explicit
// exception to the family read rule, see family/READ_RULE_AUDIT.md). Only a server admin (`user.isAdmin`) reaches
// them: not a family member, and not a family admin who is not also the server admin.
describe('server admin tools', () => {
  for (const controller of [IntegrityAdminController, JobController, QueueController]) {
    it(`${controller.name}: every route is for server admins only`, () => {
      const handlers = Object.getOwnPropertyNames(controller.prototype).filter((name) => name !== 'constructor');
      expect(handlers.length).toBeGreaterThan(0);
      for (const name of handlers) {
        const options = new Reflector().get<{ admin?: boolean; public?: boolean }>(
          MetadataKey.AuthRoute,
          (controller.prototype as unknown as Record<string, () => void>)[name],
        );
        expect(options, `${controller.name}.${name}`).toMatchObject({ admin: true });
        expect(options.public).not.toBe(true);
      }
    });
  }
});
