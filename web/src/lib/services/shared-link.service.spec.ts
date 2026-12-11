import { readPreloadedQuery } from '#lib/queries/client.js';
import { asUrl, toExternalUrl } from '#lib/services/shared-link.service.ts';
import { factory } from '#test/unit/factories.ts';

vi.mock(import('#lib/queries/client.js'), async (importOriginal) => ({
  ...(await importOriginal()),
  readPreloadedQuery: vi.fn().mockReturnValue({ server: { externalDomain: 'http://localhost:2283' } }),
}));

describe('SharedLinkService', () => {
  describe('asUrl', () => {
    it('should properly encode characters in slug', () => {
      expect(asUrl(factory.sharedLink({ slug: 'foo/bar' }))).toBe('http://localhost:2283/s/foo%2Fbar');
    });
  });

  describe('toExternalUrl', () => {
    it('should put the external domain in front of a path', () => {
      expect(toExternalUrl('/invite/abc')).toBe('http://localhost:2283/invite/abc');
    });

    it('should ignore a trailing slash on the external domain', () => {
      vi.mocked(readPreloadedQuery).mockReturnValueOnce({ server: { externalDomain: 'https://photos.example.com/' } });
      expect(toExternalUrl('/invite/abc')).toBe('https://photos.example.com/invite/abc');
    });

    it('should use the page address when no external domain is set', () => {
      vi.mocked(readPreloadedQuery).mockReturnValueOnce({ server: { externalDomain: '' } });
      expect(toExternalUrl('/invite/abc')).toBe(`${location.origin}/invite/abc`);
    });
  });
});
