import { familyMapStyles } from 'src/family/family-map.js';

describe(familyMapStyles.name, () => {
  it("uses OpenFreeMap instead of Immich's tile server", () => {
    expect(familyMapStyles()).toEqual({
      lightStyle: 'https://tiles.openfreemap.org/styles/liberty',
      darkStyle: 'https://tiles.openfreemap.org/styles/dark',
    });
  });
});
