<script lang="ts">
  // family fork: shown next to disabled invite controls, to server admins only
  import { serverAddressSettingsRoute } from '#lib/family/server-address.svelte.ts';
  import { Button } from '@immich/ui';
</script>

<Button size="small" shape="round" variant="outline" href={serverAddressSettingsRoute()}>Set Server Address</Button>
