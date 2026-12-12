<template>
  <div
    @click="discard"
    class="fixed top-0 left-0 z-10 w-screen h-[100dvh] overflow-hidden select-none flex justify-center items-center"
  >
    <YDarkBackground />
    <Transition name="backCard" appear>
      <YGlassCard @click.stop class="z-20 h-[80dvh] sm:h-[69vh] w-[89vw] sm:w-[60vw]">
        <div
          class="y-scrollbar w-full h-full overflow-auto relative flex flex-col justify-start items-center"
        >
          <div
            class="px-2 sm:px-4 lg:px-8 h-full text-lg flex flex-col flex-grow justify-start items-center"
          >
            <slot />
          </div>
        </div>
      </YGlassCard>
    </Transition>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  discard: () => void
}>()
</script>

<style scoped>
/* Animations */
@keyframes backCard-in {
  0% {
    transform: scale(0);
  }
  40% {
    transform: scale(1.2);
  }
  85% {
    transform: scale(0.95);
  }
  100% {
    transform: scale(1);
  }
}

@keyframes backCard-out {
  0% {
    transform: scale(1);
  }
  40% {
    transform: scale(1.2);
  }
  50% {
    transform: scale(0.95);
  }
  100% {
    transform: scale(0);
  }
}

.backCard-enter-active {
  animation: backCard-in 0.5s forwards;
}

.backCard-leave-active {
  animation: backCard-out 0.5s forwards;
}
</style>
