<script lang="ts">
  // family fork: where a sign-in link sent before the app took only the server address lands. Those links carried
  // a one-time code that no longer does anything; this page offers the app through the sibred:// link that names
  // this server, and where to get the app.
  import AuthPageLayout from '#lib/components/layouts/AuthPageLayout.svelte';
  import { isMobileDevice, sibredSignInUrl } from '#lib/family/app-login.ts';
  import { Button, Link, Stack, Text } from '@immich/ui';
  import { onMount } from 'svelte';
  import type { PageData } from './$types';

  type Props = { data: PageData };
  let { data }: Props = $props();

  let mobile = $state(true);
  let appUrl = $state('');
  onMount(() => {
    mobile = isMobileDevice(navigator.userAgent, navigator.maxTouchPoints);
    appUrl = sibredSignInUrl(location.origin);
  });
</script>

<AuthPageLayout title={data.meta.title}>
  <Stack gap={4}>
    <Text>Open the sibred app on your iPhone. It opens ready to sign in to this photo library.</Text>

    {#if mobile}
      <Button href={appUrl} shape="round" size="large" fullWidth>Open in sibred</Button>
      {#if data.storeUrl}
        <Text size="small">
          Don't have the app yet? <Link href={data.storeUrl}>Get the app</Link>, then come back and tap Open in sibred.
        </Text>
      {/if}
    {:else}
      <Text>Open this page on your iPhone, or scan the QR code shown on the website with your iPhone camera.</Text>
      {#if data.storeUrl}
        <Text size="small"><Link href={data.storeUrl}>Get the app</Link></Text>
      {/if}
    {/if}
  </Stack>
</AuthPageLayout>
