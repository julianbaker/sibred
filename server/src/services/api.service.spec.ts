import { NextFunction, Request, Response } from 'express';
import { vitest } from 'vitest';
import { ConfigRepository } from 'src/repositories/config.repository.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { ApiService } from 'src/services/api.service.js';
import { newConfigRepositoryMock } from 'test/repositories/config.repository.mock.js';

const serve = (url: string) => {
  const logger = { setContext: vitest.fn(), warn: vitest.fn() } as unknown as LoggingRepository;
  const sut = new ApiService(newConfigRepositoryMock() as unknown as ConfigRepository, logger);
  const res = { status: vitest.fn(), type: vitest.fn(), header: vitest.fn(), send: vitest.fn() };
  res.status.mockReturnValue(res);
  res.type.mockReturnValue(res);
  res.header.mockReturnValue(res);
  const request = { url, method: 'GET', accepts: () => 'text/html' } as unknown as Request;
  sut.ssr([])(request, res as unknown as Response, vitest.fn() as NextFunction);
  return res;
};

describe(ApiService.name, () => {
  describe('ssr', () => {
    it('should serve a page', () => {
      const res = serve('/photos');
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it.each(['/share/some-key', '/s/some-slug'])(
      'should refuse a share page (%s), even for a link made before',
      (url) => {
        const res = serve(url);
        expect(res.status).toHaveBeenCalledWith(404);
      },
    );
  });
});
