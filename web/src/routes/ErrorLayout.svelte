<script lang="ts">
  import Wordmark from '#lib/family/Wordmark.svelte';
  import { copyToClipboard } from '#lib/utils.ts';
  import { Card, CardBody, CardFooter, CardHeader, CardTitle, Icon, IconButton, Link, Text, VStack } from '@immich/ui';
  import { mdiAlarmLight, mdiCodeTags, mdiContentCopy } from '@mdi/js';
  import { t } from 'svelte-i18n';

  interface Props {
    error?: { message: string; code?: string | number; stack?: string } | undefined | null;
  }

  let { error = undefined }: Props = $props();

  const handleCopy = async () => {
    if (!error) {
      return;
    }

    await copyToClipboard(`${error.message} - ${error.code}\n${error.stack}`);
  };
</script>

<div class="flex h-dvh w-dvw flex-col">
  <section>
    <div class="flex place-items-center border-b px-6 py-4 dark:border-b-immich-dark-gray">
      <Link href="/photos">
        <Wordmark />
      </Link>
    </div>
  </section>

  <div class="flex w-full flex-1 place-content-center place-items-center overflow-hidden bg-black/30">
    <div class="max-w-[95vw]">
      <Card color="secondary">
        <CardHeader class="flex-row justify-between gap-12">
          <CardTitle tag="h1" size="medium" class="flex place-items-center gap-4 text-primary">
            <Icon icon={mdiAlarmLight} color="red" size="32" />
            {$t('error_title')}
          </CardTitle>
          <IconButton
            shape="round"
            color="primary"
            icon={mdiContentCopy}
            aria-label={$t('copy_error')}
            onclick={handleCopy}
          />
        </CardHeader>

        <CardBody class="flex flex-col gap-2">
          <Text color="danger">{error?.message} (HTTP {error?.code})</Text>
          {#if error?.stack}
            <label for="stacktrace">{$t('stacktrace')}</label>
            <pre id="stacktrace" class="text-xs">{error.stack}</pre>
          {/if}
        </CardBody>

        <CardFooter class="items-start">
          <Link href="https://docs.immich.app/guides/docker-help" class="flex grow basis-0 justify-center">
            <VStack>
              <Icon icon={mdiCodeTags} size="24" />
              <Text size="small" class="text-center">{$t('check_logs')}</Text>
            </VStack>
          </Link>
        </CardFooter>
      </Card>
    </div>
  </div>
</div>
