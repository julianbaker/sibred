import * as React from 'react';
import { Link, Text } from 'react-email';

export const ImmichFooter = () => (
  <Text className="text-center text-sm text-immich-footer">
    sibred is built on <Link href="https://immich.app">Immich</Link>, which is available under the GNU AGPL v3 license.
  </Text>
);
