<script lang="ts">
  // family fork: a row that opens a page below this one (People's Unidentified, Unidentified's Hidden)
  import { Icon, Text } from '@immich/ui';
  import { mdiChevronRight } from '@mdi/js';

  type Props = { href: string; label: string; detail?: string };
  let { href, label, detail }: Props = $props();
</script>

<a
  {href}
  class="flex min-h-13 items-center gap-3 rounded-2xl bg-gray-100 px-4 py-3 transition-colors hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
>
  <span class="flex-1"><Text fontWeight="medium">{label}</Text></span>
  {#if detail}
    <Text color="muted">{detail}</Text>
  {/if}
  <Icon icon={mdiChevronRight} size="1.25em" class="text-gray-500" />
</a>
