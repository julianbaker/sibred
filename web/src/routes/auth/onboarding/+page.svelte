<script lang="ts">
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { createPreloadedQuery, queryClient } from '#lib/queries/client.ts';
  import { getServerConfigQuery } from '#lib/queries/server-info.query.ts';
  import { Route } from '#lib/route.ts';
  import { OnboardingRole } from '#lib/types.ts';
  import { setUserOnboarding, updateAdminOnboarding } from '@immich/sdk';
  import {
    mdiCloudCheckOutline,
    mdiHarddisk,
    mdiIncognito,
    mdiServerOutline,
    mdiThemeLightDark,
    mdiTranslate,
  } from '@mdi/js';
  import { t } from 'svelte-i18n';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import OnboardingBackup from './OnboardingBackup.svelte';
  import OnboardingCard from './OnboardingCard.svelte';
  import OnboardingHello from './OnboardingHello.svelte';
  import OnboardingLocale from './OnboardingLanguage.svelte';
  import OnboardingServerAddress from './OnboardingServerAddress.svelte';
  import OnboardingServerPrivacy from './OnboardingServerPrivacy.svelte';
  import OnboardingStorageTemplate from './OnboardingStorageTemplate.svelte';
  import OnboardingTheme from './OnboardingTheme.svelte';
  import OnboardingUserPrivacy from './OnboardingUserPrivacy.svelte';

  const query = createPreloadedQuery(getServerConfigQuery);
  const serverConfig = $derived(query.data);

  interface OnboardingStep {
    name: string;
    component:
      | typeof OnboardingHello
      | typeof OnboardingTheme
      | typeof OnboardingStorageTemplate
      | typeof OnboardingServerAddress
      | typeof OnboardingServerPrivacy
      | typeof OnboardingUserPrivacy
      | typeof OnboardingLocale;
    role: OnboardingRole;
    title?: string;
    icon?: string;
  }

  const onboardingSteps: OnboardingStep[] = $derived([
    { name: 'hello', component: OnboardingHello, role: OnboardingRole.USER },
    {
      name: 'theme',
      component: OnboardingTheme,
      role: OnboardingRole.USER,
      title: $t('theme'),
      icon: mdiThemeLightDark,
    },
    {
      name: 'language',
      component: OnboardingLocale,
      role: OnboardingRole.USER,
      title: $t('language'),
      icon: mdiTranslate,
    },
    {
      name: 'server_address',
      component: OnboardingServerAddress,
      role: OnboardingRole.SERVER,
      title: $t('server_address'),
      icon: mdiServerOutline,
    },
    {
      name: 'server_privacy',
      component: OnboardingServerPrivacy,
      role: OnboardingRole.SERVER,
      title: $t('server_privacy'),
      icon: mdiIncognito,
    },
    {
      name: 'user_privacy',
      component: OnboardingUserPrivacy,
      role: OnboardingRole.USER,
      title: $t('user_privacy'),
      icon: mdiIncognito,
    },
    {
      name: 'storage_template',
      component: OnboardingStorageTemplate,
      role: OnboardingRole.SERVER,
      title: $t('admin.storage_template_settings'),
      icon: mdiHarddisk,
    },
    {
      name: 'backup',
      component: OnboardingBackup,
      role: OnboardingRole.SERVER,
      title: $t('admin.backup_onboarding_title'),
      icon: mdiCloudCheckOutline,
    },
  ]);

  // set while a step is being left, so the buttons stay locked and the page doesn't jump when the setup completes
  let leaving = $state(false);
  let finishing = $state(false);

  const index = $derived.by(() => {
    const stepState = page.url.searchParams.get('step');
    // only a step this person is meant to see (a member can't open the server steps by typing the address)
    const temporaryIndex = onboardingSteps.findIndex(
      (step) => step.name === stepState && (finishing || shouldRunStep(step.role)),
    );
    return temporaryIndex === -1 ? 0 : temporaryIndex;
  });
  let userRole = $derived(
    authManager.user.isAdmin && !serverConfig.isOnboarded ? OnboardingRole.SERVER : OnboardingRole.USER,
  );

  let onboardingStepCount = $derived(onboardingSteps.filter((step) => shouldRunStep(step.role)).length);
  let onboardingProgress = $derived(
    onboardingSteps.filter((step, i) => shouldRunStep(step.role) && i <= index).length - 1,
  );

  const shouldRunStep = (stepRole: OnboardingRole) => {
    return (
      stepRole === OnboardingRole.USER ||
      (stepRole === OnboardingRole.SERVER && userRole === OnboardingRole.SERVER && !serverConfig.isOnboarded)
    );
  };

  const previousStepIndex = $derived(onboardingSteps.findLastIndex((step, i) => shouldRunStep(step.role) && i < index));

  const nextStepIndex = $derived(onboardingSteps.findIndex((step, i) => shouldRunStep(step.role) && i > index));

  // the current step may hold something to save or check before leaving (family fork: the server address)
  let stepRef = $state<object>();
  const canLeaveStep = async () =>
    (await (stepRef as { beforeLeave?: () => Promise<boolean> } | undefined)?.beforeLeave?.()) !== false;

  const handleNextClicked = async () => {
    if (leaving) {
      return;
    }
    leaving = true;
    try {
      // decided before anything is awaited, so a slow save can't change where this click goes
      const destination = onboardingSteps[nextStepIndex]?.name;
      if (!(await canLeaveStep())) {
        return;
      }

      if (destination === undefined) {
        finishing = true;
        if (authManager.user.isAdmin) {
          await updateAdminOnboarding({ adminOnboardingUpdateDto: { isOnboarded: true } });
          await queryClient.invalidateQueries({ queryKey: getServerConfigQuery().queryKey });
        }

        await setUserOnboarding({
          onboardingDto: { isOnboarded: true },
        });

        await goto(Route.photos());
      } else {
        await goto(Route.onboarding({ step: destination }));
      }
    } finally {
      leaving = false;
      finishing = false;
    }
  };

  const handlePrevious = async () => {
    if (leaving || previousStepIndex === -1) {
      return;
    }
    leaving = true;
    try {
      const destination = onboardingSteps[previousStepIndex].name;
      if (!(await canLeaveStep())) {
        return;
      }

      await goto(Route.onboarding({ step: destination }));
    } finally {
      leaving = false;
    }
  };

  const OnboardingStep = $derived(onboardingSteps[index].component);
</script>

<section id="onboarding-page" class="flex min-h-dvh min-w-dvw p-4">
  <div class="flex w-full flex-col">
    <div class="h-2 rounded-md bg-gray-300 dark:bg-gray-600">
      <div
        class="progress-bar h-2 rounded-md bg-primary transition-all duration-200 ease-out"
        style="width: {(onboardingProgress / onboardingStepCount) * 100}%"
      ></div>
    </div>
    <div class="m-auto flex w-[min(100%,800px)] place-content-center place-items-center py-8">
      <OnboardingCard
        title={onboardingSteps[index].title}
        icon={onboardingSteps[index].icon}
        onNext={handleNextClicked}
        onPrevious={handlePrevious}
        disabled={leaving}
        previousTitle={onboardingSteps[previousStepIndex]?.title}
        nextTitle={onboardingSteps[nextStepIndex]?.title}
      >
        <OnboardingStep bind:this={stepRef} />
      </OnboardingCard>
    </div>
  </div>
</section>
