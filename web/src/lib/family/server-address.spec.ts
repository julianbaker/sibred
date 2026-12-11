import { isHttpUrl } from '#lib/family/server-address.ts';

describe(isHttpUrl.name, () => {
  it('accepts http and https addresses', () => {
    expect(isHttpUrl('https://photos.example.com')).toBe(true);
    expect(isHttpUrl('http://192.168.1.2:2283')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isHttpUrl('photos.example.com')).toBe(false);
    expect(isHttpUrl('ftp://photos.example.com')).toBe(false);
    expect(isHttpUrl('data:text/plain,hello')).toBe(false);
    expect(isHttpUrl('null')).toBe(false);
    expect(isHttpUrl('https://')).toBe(false);
    expect(isHttpUrl('')).toBe(false);
  });
});
